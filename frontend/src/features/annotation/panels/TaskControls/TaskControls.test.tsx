import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '~/api/client';
import type { TaskOut, CampaignOutFull } from '~/api/client';
import { buildImageryCatalog } from '../../campaign/imagery';
import {
  apiSuccess,
  makeCampaign,
  makeSettings,
  makeClaimTaskResponse,
  makeTask,
  makeTaskAnnotation,
  makeTaskSummary,
} from '~/features/annotation/testing/fixtures';
import { taskRowFromTaskOut } from '~/shared/utils/taskSummary';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { useCampaignStore } from '../../stores/campaign';
import { useWorkStore } from '../../stores/work';
import { TaskControls } from './TaskControls';
import { useTasksStore } from '../../stores/tasks';
import { pageKeymap, resetNavMemory } from '../../keymap';

vi.mock('~/api/client', async () => {
  const actual = await vi.importActual<typeof import('~/api/client')>('~/api/client');
  return {
    ...actual,
    claimTask: vi.fn(),
    annotateTask: vi.fn(),
    deleteAnnotation: vi.fn(),
    getTaskSummary: vi.fn(),
    getTaskDetails: vi.fn(),
  };
});

function press(key: string) {
  const binding = pageKeymap().find((b) => b.key === key && (!b.when || b.when()));
  binding!.run(new KeyboardEvent('keydown', { key }));
}

const FILTER = {
  assignedTo: [],
  statuses: ['pending' as const],
  selectedLabelIds: [],
  selectedConfidences: [],
  flaggedOnly: false,
  taskSetId: null,
};

/** Seeds the campaign store the way a load would, then the task session. */
function seed(campaign: CampaignOutFull, tasks: TaskOut[]): void {
  const catalog = buildImageryCatalog(campaign);
  useCampaignStore.setState({
    campaign,
    catalog,
    view: null,
    workMode: 'tasks',
    isMobile: false,
    currentUserId: 'u1',
  });
  useTasksStore.getState().initialize({
    tasks: tasks.map(taskRowFromTaskOut),
    taskSets: [],
    syncCursor: null,
    filter: FILTER,
    now: 0,
    catalog,
  });
  useTasksStore.setState({ currentDetails: tasks[0] ?? null });
}

// No assignments (unassigned_tasks gates it) and someone else's annotation
// already on it, so useClaims' requestClaim no-ops without hitting the network
// stub (isClaimable is false once a task carries any annotation).
const NOT_ALLOWED_TASK: TaskOut = makeTask({
  id: 1,
  annotation_number: 1,
  annotations: [makeTaskAnnotation({ id: 9, label_id: 5, created_by_user_id: 'someone-else' })],
});

const alerts: string[] = [];
beforeEach(() => {
  vi.mocked(api.getTaskDetails).mockResolvedValue(apiSuccess({ campaign_id: 1, tasks: [] }));
  alerts.length = 0;
  useLayoutStore.setState({ showAlert: (message) => alerts.push(message) });
});

afterEach(() => {
  useTasksStore.getState().reset();
  useWorkStore.getState().resetForm();
  useCampaignStore.getState().setReviewMode(false);
});

describe('classify submission', () => {
  beforeEach(() => {
    const labels = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1,
      name: `label ${i + 1}`,
      geometry_type: 'polygon' as const,
    }));
    seed(
      makeCampaign({ viewer_is_authoritative_reviewer: true, settings: makeSettings({ labels }) }),
      [
        makeTask({ annotations: [makeTaskAnnotation({ label_id: 5 })] }),
        makeTask({
          id: 2,
          annotation_number: 2,
          annotations: [makeTaskAnnotation({ id: 9, created_by_user_id: 'someone-else' })],
        }),
      ]
    );
    useWorkStore.setState({ selectedLabelId: 5 });
    useLayoutStore.setState({ showConfirmDialog: vi.fn().mockResolvedValue(true) });
    vi.mocked(api.annotateTask).mockResolvedValue(
      apiSuccess({
        annotation: makeTaskAnnotation(),
        task_status: 'done',
        assignment_status: 'done',
      })
    );
  });

  afterEach(() => {
    resetNavMemory();
    vi.useRealTimers();
    vi.mocked(api.annotateTask).mockReset();
    useLayoutStore.setState({
      showConfirmDialog: useLayoutStore.getInitialState().showConfirmDialog,
    });
  });

  it('drops the buffered digit on navigation', () => {
    vi.useFakeTimers();
    press('1');
    useTasksStore.setState({ currentIndex: 1 });
    useWorkStore.setState({ selectedLabelId: null });
    vi.runOnlyPendingTimers();
    expect(useWorkStore.getState().selectedLabelId).toBeNull();
  });

  it('submits a fast label correction before the second-digit timeout', async () => {
    press('1');
    await act(async () => press('enter'));
    expect(vi.mocked(api.annotateTask).mock.calls[0]?.[0].body.label_id).toBe(1);
  });

  it('does not combine digits typed on different tasks before the page rerenders', () => {
    press('1');
    useTasksStore.setState({ currentIndex: 1 });
    press('2');
    expect(useWorkStore.getState().selectedLabelId).toBe(2);
  });

  it('keeps a click made after a partial numeric shortcut', async () => {
    render(<TaskControls />);
    press('1');
    fireEvent.click(screen.getByText('Label 3'));
    await act(async () => press('enter'));
    expect(vi.mocked(api.annotateTask).mock.calls[0]?.[0].body.label_id).toBe(3);
  });

  it('never removes an existing answer in authoritative mode', async () => {
    render(<TaskControls />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Submit as authoritative' }));
    act(() => useWorkStore.getState().setSelectedLabelId(null));
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Submit authoritative' });
    expect(button.disabled).toBe(true);
    await act(async () => press('enter'));
    expect(api.deleteAnnotation).not.toHaveBeenCalled();
    expect(useLayoutStore.getState().showConfirmDialog).not.toHaveBeenCalled();
  });

  it('confirms and submits an authoritative answer with Enter', async () => {
    render(<TaskControls />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Submit as authoritative' }));
    await act(async () => press('enter'));
    expect(useLayoutStore.getState().showConfirmDialog).toHaveBeenCalledOnce();
    expect(vi.mocked(api.annotateTask).mock.calls[0]?.[0].body).toMatchObject({
      label_id: 5,
      is_authoritative: true,
    });
  });
});

describe('TaskControls labelling policy', () => {
  it('shows the not-allowed notice and disables Submit when unassigned_tasks denies the viewer', async () => {
    const campaign = makeCampaign({
      settings: makeSettings({
        labelling_policy: {
          explore: { kinds: ['anyone'] },
          assigned_tasks: { kinds: ['anyone'] },
          complete_assigned: { kinds: ['anyone'] },
          modify_others: { kinds: ['admins'] },
          unassigned_tasks: { kinds: [] },
        },
        labels: [{ id: 5, name: 'water', geometry_type: 'polygon' }],
      }),
    });
    seed(campaign, [NOT_ALLOWED_TASK]);

    render(<TaskControls />);

    expect(await screen.findByTestId('policy-not-allowed-notice')).toBeTruthy();
    const submitButton = screen.getByRole('button', { name: /submit/i }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);
  });

  it('allows labelling and hides the notice when the policy permits it', async () => {
    const campaign = makeCampaign({
      settings: makeSettings({
        labelling_policy: {
          explore: { kinds: ['anyone'] },
          assigned_tasks: { kinds: ['anyone'] },
          complete_assigned: { kinds: ['anyone'] },
          modify_others: { kinds: ['admins'] },
          unassigned_tasks: { kinds: ['anyone'] },
        },
        labels: [{ id: 5, name: 'water', geometry_type: 'polygon' }],
      }),
    });
    seed(campaign, [NOT_ALLOWED_TASK]);

    render(<TaskControls />);

    expect(await screen.findByText('Water')).toBeTruthy();
    expect(screen.queryByTestId('policy-not-allowed-notice')).toBeNull();
  });
});

const OPEN_TASK: TaskOut = makeTask({ id: 2, annotation_number: 2 });

const OPEN_POLICY = makeCampaign({
  settings: makeSettings({
    labelling_policy: {
      explore: { kinds: ['anyone'] },
      assigned_tasks: { kinds: ['anyone'] },
      complete_assigned: { kinds: ['anyone'] },
      modify_others: { kinds: ['admins'] },
      unassigned_tasks: { kinds: ['anyone'] },
    },
    labels: [{ id: 5, name: 'water', geometry_type: 'polygon' }],
  }),
});

// A claim is advisory. Somebody else holding the task is worth showing, but
// it must not move the user off a task they are entitled to label.
describe('TaskControls claim conflict', () => {
  it('stays on a task somebody else holds instead of skipping past it', async () => {
    vi.mocked(api.claimTask).mockResolvedValue(
      apiSuccess(
        makeClaimTaskResponse({
          task_id: OPEN_TASK.id,
          claimed: false,
          holder_user_id: 'someone-else',
          holder_display_name: 'Ada',
        })
      )
    );
    seed(OPEN_POLICY, [OPEN_TASK]);

    render(<TaskControls />);

    await waitFor(() => expect(api.claimTask).toHaveBeenCalled());
    expect(alerts).toEqual([]);
    expect(useTasksStore.getState().currentIndex).toBe(0);
  });
});

describe('TaskControls live sync', () => {
  it('says so when the poll finds the current task answered by someone else', async () => {
    vi.mocked(api.claimTask).mockResolvedValue(
      apiSuccess(makeClaimTaskResponse({ task_id: OPEN_TASK.id, claimed: true }))
    );
    const answered: TaskOut = {
      ...OPEN_TASK,
      task_status: 'done',
      annotations: [makeTaskAnnotation({ id: 30, created_by_user_id: 'someone-else' })],
    };
    vi.mocked(api.getTaskSummary).mockResolvedValue(
      apiSuccess(makeTaskSummary([taskRowFromTaskOut(answered)], '2024-01-01T00:00:05Z'))
    );
    vi.mocked(api.getTaskDetails).mockResolvedValue(
      apiSuccess({ campaign_id: 1, tasks: [answered] })
    );
    seed(OPEN_POLICY, [OPEN_TASK]);
    render(<TaskControls />);
    expect(screen.queryByTestId('answered-elsewhere-notice')).toBeNull();

    await act(() => useTasksStore.getState().syncRemoteTasks());

    expect(screen.getByTestId('answered-elsewhere-notice').textContent).toBe(
      'Someone else just answered this task.'
    );
  });
});

// A draw task is answered by the shapes drawn around it, so the panel swaps
// the label form for the drawing tools and Done records that answer.
describe('TaskControls draw task', () => {
  it('finishes the task as drawn, with no label', async () => {
    vi.mocked(api.claimTask).mockResolvedValue(
      apiSuccess(makeClaimTaskResponse({ task_id: OPEN_TASK.id, claimed: true }))
    );
    vi.mocked(api.annotateTask).mockResolvedValue(
      apiSuccess({
        annotation: makeTaskAnnotation({ id: 11, label_id: null, outcome: 'drawn' }),
        task_status: 'done',
        assignment_status: 'done',
      })
    );
    seed(makeCampaign({ settings: { ...OPEN_POLICY.settings, task_output: 'draw' } }), [
      { ...OPEN_TASK, drawn_by_user_ids: ['u1'] },
    ]);

    render(<TaskControls />);
    expect(screen.queryByRole('button', { name: /submit/i })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));

    await waitFor(() => expect(api.annotateTask).toHaveBeenCalled());
    expect(vi.mocked(api.annotateTask).mock.calls[0][0].body).toMatchObject({
      label_id: null,
      outcome: 'drawn',
    });
  });

  it('turns Nothing here off once this user has drawn on the task', async () => {
    seed(makeCampaign({ settings: { ...OPEN_POLICY.settings, task_output: 'draw' } }), [
      { ...OPEN_TASK, drawn_by_user_ids: ['u1'] },
    ]);

    render(<TaskControls />);

    const nothingHere = await screen.findByRole('button', { name: 'Nothing here' });
    expect((nothingHere as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Done only while this user has a shape on the task', async () => {
    seed(makeCampaign({ settings: { ...OPEN_POLICY.settings, task_output: 'draw' } }), [OPEN_TASK]);
    render(<TaskControls />);
    const done = await screen.findByRole('button', { name: 'Done' });
    const nothingHere = screen.getByRole('button', { name: 'Nothing here' });
    expect(done).toHaveProperty('disabled', true);

    act(() => useWorkStore.getState().noteDrawn({ output_of_task_id: OPEN_TASK.id }, [21]));
    expect(done).toHaveProperty('disabled', false);
    expect(nothingHere).toHaveProperty('disabled', true);

    act(() => useWorkStore.getState().recordDeletes([21]));
    expect(done).toHaveProperty('disabled', true);
    expect(nothingHere).toHaveProperty('disabled', false);
  });

  it('allows Nothing here after the server reports the last batch shape was removed', async () => {
    seed(makeCampaign({ settings: { ...OPEN_POLICY.settings, task_output: 'draw' } }), [OPEN_TASK]);
    useWorkStore.getState().noteDrawn({ output_of_task_id: OPEN_TASK.id }, []);
    vi.mocked(api.getTaskSummary).mockResolvedValue(
      apiSuccess(makeTaskSummary([taskRowFromTaskOut(OPEN_TASK)], '2024-01-01T00:00:05Z'))
    );
    render(<TaskControls />);
    const nothingHere = await screen.findByRole('button', { name: 'Nothing here' });
    expect(nothingHere).toHaveProperty('disabled', true);
    await act(() => useTasksStore.getState().syncRemoteTasks());
    expect(nothingHere).toHaveProperty('disabled', false);
  });

  it('only removes a submitted drawing answer after confirming Reopen', async () => {
    const answer = makeTaskAnnotation({
      id: 32,
      label_id: null,
      outcome: 'none_found',
      created_by_user_id: 'u1',
    });
    seed(makeCampaign({ settings: { ...OPEN_POLICY.settings, task_output: 'draw' } }), [
      { ...OPEN_TASK, annotations: [answer] },
    ]);
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    useLayoutStore.setState({ showConfirmDialog: confirm });
    vi.mocked(api.deleteAnnotation).mockResolvedValue(
      apiSuccess({ task_status: 'pending', assignment_status: 'pending' })
    );
    render(<TaskControls />);
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    await act(async () => {
      fireEvent.click(reopen);
    });
    expect(api.deleteAnnotation).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(reopen);
    });
    expect(vi.mocked(api.deleteAnnotation).mock.calls[0][0].path.annotation_id).toBe(32);
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
  });
});

describe('TaskControls validate toggle', () => {
  const withEmbeddings = (embedding_year: number | null, embedding_status: string) =>
    makeCampaign({
      embedding_status,
      settings: makeSettings({
        embedding_year,
        labels: [{ id: 5, name: 'water', geometry_type: 'polygon' }],
      }),
    });

  it('is offered once the campaign has its embeddings', async () => {
    seed(withEmbeddings(2023, 'ready'), [NOT_ALLOWED_TASK]);
    render(<TaskControls />);
    expect(await screen.findByText('Validate')).toBeTruthy();
  });

  it('is hidden without embeddings or while they are computed', async () => {
    for (const [year, status] of [
      [null, 'ready'],
      [2023, 'registering'],
    ] as const) {
      seed(withEmbeddings(year, status), [NOT_ALLOWED_TASK]);
      const { unmount } = render(<TaskControls />);
      expect(await screen.findByText('Water')).toBeTruthy();
      expect(screen.queryByText('Validate')).toBeNull();
      unmount();
    }
  });
});

describe('TaskControls stored answers', () => {
  const note = (sliceId: number, text: string) => ({
    slice_id: sliceId,
    text,
    source_name: null,
    start_date: null,
    end_date: null,
  });

  it('keeps slice notes drafted while the stored answer was loading', async () => {
    const answered = makeTask({
      id: 3,
      annotation_number: 3,
      annotations: [
        makeTaskAnnotation({ id: 11, created_by_user_id: 'u1', slice_comments: [note(1, 'old')] }),
      ],
    });
    seed(OPEN_POLICY, [answered]);
    useTasksStore.setState({ currentDetails: null });
    render(<TaskControls />);

    act(() => useWorkStore.getState().setSliceNotes({ 2: note(2, 'typed meanwhile') }));
    act(() => useTasksStore.setState({ currentDetails: answered }));

    await waitFor(() =>
      expect(useWorkStore.getState().sliceNotes).toEqual({
        1: note(1, 'old'),
        2: note(2, 'typed meanwhile'),
      })
    );
  });
});
