import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeCampaign, makeTask, makeTaskRow } from './testing/fixtures';
import { seedCampaign } from './testing/seed';
import * as api from '~/api/client';
import type {
  AnnotationFromTaskOut,
  TaskSubmitResponse,
  TaskStatusOut,
  ValidateLabelSubmissionsResponse,
} from '~/api/client';
import { taskRowAnswer, type TaskRow } from '~/shared/utils/taskSummary';
import type { FormField } from './campaign/annotation';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { useCampaignStore } from './stores/campaign';
import { useTasksStore } from './stores/tasks';
import { useWorkStore } from './stores/work';
import { skipCurrent, submitAnnotation, submitCurrent, type SubmitParams } from './taskActions';

vi.mock('~/api/client', async () => {
  const actual = await vi.importActual<typeof import('~/api/client')>('~/api/client');
  return {
    ...actual,
    annotateTask: vi.fn(),
    deleteAnnotation: vi.fn(),
    validateTaskLabel: vi.fn(),
  };
});

const annotation = (overrides: Partial<AnnotationFromTaskOut> = {}): AnnotationFromTaskOut => ({
  id: 99,
  label_id: 10,
  comment: null,
  created_by_user_id: 'u1',
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
  confidence: 3,
  is_authoritative: false,
  flagged_for_review: false,
  flag_comment: null,
  ...overrides,
});

const envelope = <T>(data: T) => ({
  data,
  request: new Request('http://localhost/api'),
  response: new Response(),
});

const submitted = (overrides: Partial<TaskSubmitResponse> = {}) =>
  envelope<TaskSubmitResponse>({
    annotation: annotation(),
    assignment_status: 'done',
    task_status: 'done',
    ...overrides,
  });

/** The delete endpoint reports where the task landed; it has no annotation to
 *  return, unlike a submit. */
const deleted = () =>
  envelope<TaskStatusOut>({ assignment_status: 'pending', task_status: 'pending' });

const validated = (status: ValidateLabelSubmissionsResponse['status']) =>
  envelope<ValidateLabelSubmissionsResponse>({ status });

const TASK: TaskRow = makeTaskRow({ assignments: [{ user_id: 'u1', status: 'pending' }] });

const BASE_PARAMS: SubmitParams = {
  task: TASK,
  currentUserId: 'u1',
  labelId: 10,
  comment: '',
  confidence: 3,
  flagged: false,
  flagComment: '',
  formValues: {},
  sliceComments: [],
  knnValidationEnabled: false,
};

beforeEach(() => {
  seedCampaign(makeCampaign({ id: 5 }));
  vi.mocked(api.annotateTask).mockReset();
  vi.mocked(api.deleteAnnotation).mockReset();
  vi.mocked(api.validateTaskLabel).mockReset();
});

describe('delayed task confirmations', () => {
  beforeEach(() => {
    useTasksStore.setState({
      visibleTasks: [TASK, makeTaskRow({ id: TASK.id + 1 })],
      currentIndex: 0,
      knnValidationEnabled: true,
    });
    useWorkStore.setState({ selectedLabelId: 10, comment: 'first' });
    vi.mocked(api.validateTaskLabel).mockResolvedValue(validated('mismatch'));
    vi.mocked(api.annotateTask).mockResolvedValue(submitted());
  });

  afterEach(() => {
    useTasksStore.getState().reset();
    useLayoutStore.setState({
      showConfirmDialog: useLayoutStore.getInitialState().showConfirmDialog,
    });
  });

  function prepareRemoval() {
    useCampaignStore.setState({ workMode: 'tasks' });
    const mine = annotation();
    const task = { ...TASK, annotations: [taskRowAnswer(mine)] };
    useTasksStore.setState({
      allTasks: [task],
      visibleTasks: [task],
      currentDetails: makeTask({ id: task.id, annotations: [mine] }),
      knnValidationEnabled: false,
    });
    useWorkStore.setState({
      selectedLabelId: null,
      taskAnswer: { taskId: task.id, updatedAt: mine.updated_at },
      confidence: 8,
      flagged: true,
      flagComment: 'check',
      formValues: { '1': 'previous' },
      sliceNotes: { 1: { slice_id: 1, text: 'previous' } },
    });
  }

  it('keeps a new Explore draft when the task deletion finishes', async () => {
    prepareRemoval();
    vi.mocked(api.deleteAnnotation).mockImplementationOnce(async () => {
      useCampaignStore.setState({ workMode: 'explore' });
      useWorkStore.setState({ comment: 'new draft' });
      return deleted();
    });
    await submitAnnotation();
    expect(useWorkStore.getState().comment).toBe('new draft');
  });

  it('clears the removed answer before another label is submitted on the same task', async () => {
    prepareRemoval();
    vi.mocked(api.deleteAnnotation).mockResolvedValue(deleted());
    await submitAnnotation();
    expect(api.deleteAnnotation).toHaveBeenCalledOnce();
    useWorkStore.getState().setSelectedLabelId(11);
    await submitAnnotation();
    expect(vi.mocked(api.annotateTask).mock.calls[0][0].body).toMatchObject({
      expected_updated_at: null,
      label_id: 11,
      comment: null,
      confidence: 5,
      flagged_for_review: false,
      flag_comment: null,
      form_values: null,
      slice_comments: [],
    });
  });

  it('drops a mismatch that arrives on a different task', async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    useLayoutStore.setState({ showConfirmDialog: confirm });
    const saving = submitAnnotation();
    expect(api.validateTaskLabel).toHaveBeenCalledOnce();
    useTasksStore.setState({ currentIndex: 1 });
    await saving;
    expect(confirm).not.toHaveBeenCalled();
    expect(api.annotateTask).not.toHaveBeenCalled();
  });

  it.each([submitAnnotation, skipCurrent])(
    'cancels %s if the task changes during confirmation',
    async (submit) => {
      const confirm = vi.fn(async () => {
        useTasksStore.setState({ currentIndex: 1 });
        return true;
      });
      useLayoutStore.setState({ showConfirmDialog: confirm });
      await submit();
      expect(confirm).toHaveBeenCalledOnce();
      expect(api.annotateTask).not.toHaveBeenCalled();
    }
  );

  it('submits the original label and comment together on confirmation', async () => {
    useLayoutStore.setState({ showConfirmDialog: async () => true });
    const saving = submitAnnotation();
    useWorkStore.setState({ selectedLabelId: 11, comment: 'second' });
    await saving;
    expect(vi.mocked(api.annotateTask).mock.calls[0][0]).toMatchObject({
      path: { task_id: TASK.id },
      body: { label_id: 10, comment: 'first' },
    });
  });
});

describe('submitCurrent', () => {
  it('keeps the form revision when a poll replaces the current answer', async () => {
    const original = '2026-08-01T00:00:00.123456Z';
    const task = { ...TASK, annotations: [taskRowAnswer(annotation())] };
    const params = { ...BASE_PARAMS, task, expectedUpdatedAt: original };
    vi.mocked(api.annotateTask).mockResolvedValue(submitted());
    await submitCurrent(params);
    expect(vi.mocked(api.annotateTask).mock.calls[0][0].body.expected_updated_at).toBe(original);
    vi.mocked(api.deleteAnnotation).mockResolvedValue(deleted());
    await submitCurrent({ ...params, labelId: null });
    expect(vi.mocked(api.deleteAnnotation).mock.calls[0][0].query.expected_updated_at).toBe(
      original
    );
  });
  it('returns needsConfirm on a KNN mismatch and never calls annotateTask', async () => {
    vi.mocked(api.validateTaskLabel).mockResolvedValue(validated('mismatch'));

    const outcome = await submitCurrent({ ...BASE_PARAMS, knnValidationEnabled: true });

    expect(outcome).toEqual({ kind: 'needsConfirm' });
    expect(api.annotateTask).not.toHaveBeenCalled();
  });

  it.each(['ok', 'skipped_no_embedding', 'skipped_insufficient_data', 'disabled'] as const)(
    'submits straight through when KNN validation returns %s',
    async (status) => {
      vi.mocked(api.validateTaskLabel).mockResolvedValue(validated(status));
      vi.mocked(api.annotateTask).mockResolvedValue(submitted());

      const outcome = await submitCurrent({ ...BASE_PARAMS, knnValidationEnabled: true });

      expect(outcome.kind).toBe('submitted');
    }
  );

  it('resubmits without re-checking KNN once the caller confirms a mismatch', async () => {
    vi.mocked(api.annotateTask).mockResolvedValue(submitted());

    const outcome = await submitCurrent({
      ...BASE_PARAMS,
      knnValidationEnabled: true,
      confirmMismatch: true,
    });

    expect(outcome.kind).toBe('submitted');
    expect(api.validateTaskLabel).not.toHaveBeenCalled();
  });

  it('a successful submit updates the task with the new annotation and statuses', async () => {
    const newAnnotation = annotation({ comment: 'hi' });
    vi.mocked(api.annotateTask).mockResolvedValue(submitted({ annotation: newAnnotation }));

    const outcome = await submitCurrent(BASE_PARAMS);

    expect(outcome.kind).toBe('submitted');
    if (outcome.kind !== 'submitted') throw new Error('expected submitted');
    expect(outcome.task.task_status).toBe('done');
    expect(outcome.task.annotations).toEqual([taskRowAnswer(newAnnotation)]);
    expect(outcome.task.assignments).toMatchObject([{ user_id: 'u1', status: 'done' }]);
  });

  it('a skip (no label, no existing annotation) still goes through annotateTask and submits', async () => {
    vi.mocked(api.annotateTask).mockResolvedValue(
      submitted({
        annotation: annotation({ label_id: null }),
        assignment_status: 'skipped',
        task_status: 'skipped',
      })
    );

    const outcome = await submitCurrent({ ...BASE_PARAMS, labelId: null });

    expect(outcome.kind).toBe('submitted');
    expect(api.deleteAnnotation).not.toHaveBeenCalled();
  });

  it('blocks the submit when a required field is unanswered, without calling the API', async () => {
    const fields: FormField[] = [{ id: 1, title: 'Condition', required: true, type: 'text' }];
    seedCampaign(
      makeCampaign({ id: 5, settings: { ...makeCampaign().settings, form_fields: fields } })
    );

    const outcome = await submitCurrent({ ...BASE_PARAMS, formValues: {} });

    expect(outcome).toEqual({ kind: 'blocked', missing: ['Condition'] });
    expect(api.annotateTask).not.toHaveBeenCalled();
  });

  it.each([-1, 120, 1.5])(
    'rejects an invalid optional count (%s) before sending it',
    async (count) => {
      const fields: FormField[] = [
        { id: 1, title: 'Count', type: 'number', number_type: 'int', min: 0, max: 100 },
      ];
      seedCampaign(
        makeCampaign({ id: 5, settings: { ...makeCampaign().settings, form_fields: fields } })
      );
      const outcome = await submitCurrent({ ...BASE_PARAMS, formValues: { '1': count } });
      expect(outcome).toEqual({ kind: 'error', message: 'Check the number in Count.' });
      expect(api.annotateTask).not.toHaveBeenCalled();
    }
  );

  it('removes the label via deleteAnnotation when clearing an existing label with no comment', async () => {
    const taskWithAnnotation: TaskRow = {
      ...TASK,
      annotations: [taskRowAnswer(annotation({ id: 7 }))],
    };
    vi.mocked(api.deleteAnnotation).mockResolvedValue(deleted());

    const outcome = await submitCurrent({
      ...BASE_PARAMS,
      task: taskWithAnnotation,
      labelId: null,
      comment: '',
    });

    expect(outcome.kind).toBe('removed');
    if (outcome.kind !== 'removed') throw new Error('expected removed');
    expect(outcome.task.annotations).toEqual([]);
    expect(api.annotateTask).not.toHaveBeenCalled();
  });

  it('removing a label that carries a comment still deletes it rather than skipping', async () => {
    const taskWithAnnotation: TaskRow = {
      ...TASK,
      annotations: [taskRowAnswer(annotation({ id: 7, comment: 'cloudy' }))],
    };
    vi.mocked(api.deleteAnnotation).mockResolvedValue(deleted());

    const outcome = await submitCurrent({
      ...BASE_PARAMS,
      task: taskWithAnnotation,
      labelId: null,
      comment: 'cloudy',
    });

    expect(outcome.kind).toBe('removed');
    expect(api.annotateTask).not.toHaveBeenCalled();
  });

  it('skipping a task you already labelled records the skip instead of deleting it', async () => {
    const taskWithAnnotation: TaskRow = {
      ...TASK,
      annotations: [taskRowAnswer(annotation({ id: 7 }))],
    };
    vi.mocked(api.annotateTask).mockResolvedValue(
      submitted({
        annotation: annotation({ label_id: null }),
        assignment_status: 'skipped',
        task_status: 'skipped',
      })
    );

    const outcome = await submitCurrent({
      ...BASE_PARAMS,
      task: taskWithAnnotation,
      labelId: null,
      comment: '',
      isSkip: true,
    });

    // Skip and Remove Label both submit without a label; only the second one
    // is allowed to take the work off the task.
    expect(outcome.kind).toBe('submitted');
    expect(api.deleteAnnotation).not.toHaveBeenCalled();
  });

  it('returns an error outcome when annotateTask rejects', async () => {
    vi.mocked(api.annotateTask).mockRejectedValue(new Error('network down'));

    const outcome = await submitCurrent(BASE_PARAMS);

    expect(outcome).toEqual({ kind: 'error', message: 'network down' });
  });

  it('reports a task deleted under the annotator as gone, not as an error', async () => {
    vi.mocked(api.annotateTask).mockResolvedValue({
      data: undefined,
      error: { detail: [] },
      request: new Request('http://localhost/api'),
      response: new Response(null, { status: 404 }),
    });

    const outcome = await submitCurrent(BASE_PARAMS);

    expect(outcome).toEqual({ kind: 'gone' });
  });
});
