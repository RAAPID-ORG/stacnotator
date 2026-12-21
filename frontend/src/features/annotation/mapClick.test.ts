import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { configsEqual } from '~/shared/map/interactions';

vi.mock('~/api/client', async (importActual) => {
  const actual = await importActual<typeof import('~/api/client')>();
  return {
    ...actual,
    getAnnotation: vi.fn(),
    getAnnotationIdsInBbox: vi.fn(),
    updateAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
    batchDeleteAnnotations: vi.fn(),
  };
});

import {
  deleteAnnotation,
  getAnnotation,
  getAnnotationIdsInBbox,
  updateAnnotation,
} from '~/api/client';
import { commitEdit, deleteSelection, handleMapClick, useDrawingInteractions } from './drawing';
import { ANNOTATION_LAYER_ID } from './map/compose';
import type { MapClickEvent } from '~/shared/map/types';
import { useWorkStore } from './stores/work';
import { useTasksStore } from './stores/tasks';
import {
  apiSuccess,
  makeAnnotation,
  makeCampaign,
  makeSettings,
  makeTaskRow,
} from './testing/fixtures';
import { seedCampaign } from './testing/seed';

const click = (overrides: Partial<MapClickEvent> = {}): MapClickEvent => ({
  lonLat: [0, 0],
  shiftKey: false,
  ...overrides,
});

const onAnnotation = (id: number) => click({ layerId: ANNOTATION_LAYER_ID, featureId: id });

beforeEach(() => {
  seedCampaign(makeCampaign({ id: 5 }));
  vi.mocked(getAnnotation).mockReset();
  vi.mocked(getAnnotation).mockResolvedValue(
    apiSuccess(makeAnnotation({ id: 7, geometry_wkt: 'POINT (3 4)' }))
  );
  useWorkStore.setState({ tool: 'pan', selection: [], selectionAnchor: null, edit: null });
});

it('discards a polygon sketch when moving to another draw task', () => {
  seedCampaign(
    makeCampaign({
      settings: makeSettings({
        task_output: 'draw',
        labels: [{ id: 1, name: 'tree', geometry_type: 'polygon' }],
      }),
    }),
    { mode: 'tasks' }
  );
  useTasksStore.setState({
    visibleTasks: [makeTaskRow({ id: 1 }), makeTaskRow({ id: 2 })],
    currentIndex: 0,
  });
  useWorkStore.getState().selectLabel(1);
  const { result } = renderHook(useDrawingInteractions);
  const before = result.current.interactions;
  expect(before?.draw).toBeDefined();
  act(() => useTasksStore.setState({ currentIndex: 1 }));
  expect(configsEqual(before, result.current.interactions)).toBe(false);
  act(() => useTasksStore.setState({ visibleTasks: [], currentIndex: 0 }));
  expect(result.current.interactions?.draw).toBeUndefined();
});

describe('selection races', () => {
  beforeEach(() => {
    useWorkStore.setState({ tool: 'edit' });
    vi.mocked(deleteAnnotation).mockClear();
  });

  it.each(['click', 'box'])(
    'ignores a late %s result when deleting a newer selection',
    async (gesture) => {
      const { result } = renderHook(useDrawingInteractions);
      let finish!: () => void;
      const delay = new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (gesture === 'click') {
        vi.mocked(getAnnotation).mockImplementationOnce(async () => {
          await delay;
          return apiSuccess(makeAnnotation({ id: 7 }));
        });
      } else {
        vi.mocked(getAnnotationIdsInBbox).mockImplementationOnce(async () => {
          await delay;
          return apiSuccess({ 7: '2024-01-01T00:00:00Z', 9: '2024-01-01T00:00:00Z' });
        });
      }
      vi.mocked(getAnnotation).mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 8 })));
      await act(async () => {
        if (gesture === 'box') result.current.interactions!.boxSelect!.onBox([0, 0, 1, 1], []);
        else void handleMapClick(onAnnotation(7));
        await handleMapClick(onAnnotation(8));
        finish();
      });
      await act(async () => {
        await deleteSelection();
      });
      expect(deleteAnnotation).toHaveBeenCalledWith({
        path: { campaign_id: 5, annotation_id: 8 },
        query: { expected_updated_at: makeAnnotation().updated_at },
      });
    }
  );

  it('ignores a drag ending on old handles after a new shape opens', async () => {
    await handleMapClick(onAnnotation(7));
    const { result } = renderHook(useDrawingInteractions);
    const handles = result.current.interactions!.edit!;
    vi.mocked(getAnnotation).mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 8 })));
    await act(async () => handleMapClick(onAnnotation(8)));
    act(() => handles.onGeometryChange({ type: 'Point', coordinates: [5, 6] }));
    expect(useWorkStore.getState().edit?.pending).toBeNull();
  });

  it('uses the saved flag revision when another edit starts before the flag is saved', async () => {
    await handleMapClick(onAnnotation(7));
    const work = useWorkStore.getState();
    const revision = '2026-08-01T00:01:02.123456Z';
    vi.mocked(updateAnnotation)
      .mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 7, updated_at: revision })))
      .mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 7, comment: 'details' })));
    await Promise.all([
      work.saveEditFlag(true, 'verify'),
      work.saveEdit(work.edit!.annotation, { comment: 'details' }),
    ]);
    expect(vi.mocked(updateAnnotation).mock.calls.at(-1)?.[0].query.expected_updated_at).toBe(
      revision
    );
    expect(useWorkStore.getState().edit?.annotation.comment).toBe('details');
  });
  it('does not attach a late flag response to another shape being moved', async () => {
    await handleMapClick(onAnnotation(7));
    vi.mocked(updateAnnotation).mockImplementationOnce(async () => {
      await Promise.resolve();
      return apiSuccess(makeAnnotation({ id: 7, flagged_for_review: true }));
    });
    const saving = useWorkStore.getState().saveEditFlag(true, null);
    vi.mocked(getAnnotation).mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 8 })));
    await handleMapClick(onAnnotation(8));
    await saving;
    useWorkStore.getState().setPendingGeometry({ type: 'Point', coordinates: [5, 6] });
    vi.mocked(updateAnnotation).mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 8 })));
    await commitEdit();
    expect(vi.mocked(updateAnnotation).mock.calls.at(-1)?.[0].path.annotation_id).toBe(8);
  });
});

// Reading an annotation is not editing it: Pan opens the record and anchors the
// controls on it, and the edit tool is what adds vertex handles on top.
describe('clicking an annotation in Pan', () => {
  it('opens the record and anchors its controls on the geometry', async () => {
    await handleMapClick(onAnnotation(7));

    const state = useWorkStore.getState();
    expect(state.edit?.annotation.id).toBe(7);
    expect(state.selection).toEqual([7]);
    expect(state.selectionAnchor).toEqual([3, 4]);
  });

  it('closes it again on a click that hits nothing', async () => {
    await handleMapClick(onAnnotation(7));
    await handleMapClick(click());

    expect(useWorkStore.getState().edit).toBeNull();
    expect(useWorkStore.getState().selectionAnchor).toBeNull();
  });

  it('leaves the map alone while a box gesture is ending', async () => {
    await handleMapClick(click({ ...onAnnotation(7), shiftKey: true }));
    expect(getAnnotation).not.toHaveBeenCalled();
  });
});
