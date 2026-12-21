import {
  claimNextTask,
  annotateTask,
  deleteAnnotation,
  validateTaskLabel,
  type TaskSubmitResponse,
} from '~/api/client';
import i18n from '~/shared/i18n';
import { useLayoutStore as useGlobalLayoutStore } from '~/shared/stores/layout.store';
import { extractErrorMessage, handleError } from '~/shared/utils/errorHandler';
import type { TaskOutcome } from '~/shared/utils/taskStatus';
import { taskRowAnswer, type TaskRow, type TaskRowAssignment } from '~/shared/utils/taskSummary';
import { isAudienceMember, type PolicyContext } from '~/features/campaigns/utils/labellingPolicy';
import {
  maySubmitTask,
  validateForm,
  type FormValues,
  type SubmitReadiness,
} from './campaign/annotation';
import { listNotes, type SliceComment } from './campaign/sliceComments';
import { awaitingOwnAnswer, planNext } from './campaign/tasks';
import { campaignState, formFields, useCampaignStore, viewedSliceId } from './stores/campaign';
import { currentTask, currentTaskDetails, useTasksStore } from './stores/tasks';
import { usePrefsStore } from './stores/prefs';
import { forgetTaskActiveMs, readTaskActiveMs } from './taskTiming';
import { drewFor, useWorkStore } from './stores/work';
import { clearDigitBuffer, commitDigits } from './taskLabelInput';

const t = i18n.getFixedT(null, ['annotation', 'common']);

export const DEFAULT_CONFIDENCE = 5;

// ---------------------------------------------------------------------------
// Labelling policy
// ---------------------------------------------------------------------------

export interface TaskPolicy {
  mayLabel: boolean;
  countsTowardCompletion: boolean;
  isAssignedToTask: boolean;
}

/**
 * An unassigned task is gated by `unassigned_tasks` on both axes, so the two
 * only diverge on an assigned one - a label that counts is a strict subset of
 * one that may be given at all. Fails open before anything is loaded; the
 * server stays the authority regardless.
 */
export function taskLabellingPolicy(task: TaskRow | null): TaskPolicy {
  const { campaign, currentUserId } = useCampaignStore.getState();
  const isAssignedToTask = task?.assignments.some((a) => a.user_id === currentUserId) ?? false;
  const policy = campaign?.settings.labelling_policy;
  if (!campaign || !task || !policy) {
    return { mayLabel: true, countsTowardCompletion: true, isAssignedToTask };
  }

  const assigned = task.assignments.length > 0;
  const ctx: PolicyContext = {
    userId: currentUserId,
    isAdmin: campaign.viewer_is_admin ?? false,
    isAuthoritative: campaign.viewer_is_authoritative_reviewer ?? false,
    isMember: campaign.viewer_is_member ?? false,
    isAssigned: isAssignedToTask,
  };
  return {
    mayLabel: isAudienceMember(assigned ? policy.assigned_tasks : policy.unassigned_tasks, ctx),
    countsTowardCompletion: isAudienceMember(
      assigned ? policy.complete_assigned : policy.unassigned_tasks,
      ctx
    ),
    isAssignedToTask,
  };
}

// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

type SubmitOutcome =
  | { kind: 'blocked'; missing: string[] }
  | { kind: 'needsConfirm' }
  | { kind: 'submitted'; task: TaskRow }
  | { kind: 'removed'; task: TaskRow }
  | { kind: 'gone' }
  | { kind: 'error'; message: string };

function withAssignmentStatus(
  task: TaskRow,
  currentUserId: string,
  status: TaskRowAssignment['status']
): TaskRowAssignment[] {
  return task.assignments.map((a) => (a.user_id === currentUserId ? { ...a, status } : a));
}

export interface SubmitParams {
  task: TaskRow;
  currentUserId: string;
  labelId: number | null;
  comment: string;
  confidence: number;
  isAuthoritative?: boolean;
  flagged: boolean;
  flagComment: string;
  formValues: FormValues;
  sliceComments: SliceComment[];
  knnValidationEnabled: boolean;
  /** Set on a resubmit after "submit anyway", so a mismatch shown once does
   *  not ask again. */
  confirmMismatch?: boolean;
  expectedUpdatedAt?: string | null;
  /** Set by the Skip action. Both it and Remove Label submit without a label,
   *  and they mean opposite things - skipping records that you looked and
   *  moved on, removing takes your work off the task - so the intent is passed
   *  rather than guessed from the absent label. */
  isSkip?: boolean;
  /** Required for draw tasks; a classify submission's label already says it. */
  outcome?: TaskOutcome;
}

export async function submitCurrent(params: SubmitParams): Promise<SubmitOutcome> {
  const campaignId = campaignState().campaign.id;
  const { task, currentUserId, labelId, comment } = params;
  // Read before the first await: what the user is looking at can change while
  // the validation round trip is out.
  const imagerySliceId =
    params.outcome === 'drawn' || params.outcome === 'none_found' ? viewedSliceId() : null;
  const activeMs = readTaskActiveMs(task.id);

  // Guarded here rather than only in the button's disabled state: the Enter
  // key calls this directly and would otherwise reach the backend's 422.
  // Skips may omit required answers but supplied numbers still need to be valid.
  if (labelId !== null || params.isSkip) {
    const { invalidNumber, missing } = validateForm(formFields(), params.formValues);
    if (invalidNumber !== undefined)
      return { kind: 'error', message: t('formFields.invalidNumber', { field: invalidNumber }) };
    if (labelId !== null && missing.length) return { kind: 'blocked', missing };
  }

  const mine = task.annotations.find((a) => a.created_by_user_id === currentUserId);
  if (params.isAuthoritative && labelId === null)
    return { kind: 'error', message: t('taskActions.labelRequired') };
  const expected =
    params.expectedUpdatedAt === undefined ? mine?.updated_at : params.expectedUpdatedAt;

  // "Take my label off this task": nothing chosen and one already there. The
  // form carries the stored comment along, so a comment is no sign of a skip.
  if (!params.isSkip && labelId === null && mine?.label_id != null) {
    if (!expected) return { kind: 'error', message: t('taskActions.reopen.changed') };
    return removeAnswer(task, currentUserId, mine.id, expected);
  }

  if (params.knnValidationEnabled && labelId !== null && !params.confirmMismatch) {
    try {
      const validation = await validateTaskLabel({
        path: { campaign_id: campaignId, task_id: task.id },
        query: { label_id: labelId },
      });
      if (validation.data?.status === 'mismatch') return { kind: 'needsConfirm' };
    } catch {
      // Validation unavailable - do not block the submission on it.
    }
  }

  try {
    const response = await annotateTask({
      path: { campaign_id: campaignId, task_id: task.id },
      body: {
        expected_updated_at: expected,
        label_id: labelId,
        comment: comment || null,
        confidence: params.confidence,
        is_authoritative: params.isAuthoritative ?? null,
        flagged_for_review: params.flagged,
        flag_comment: params.flagged ? params.flagComment || null : null,
        form_values: Object.keys(params.formValues).length ? params.formValues : null,
        slice_comments: params.sliceComments,
        outcome: params.outcome ?? null,
        imagery_slice_id: imagerySliceId,
        active_ms: activeMs,
      },
      throwOnError: false,
    });
    if (response.response?.status === 404) return { kind: 'gone' };
    if (response.error) return { kind: 'error', message: extractErrorMessage(response.error) };
    const result: TaskSubmitResponse | undefined = response.data;
    if (!result) return { kind: 'error', message: t('taskActions.submitFailed') };

    // Only once the backend has it: a failed submit keeps the time for the retry.
    forgetTaskActiveMs(task.id);
    return {
      kind: 'submitted',
      task: {
        ...task,
        annotations: [
          ...task.annotations.filter((a) => a.created_by_user_id !== currentUserId),
          taskRowAnswer(result.annotation),
        ],
        assignments: withAssignmentStatus(task, currentUserId, result.assignment_status),
        task_status: result.task_status,
      },
    };
  } catch (error) {
    return { kind: 'error', message: extractErrorMessage(error) };
  }
}

async function removeAnswer(
  task: TaskRow,
  currentUserId: string,
  id: number,
  expected: string
): Promise<SubmitOutcome> {
  try {
    const { data } = await deleteAnnotation({
      path: { campaign_id: campaignState().campaign.id, annotation_id: id },
      query: { expected_updated_at: expected },
      throwOnError: true,
    });
    if (!data) return { kind: 'error', message: t('taskActions.submitFailed') };
    return {
      kind: 'removed',
      task: {
        ...task,
        annotations: task.annotations.filter((a) => a.id !== id),
        assignments: withAssignmentStatus(task, currentUserId, data.assignment_status),
        task_status: data.task_status,
      },
    };
  } catch (error) {
    return { kind: 'error', message: extractErrorMessage(error) };
  }
}

// ---------------------------------------------------------------------------
// The actions the buttons and the keys share
// ---------------------------------------------------------------------------

const alert = (message: string, kind: 'error' | 'success') =>
  useGlobalLayoutStore.getState().showAlert(message, kind);

const ownAnswerPending = () =>
  awaitingOwnAnswer(currentTask(), currentTaskDetails(), useCampaignStore.getState().currentUserId);

/** The Submit button's own enabled state, read off the live stores so the
 *  keyboard path can never diverge from it. */
function currentSubmitReadiness(): SubmitReadiness {
  const task = currentTask();
  const { currentUserId, campaign } = useCampaignStore.getState();
  const mine = task?.annotations.find((a) => a.created_by_user_id === currentUserId);
  return {
    selectedLabelId: useWorkStore.getState().selectedLabelId,
    isAuthoritative:
      useTasksStore.getState().authoritative && campaign?.viewer_is_authoritative_reviewer === true,
    hasExistingLabel: mine?.label_id != null,
    mayLabel: taskLabellingPolicy(task).mayLabel,
    isSubmitting: useTasksStore.getState().isSubmitting || ownAnswerPending(),
  };
}

async function run(options: {
  labelId: number | null;
  isAuthoritative?: boolean;
  isSkip?: boolean;
  outcome?: TaskOutcome;
}): Promise<void> {
  const { catalog, campaign } = campaignState();
  const task = currentTask();
  const { currentUserId } = useCampaignStore.getState();
  if (!task || !currentUserId) return alert(t('taskActions.noTask'), 'error');

  const work = useWorkStore.getState();
  const params: SubmitParams = {
    ...options,
    // Polling may replace the answer without replacing the form the user saw.
    expectedUpdatedAt: work.taskAnswer?.taskId === task.id ? work.taskAnswer.updatedAt : undefined,
    task,
    currentUserId,
    comment: work.comment,
    confidence: work.confidence ?? DEFAULT_CONFIDENCE,
    flagged: work.flagged,
    flagComment: work.flagComment,
    formValues: work.formValues,
    sliceComments: listNotes(work.sliceNotes),
    knnValidationEnabled: useTasksStore.getState().knnValidationEnabled,
  };
  const stillCurrent = () =>
    currentTask()?.id === task.id && useCampaignStore.getState().campaign?.id === campaign.id;
  if (params.isAuthoritative) {
    const confirmed = await useGlobalLayoutStore.getState().showConfirmDialog({
      title: t('taskActions.authoritative.title'),
      description: t('taskActions.authoritative.description'),
      confirmText: t('taskActions.authoritative.confirm'),
      cancelText: t('common:actions.cancel'),
      isDangerous: true,
    });
    if (!confirmed || !stillCurrent()) return;
  } else if (params.isSkip && !usePrefsStore.getState().skipConfirmDisabled) {
    const confirmed = await useGlobalLayoutStore.getState().showConfirmDialog({
      title: t('taskActions.skip.title'),
      description: t('taskActions.skip.description'),
      confirmText: t('taskActions.skip.confirm'),
      cancelText: t('common:actions.cancel'),
      showDontAskAgain: true,
      onDontAskAgain: () => usePrefsStore.getState().setSkipConfirmDisabled(true),
    });
    if (!confirmed || !stillCurrent()) return;
  }

  let outcome = await submitCurrent(params);
  if (outcome.kind === 'needsConfirm') {
    if (!stillCurrent()) return;
    const confirmed = await useGlobalLayoutStore.getState().showConfirmDialog(mismatchConfirm());
    if (!confirmed || !stillCurrent()) return;
    outcome = await submitCurrent({ ...params, confirmMismatch: true });
  }

  if (useCampaignStore.getState().campaign?.id !== campaign.id) return;
  const tasks = useTasksStore.getState();
  if (outcome.kind === 'blocked')
    alert(t('missingRequired', { fields: outcome.missing.join(', ') }), 'error');
  else if (outcome.kind === 'error') alert(outcome.message, 'error');
  else if (outcome.kind === 'submitted') {
    if (currentTask()?.id === task.id) {
      const saved = outcome.task.annotations.find((a) => a.created_by_user_id === currentUserId);
      useWorkStore.setState({
        taskAnswer: { taskId: task.id, updatedAt: saved?.updated_at ?? null },
      });
    }
    tasks.replaceTask(outcome.task, catalog);
    // Only off the task that was answered: anything else is where the user
    // has since chosen to be.
    if (currentTask()?.id === task.id) await advance();
  } else if (outcome.kind === 'removed') {
    if (currentTask()?.id === task.id && useCampaignStore.getState().workMode === 'tasks') {
      useWorkStore.getState().resetForm();
      useWorkStore.setState({ taskAnswer: { taskId: task.id, updatedAt: null } });
    }
    tasks.replaceTask(outcome.task, catalog);
  } else if (outcome.kind === 'gone') {
    tasks.removeTasks([task.id], catalog);
    alert(t('taskActions.taskDeleted'), 'error');
  }
}

/**
 * Move to the next task of the list. Behind the newest task of the session
 * that is the next one already visited; past it, the next one the filter shows.
 *
 * Free work is claimed on the way. The list decides which task is next and the
 * server only settles who gets it: it claims the first of the free tasks ahead
 * that nobody else holds, so annotators working the same list are handed
 * different tasks, and nobody is handed one their filter does not show.
 */
export async function advance(): Promise<void> {
  const { catalog, campaign } = campaignState();
  if (useTasksStore.getState().forward(catalog)) return;
  const { currentUserId } = useCampaignStore.getState();
  const lost = new Set<number>();
  try {
    for (;;) {
      const tasks = useTasksStore.getState();
      const step = planNext(
        tasks.visibleTasks,
        tasks.currentIndex,
        tasks.filter,
        currentUserId,
        Date.now(),
        lost
      );
      if (step.kind === 'go') {
        tasks.goToTask(step.taskId, catalog);
        return;
      }
      if (step.kind === 'end') {
        alert(t('taskActions.noneLeft'), 'success');
        // Re-filtering drops the tasks just finished or taken, so an emptied
        // list shows the all-done state now rather than on the next reload.
        tasks.setFilter(tasks.filter, Date.now(), catalog);
        return;
      }
      const { data } = await claimNextTask({
        path: { campaign_id: campaign.id },
        body: { candidate_ids: step.candidateIds },
      });
      if (useCampaignStore.getState().campaign?.id !== campaign.id) return;
      if (data?.task) {
        useTasksStore.getState().adoptTask(data.task, catalog);
        return;
      }
      step.candidateIds.forEach((id) => lost.add(id));
    }
  } catch (error) {
    handleError(error, t('taskActions.nextFailed'));
  }
}

/** Next, from the button and the key. Held to one at a time like a submit, so
 *  quick presses cannot race each other's claims and skip tasks unseen. */
export const goToNextTask = () => guarded(advance, true);

const mismatchConfirm = () => ({
  title: t('taskActions.mismatch.title'),
  description: t('taskActions.mismatch.description'),
  confirmText: t('taskActions.mismatch.confirm'),
  cancelText: t('taskActions.mismatch.cancel'),
  isDangerous: true,
});

/** Runs `body` only while no submit or step is in flight - the same guard the
 *  buttons enforce through `isSubmitting`. */
async function guarded(body: () => Promise<void>, isStepping = false): Promise<void> {
  const tasks = useTasksStore.getState();
  if (tasks.isSubmitting) return;
  clearDigitBuffer();
  tasks.setSubmitting(true, isStepping);
  try {
    await body();
  } finally {
    useTasksStore.getState().setSubmitting(false);
  }
}

export async function submitAnnotation(): Promise<void> {
  commitDigits();
  const readiness = currentSubmitReadiness();
  if (!readiness.mayLabel) {
    alert(t('taskActions.notAllowed'), 'error');
    return;
  }
  if (!maySubmitTask(readiness)) return;

  await guarded(() =>
    run({
      labelId: readiness.selectedLabelId,
      isAuthoritative: readiness.isAuthoritative || undefined,
    })
  );
}

/** Submits with no label, clearing any label of ours. Stores a label-less
 *  annotation, which is the record that this user looked and moved on. */
export async function skipCurrent(): Promise<void> {
  if (ownAnswerPending()) return;
  if (!taskLabellingPolicy(currentTask()).mayLabel) {
    alert(t('taskActions.notAllowed'), 'error');
    return;
  }
  await guarded(() => run({ labelId: null, isSkip: true, outcome: 'skipped' }));
}

export function reopenDrawTask(): Promise<void> {
  return guarded(async () => {
    const task = currentTask();
    const { campaign, currentUserId, catalog } = useCampaignStore.getState();
    const mine = task?.annotations.find((a) => a.created_by_user_id === currentUserId);
    if (!task || !mine || !currentUserId || !catalog || campaign?.settings.task_output !== 'draw')
      return;
    const confirmed = await useGlobalLayoutStore.getState().showConfirmDialog({
      title: t('taskActions.reopen.title'),
      description: t('taskActions.reopen.description'),
      confirmText: t('taskActions.reopen.confirm'),
      cancelText: t('common:actions.cancel'),
      isDangerous: true,
    });
    if (!confirmed) return;
    const current = currentTask();
    if (
      useCampaignStore.getState().campaign?.id !== campaign.id ||
      current?.id !== task.id ||
      !current.annotations.some((a) => a.id === mine.id && a.updated_at === mine.updated_at)
    ) {
      alert(t('taskActions.reopen.changed'), 'error');
      return;
    }
    const result = await removeAnswer(current, currentUserId, mine.id, mine.updated_at);
    if (result.kind === 'error') alert(result.message, 'error');
    if (result.kind === 'removed' && useCampaignStore.getState().campaign?.id === campaign.id) {
      if (currentTask()?.id === task.id)
        useWorkStore.setState({ taskAnswer: { taskId: task.id, updatedAt: null } });
      useTasksStore.getState().replaceTask(result.task, catalog);
    }
  });
}

/** Finishes a draw task: `drawn` once this user's shapes for it are on the
 *  map (the server checks there is at least one), `none_found` when there was
 *  nothing to draw. */
export async function finishDrawTask(outcome: 'drawn' | 'none_found'): Promise<void> {
  if (ownAnswerPending()) return;
  const { draft, drawnShapes } = useWorkStore.getState();
  if ((draft.phase === 'draft' || draft.phase === 'committing') && draft.savedId === null) {
    alert(t('taskActions.finishDraftFirst'), 'error');
    return;
  }
  const task = currentTask();
  const { currentUserId } = useCampaignStore.getState();
  if (outcome === 'drawn' && task && !drewFor(task, currentUserId, drawnShapes)) {
    alert(t('taskActions.drawFirst'), 'error');
    return;
  }
  await guarded(async () => {
    await run({ labelId: null, outcome });
  });
}
