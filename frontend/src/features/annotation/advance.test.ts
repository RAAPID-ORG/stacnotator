import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '~/api/client';
import {
  apiSuccess,
  makeCampaign,
  makeTask,
  makeTaskAnnotation,
  makeTaskRow,
} from './testing/fixtures';
import { seedCampaign } from './testing/seed';
import { UNASSIGNED, type TaskFilter } from './campaign/tasks';
import { useTasksStore } from './stores/tasks';
import { useWorkStore } from './stores/work';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { advance, goToNextTask, submitAnnotation } from './taskActions';

vi.mock('~/api/client', async () => {
  const actual = await vi.importActual<typeof import('~/api/client')>('~/api/client');
  return { ...actual, claimNextTask: vi.fn(), annotateTask: vi.fn() };
});

const POOL: TaskFilter = {
  assignedTo: [UNASSIGNED],
  statuses: ['pending'],
  selectedLabelIds: [],
  selectedConfidences: [],
  flaggedOnly: false,
  taskSetId: null,
};
const MINE: TaskFilter = { ...POOL, assignedTo: ['u1'] };

const free = (id: number) => makeTask({ id, annotation_number: id });

const alerts: string[] = [];
beforeEach(() => {
  vi.mocked(api.claimNextTask).mockReset();
  vi.mocked(api.annotateTask).mockReset();
  alerts.length = 0;
  useLayoutStore.setState({ showAlert: (message) => alerts.push(message) });
});

const currentId = () => {
  const { visibleTasks, currentIndex } = useTasksStore.getState();
  return visibleTasks[currentIndex]?.id;
};

const claimedBy = (task: ReturnType<typeof free>, userId: string) => ({
  ...task,
  claimed_by_user_id: userId,
  claimed_at: new Date().toISOString(),
});

describe('advance', () => {
  it('claims among the free tasks ahead, in list order, and opens the one it got', async () => {
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1), free(2), free(3)],
      filter: POOL,
    });
    // Somebody else took 2 since this session last heard.
    vi.mocked(api.claimNextTask).mockResolvedValue(apiSuccess({ task: claimedBy(free(3), 'u1') }));

    await advance();

    expect(currentId()).toBe(3);
    expect(vi.mocked(api.claimNextTask).mock.calls[0][0].body).toEqual({ candidate_ids: [2, 3] });
  });

  it('carries on through the list past free tasks somebody else got to first', async () => {
    const assigned = makeTask({
      id: 3,
      annotation_number: 3,
      assignments: [{ user_id: 'u1', status: 'pending' }],
    });
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1), free(2), assigned],
      filter: { ...POOL, assignedTo: [UNASSIGNED, 'u1'] },
    });
    vi.mocked(api.claimNextTask).mockResolvedValue(apiSuccess({ task: null }));

    await advance();

    expect(currentId()).toBe(3);
    expect(api.claimNextTask).toHaveBeenCalledTimes(1);
  });

  it('never claims a task the filter hides', async () => {
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1), free(2)],
      filter: { ...POOL, flaggedOnly: true },
    });

    await advance();

    expect(api.claimNextTask).not.toHaveBeenCalled();
  });

  it('says so once every free task ahead was taken', async () => {
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1), free(2)],
      filter: POOL,
    });
    vi.mocked(api.claimNextTask).mockResolvedValue(apiSuccess({ task: null }));

    await advance();

    expect(currentId()).toBe(1);
    expect(alerts).toContainEqual(expect.stringContaining('No other tasks left'));
  });

  it('shows the all-done state once the task just finished was the last', async () => {
    const catalog = seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1)],
      filter: POOL,
    });
    useTasksStore.getState().replaceTask(
      makeTaskRow({
        id: 1,
        annotation_number: 1,
        task_status: 'done',
        annotations: [{ created_by_user_id: 'u1' }],
      }),
      catalog
    );

    await advance();

    expect(useTasksStore.getState().visibleTasks).toEqual([]);
    expect(api.claimNextTask).not.toHaveBeenCalled();
  });

  it('steps locally for a filter that is a fixed list, without a round trip', async () => {
    const assigned = (id: number) =>
      makeTask({ id, annotation_number: id, assignments: [{ user_id: 'u1', status: 'pending' }] });
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [assigned(1), assigned(2)],
      filter: MINE,
    });

    await advance();

    expect(currentId()).toBe(2);
    expect(api.claimNextTask).not.toHaveBeenCalled();
  });

  it('keeps the user where they are when the request fails', async () => {
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1), free(2)],
      filter: POOL,
    });
    vi.mocked(api.claimNextTask).mockRejectedValue(new Error('network down'));

    await advance();

    expect(currentId()).toBe(1);
    expect(alerts).toContainEqual(expect.stringContaining('network down'));
  });
});

describe('a step while a save is out', () => {
  const assigned = (id: number) =>
    makeTask({ id, annotation_number: id, assignments: [{ user_id: 'u1', status: 'pending' }] });

  it('a slow save does not pull the user off a task they moved to meanwhile', async () => {
    const catalog = seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [assigned(1), assigned(2), assigned(3)],
      filter: MINE,
    });
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    vi.mocked(api.annotateTask).mockImplementation(async () => {
      await landed;
      return apiSuccess({
        annotation: makeTaskAnnotation({ id: 50, label_id: 10 }),
        assignment_status: 'done',
        task_status: 'done',
      });
    });
    useWorkStore.getState().setSelectedLabelId(10);

    const saving = submitAnnotation();
    // The filter panel stays usable during a save, and can change the task.
    useTasksStore.getState().goToAnnotationNumber(3, catalog);
    land();
    await saving;

    expect(currentId()).toBe(3);
  });

  it('quick presses of Next take one step per round trip instead of racing', async () => {
    seedCampaign(makeCampaign(), {
      currentUserId: 'u1',
      tasks: [free(1), free(2), free(3)],
      filter: POOL,
    });
    vi.mocked(api.claimNextTask).mockResolvedValue(apiSuccess({ task: claimedBy(free(2), 'u1') }));

    await Promise.all([goToNextTask(), goToNextTask(), goToNextTask()]);

    expect(api.claimNextTask).toHaveBeenCalledTimes(1);
    expect(currentId()).toBe(2);
  });
});
