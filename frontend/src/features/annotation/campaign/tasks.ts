import i18n from '~/shared/i18n';
import type { LabellingPolicy, TaskOut, TaskSetRef } from '~/api/client';
import { isAudienceMember, type PolicyContext } from '~/features/campaigns/utils/labellingPolicy';
import type { TaskRow, TaskRowAnswer, TaskRowAssignment } from '~/shared/utils/taskSummary';
import { TASK_STATUSES, type TaskStatus } from '~/shared/utils/taskStatus';

const t = i18n.getFixedT(null, 'annotation');

// ---------------------------------------------------------------------------
// Soft claims
// ---------------------------------------------------------------------------

/** Usable inside TaskFilter.assignedTo to mean "tasks with no assignments". */
export const UNASSIGNED = '__unassigned__';

/** Usable inside TaskFilter.selectedLabelIds to mean "annotations that carry
 *  no label", which is what a skip leaves behind. Label ids are positive. */
export const UNLABELLED = -1;

/** Mirrors the backend's CLAIM_TTL_MINUTES. */
export const CLAIM_TTL_MS = 30 * 60 * 1000;

export interface Claim {
  userId: string;
  displayName: string | null;
  heldForMs: number;
}

/** Who is working on this task right now, if anyone. A claim is a lease and
 *  expires, which is why the caller passes the time. */
export function getActiveClaim(task: TaskRow, now: number): Claim | null {
  if (!task.claimed_by_user_id || !task.claimed_at) return null;
  const heldForMs = now - new Date(task.claimed_at).getTime();
  if (heldForMs > CLAIM_TTL_MS) return null;
  return {
    userId: task.claimed_by_user_id,
    displayName: task.claimed_by_display_name ?? null,
    heldForMs,
  };
}

/** Free work: nobody assigned to it, nobody has worked it, nobody holds it. */
export function isClaimable(task: TaskRow, now: number): boolean {
  if ((task.annotations || []).length > 0) return false;
  if (task.assignments.length > 0) return false;
  return getActiveClaim(task, now) === null;
}

export function claimedByLabel(
  task: TaskRow,
  currentUserId: string | null | undefined,
  now: number
): string | null {
  const claim = getActiveClaim(task, now);
  if (!claim) return null;
  if (claim.userId === currentUserId) return t('claims.you');
  return t('claims.other', {
    name: claim.displayName || t('claims.someoneElse'),
  });
}

/** Whether the viewer's stored answer still lacks its form values and slice
 *  notes, which only the task's details carry: until they arrive the form
 *  cannot show them, and submitting would wipe them. */
export function awaitingOwnAnswer(
  task: TaskRow | null,
  details: TaskOut | null,
  userId: string | null
): boolean {
  return (
    task !== null &&
    details?.id !== task.id &&
    task.annotations.some((a) => a.created_by_user_id === userId)
  );
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

export interface TaskFilter {
  assignedTo: string[];
  statuses: TaskStatus[];
  selectedLabelIds: number[];
  selectedConfidences: number[];
  flaggedOnly: boolean;
  taskSetId: number | null;
}

const RESOLVED: TaskStatus[] = ['done', 'skipped', 'conflicting'];

type ProgressInput = Pick<TaskRow, 'task_status' | 'assignments'>;

export const isResolved = (task: ProgressInput): boolean => RESOLVED.includes(task.task_status);

/**
 * Progress within `assignedTo`'s scope (everything when empty). Scoped to
 * users it follows their own assignment status rather than the task's, which
 * lags at 'partial' until co-assignees act and would otherwise hold back the
 * progress of the users actually being counted.
 */
export function computeTaskProgress(
  allTasks: ProgressInput[],
  assignedTo: string[]
): { total: number; completed: number } {
  if (assignedTo.length === 0) {
    return { total: allTasks.length, completed: allTasks.filter(isResolved).length };
  }

  const wantUnassigned = assignedTo.includes(UNASSIGNED);
  let total = 0;
  let completed = 0;
  for (const task of allTasks) {
    const assignments = task.assignments;
    const scoped = assignments.filter((a) => assignedTo.includes(a.user_id));
    if (scoped.length > 0) {
      total += 1;
      if (scoped.every((a) => a.status !== 'pending')) completed += 1;
    } else if (wantUnassigned && assignments.length === 0) {
      total += 1;
      if (isResolved(task)) completed += 1;
    }
  }
  return { total, completed };
}

/** What review mode looks through: everything anyone has acted on, across
 *  every annotator, with the review-only refinements cleared. Pending tasks
 *  have nothing to review yet. */
export const reviewFilterPatch = (): Partial<TaskFilter> => ({
  assignedTo: [],
  statuses: ['partial', 'done', 'skipped', 'conflicting'],
  selectedLabelIds: [],
  selectedConfidences: [],
  flaggedOnly: false,
});

/** Held by this user via their own live claim, so a task they just claimed
 *  does not drop out of their unassigned pool on re-entry. */
const isHeldBy = (task: TaskRow, userId: string | null | undefined, now: number) =>
  userId != null && getActiveClaim(task, now)?.userId === userId;

export interface FilteredTasks {
  visibleTasks: TaskRow[];
  suggestedIndex: number;
}

/** Whether `task` belongs in a list filtered by `filter`. The one definition of
 *  the filter: building the list and stepping through it both ask this, so
 *  Next can never land on a task the list would not show. */
export function matchesTaskFilter(
  task: TaskRow,
  filter: TaskFilter,
  currentUserId: string | null | undefined,
  now: number
): boolean {
  if (filter.taskSetId !== null && task.task_set_id !== filter.taskSetId) return false;

  const assignments = task.assignments;
  const annotations = task.annotations || [];

  if (filter.assignedTo.length > 0) {
    const selectedUserIds = filter.assignedTo.filter((id) => id !== UNASSIGNED);
    const matchesUser =
      selectedUserIds.length > 0 &&
      assignments.some(
        (a) => selectedUserIds.includes(a.user_id) && filter.statuses.includes(a.status)
      );
    // Pending work is free or yours to take; answered work is history,
    // and the status filter alone decides on it.
    const answered = assignments.length === 0 && annotations.length > 0;
    const matchesUnassigned =
      filter.assignedTo.includes(UNASSIGNED) &&
      (answered || isClaimable(task, now) || isHeldBy(task, currentUserId, now)) &&
      filter.statuses.includes(task.task_status);
    if (!matchesUser && !matchesUnassigned) return false;
  } else if (!filter.statuses.includes(task.task_status)) {
    return false;
  }

  if (filter.selectedLabelIds.length > 0) {
    const matchesLabel = annotations.some((a) =>
      filter.selectedLabelIds.includes(a.label_id ?? UNLABELLED)
    );
    if (!matchesLabel) return false;
  }

  if (filter.selectedConfidences.length > 0) {
    const confidences = annotations.map((a) => a.confidence ?? 0);
    if (confidences.length === 0) confidences.push(0);
    if (!confidences.some((c) => filter.selectedConfidences.includes(c))) return false;
  }

  if (filter.flaggedOnly && !annotations.some((a) => a.flagged_for_review)) return false;

  return true;
}

export function applyTaskFilter(
  allTasks: TaskRow[],
  filter: TaskFilter,
  currentUserId: string | null | undefined,
  now: number,
  preferTaskId?: number
): FilteredTasks {
  const visibleTasks = allTasks.filter((task) =>
    matchesTaskFilter(task, filter, currentUserId, now)
  );

  const preferred =
    preferTaskId != null ? visibleTasks.findIndex((task) => task.id === preferTaskId) : -1;
  return { visibleTasks, suggestedIndex: preferred >= 0 ? preferred : 0 };
}

/**
 * Widens `filter` as little as it takes for `taskId` to show - a deep link
 * into a done task while the session seeded "my pending work". Returned
 * unchanged when no widening reaches it, so a link to another campaign's task
 * cannot blank the filter.
 */
export function widenFilterForTask(
  allTasks: TaskRow[],
  filter: TaskFilter,
  currentUserId: string | null | undefined,
  now: number,
  taskId: number
): TaskFilter {
  const shows = (candidate: TaskFilter) =>
    applyTaskFilter(allTasks, candidate, currentUserId, now).visibleTasks.some(
      (task) => task.id === taskId
    );
  if (shows(filter)) return filter;

  const statuses = [...TASK_STATUSES];
  const candidates: TaskFilter[] = [
    { ...filter, statuses },
    { ...filter, statuses, assignedTo: [], taskSetId: null },
    {
      assignedTo: [],
      statuses,
      selectedLabelIds: [],
      selectedConfidences: [],
      flaggedOnly: false,
      taskSetId: null,
    },
  ];
  return candidates.find(shows) ?? filter;
}

/**
 * The filter a session lands on. Levels are tried in order and the first with
 * a non-empty result wins: the user's own pending work (the unassigned pool
 * for a public campaign or an unknown user) scoped to a deep-linked task set,
 * then the unassigned pool in that set, then every status in that set, then
 * the unassigned pool unscoped, then everything pending. With no tasks at all
 * every level is empty and the last candidate tried is returned.
 *
 * A deep-linked set whose every task is resolved stops the chain instead:
 * widening would open it on its finished tasks, which reads as work to do.
 * It keeps the scope and returns empty, which is what raises the
 * all-tasks-completed gate for that set.
 */
export function seedFilter(
  allTasks: TaskRow[],
  taskSets: TaskSetRef[],
  currentUserId: string | null | undefined,
  now: number,
  deepLink: { taskSetId?: number; isPublic?: boolean } = {}
): TaskFilter {
  const linked =
    deepLink.taskSetId !== undefined && taskSets.some((s) => s.id === deepLink.taskSetId)
      ? deepLink.taskSetId
      : null;
  const setId =
    linked !== null && allTasks.some((task) => task.task_set_id === linked) ? linked : null;
  const showAll = deepLink.isPublic === true;

  const pending = (assignedTo: string[], taskSetId: number | null = null): TaskFilter => ({
    assignedTo,
    statuses: ['pending'],
    selectedLabelIds: [],
    selectedConfidences: [],
    flaggedOnly: false,
    taskSetId,
  });
  const nonEmpty = (candidate: TaskFilter) =>
    applyTaskFilter(allTasks, candidate, currentUserId, now).visibleTasks.length > 0;

  let filter = pending(showAll || !currentUserId ? [UNASSIGNED] : [currentUserId], setId);
  if (nonEmpty(filter)) return filter;

  if (setId !== null && currentUserId && !showAll) {
    filter = pending([UNASSIGNED], setId);
    if (nonEmpty(filter)) return filter;
  }
  if (setId !== null) {
    const workLeft = allTasks.some((task) => task.task_set_id === setId && !isResolved(task));
    if (!workLeft) return pending([], setId);
    filter = {
      assignedTo: [],
      statuses: [...TASK_STATUSES],
      selectedLabelIds: [],
      selectedConfidences: [],
      flaggedOnly: false,
      taskSetId: setId,
    };
    if (nonEmpty(filter)) return filter;
  }
  if (currentUserId && !showAll) {
    filter = pending([UNASSIGNED]);
    if (nonEmpty(filter)) return filter;
  }
  return allTasks.length > 0 ? pending([]) : filter;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

/** The mode the page opens in when no link asks for one: Tasks while a task
 *  the viewer may answer is still waiting on them, Explore otherwise. */
export function openingWorkMode(
  tasks: TaskRow[],
  policy: LabellingPolicy,
  ctx: PolicyContext
): 'tasks' | 'explore' {
  const mayAnswer = tasks.some((task) => {
    if (task.task_status === 'done' || task.task_status === 'skipped') return false;
    if (task.annotations.some((a) => a.created_by_user_id === ctx.userId)) return false;
    if (task.assignments.length === 0) return isAudienceMember(policy.unassigned_tasks, ctx);
    const isAssigned = task.assignments.some((a) => a.user_id === ctx.userId);
    return isAudienceMember(policy.assigned_tasks, { ...ctx, isAssigned });
  });
  return mayAnswer ? 'tasks' : 'explore';
}

/** Mirrors the backend's CLAIM_CANDIDATES_MAX. */
export const CLAIM_CANDIDATES_MAX = 50;

export type NextStep =
  | { kind: 'go'; taskId: number }
  | { kind: 'claim'; candidateIds: number[] }
  | { kind: 'end' };

/**
 * What Next does: walk the list on from the current task, wrapping, past tasks
 * that no longer match the filter (somebody else took them, or answered them,
 * since the list was built) and past `lost` ones a claim just failed on.
 *
 * A task that is not free work is simply opened. Free work has to be claimed
 * first, and somebody may beat us to it, so the server gets the run of free
 * tasks from there and claims the first one still free.
 */
export function planNext(
  visible: TaskRow[],
  current: number,
  filter: TaskFilter,
  currentUserId: string | null | undefined,
  now: number,
  lost: ReadonlySet<number>
): NextStep {
  const candidateIds: number[] = [];
  for (let step = 1; step < visible.length; step++) {
    const task = visible[(current + step) % visible.length];
    if (lost.has(task.id) || !matchesTaskFilter(task, filter, currentUserId, now)) continue;
    if (!isClaimable(task, now)) {
      if (candidateIds.length > 0) break;
      return { kind: 'go', taskId: task.id };
    }
    candidateIds.push(task.id);
    if (candidateIds.length === CLAIM_CANDIDATES_MAX) break;
  }
  return candidateIds.length > 0 ? { kind: 'claim', candidateIds } : { kind: 'end' };
}

/** Unlike next, back stops at the first task: wrapping would open the far
 *  end of the list, which the user has not reached. */
export function prevIndex(visible: TaskRow[], current: number): number {
  if (visible.length === 0) return current;
  return Math.max(0, current - 1);
}

// ---------------------------------------------------------------------------
// Review list
// ---------------------------------------------------------------------------

/** One row of the task's "all annotations" list: somebody's submission, or an
 *  assignee who has not labelled yet. Display names and label lookups stay in
 *  the UI, which holds the current user and the label catalog. */
export type ReviewRow =
  | {
      kind: 'annotation';
      userId: string;
      annotation: TaskRowAnswer;
      assignment: TaskRowAssignment | null;
      isConflict: boolean;
      isAuthoritative: boolean;
      isExtra: boolean;
      isSkipped: boolean;
    }
  | { kind: 'pending'; userId: string; assignment: TaskRowAssignment };

export function reviewRows(
  annotations: TaskRowAnswer[],
  assignments: TaskRowAssignment[],
  taskStatus: TaskStatus | undefined
): ReviewRow[] {
  const annByUser = new Map(annotations.map((a) => [a.created_by_user_id, a]));
  const assnByUser = new Map(assignments.map((a) => [a.user_id, a]));
  const isConflicting = taskStatus === 'conflicting';

  return [...new Set([...assnByUser.keys(), ...annByUser.keys()])].map((userId): ReviewRow => {
    const annotation = annByUser.get(userId);
    const assignment = assnByUser.get(userId) ?? null;
    // Every id came from one of the two maps, so no annotation means an
    // assignment put it there.
    if (!annotation) return { kind: 'pending', userId, assignment: assignment! };

    return {
      kind: 'annotation',
      userId,
      annotation,
      assignment,
      isConflict: isConflicting && !annotation.is_authoritative,
      isAuthoritative: annotation.is_authoritative ?? false,
      isExtra: annotation.counts_toward_completion === false,
      // Read off the annotation, not an assignment: somebody who took the
      // task out of the free pool and skipped it has no assignment row.
      isSkipped: annotation.outcome === 'skipped',
    };
  });
}
