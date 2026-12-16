import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormField } from '../campaign/annotation';
import type { LonLat } from '~/shared/map/types';
import { apiSuccess, makeAnnotation, makeCampaign } from '~/features/annotation/testing/fixtures';
import { seedCampaign } from '../testing/seed';
import { deltaIds, deltaWrites, emptyDelta, TILE_REFRESH_AFTER } from '../campaign/annotationDelta';
import { usePrefsStore } from './prefs';
import { MAX_PROBES, useSavedAnnotations, useWorkStore } from './work';

vi.mock('~/api/client', async (importActual) => {
  const actual = await importActual<typeof import('~/api/client')>();
  return {
    ...actual,
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    getAnnotation: vi.fn(),
    getAnnotationChanges: vi.fn(),
  };
});

vi.mock('./campaign', async (importActual) => ({
  ...(await importActual<typeof import('./campaign')>()),
  viewedSliceId: vi.fn(() => null),
}));

import {
  createAnnotation,
  getAnnotation,
  getAnnotationChanges,
  updateAnnotation,
} from '~/api/client';
import { viewedSliceId } from './campaign';

const requiredField: FormField = { id: 1, title: 'Notes', type: 'text', required: true };
const optionalField: FormField = { id: 2, title: 'Remarks', type: 'text', required: false };
const geometry: GeoJSON.Geometry = { type: 'Point', coordinates: [1, 2] };
const savedAnnotation = makeAnnotation({ id: 999 });

/** The store reads the campaign's fields, so a test declares them by seeding
 *  the campaign the draft is being drawn on. */
function seedFields(fields: FormField[]): void {
  seedCampaign(
    makeCampaign({ id: 99, settings: { ...makeCampaign().settings, form_fields: fields } })
  );
}

beforeEach(() => {
  vi.mocked(createAnnotation).mockReset();
  vi.mocked(updateAnnotation).mockReset();
  vi.mocked(getAnnotation).mockReset();
  vi.mocked(getAnnotationChanges).mockReset();
  vi.mocked(viewedSliceId).mockReset().mockReturnValue(null);
  vi.mocked(updateAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
  seedFields([requiredField]);
  useWorkStore.setState({
    selectedLabelId: null,
    comment: '',
    confidence: null,
    flagged: false,
    flagComment: '',
    formValues: {},
    activeFieldIndex: null,
    draft: { phase: 'idle' } as const,
    selection: [],
    edit: null,
    delta: emptyDelta(),
    syncCursor: null,
  });
});

describe('the imagery a shape records', () => {
  it('is the slice it was drawn on, not the one showing when its answers are in', async () => {
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    vi.mocked(viewedSliceId).mockReturnValueOnce(7).mockReturnValue(8);
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ 1: 'answered' });
    await useWorkStore.getState().commitDraft();

    expect(vi.mocked(createAnnotation).mock.calls[0][0].body.imagery_slice_id).toBe(7);
  });
});

describe('draft flow: begin -> drawEnd -> commit', () => {
  it('opens a draft when fields are required, then commits it exactly once even under a concurrent second call', async () => {
    useWorkStore.getState().beginDraft(1);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'sketching', labelId: 1 });

    const outcome = await useWorkStore.getState().drawEnd(geometry);
    expect(outcome).toBe('drafted');
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 1,
      geometry,
      savedId: null,
      sliceId: null,
    });
    expect(createAnnotation).not.toHaveBeenCalled();

    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    useWorkStore.getState().setFormValues({ '1': 'answered' });

    const [first, second] = await Promise.all([
      useWorkStore.getState().commitDraft(),
      useWorkStore.getState().commitDraft(),
    ]);

    expect(createAnnotation).toHaveBeenCalledTimes(1);
    expect(createAnnotation).toHaveBeenCalledWith({
      path: { campaign_id: 99 },
      body: expect.objectContaining({ label_id: 1, geometry_wkt: 'POINT (1 2)' }),
    });
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
  });

  // Explore draws one shape after another with the same label; clearing the
  // answers on a save must not also disarm the tool.
  it('keeps the annotator settings after a successful commit, and clears the answers', async () => {
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    useWorkStore.getState().beginDraft(4);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ '1': 'noted' });
    useWorkStore.getState().setComment('same for every shape');
    useWorkStore.getState().setConfidence(3);

    expect(await useWorkStore.getState().commitDraft()).toBe(true);

    expect(useWorkStore.getState().selectedLabelId).toBe(4);
    expect(useWorkStore.getState().comment).toBe('same for every shape');
    expect(useWorkStore.getState().confidence).toBe(3);
    expect(useWorkStore.getState().formValues).toEqual({});
    expect(useWorkStore.getState().activeFieldIndex).toBeNull();
  });

  it('commitDraft is a no-op when there is no open draft', async () => {
    const ok = await useWorkStore.getState().commitDraft();
    expect(ok).toBe(false);
    expect(createAnnotation).not.toHaveBeenCalled();
  });

  // The Save button and the x reach the same annotation; saving must not be
  // the way to store one with its required questions unanswered.
  it('commitDraft refuses an unanswered required field, leaving the draft open to retry', async () => {
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);

    const ok = await useWorkStore.getState().commitDraft();

    expect(ok).toBe(false);
    expect(createAnnotation).not.toHaveBeenCalled();
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 1,
      geometry,
      savedId: null,
      sliceId: null,
    });

    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    useWorkStore.getState().setFormValues({ '1': 'answered' });
    expect(await useWorkStore.getState().commitDraft()).toBe(true);
  });

  it('commitDraft reverts to the draft phase on a failed save, preserving the geometry for a retry', async () => {
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ '1': 'answered' });
    vi.mocked(createAnnotation).mockRejectedValue(new Error('network error'));

    const ok = await useWorkStore.getState().commitDraft();
    expect(ok).toBe(false);
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 1,
      geometry,
      savedId: null,
      sliceId: null,
    });

    // Retry succeeds once the network recovers.
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    const retried = await useWorkStore.getState().commitDraft();
    expect(retried).toBe(true);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
  });

  it('drawEnd with no custom fields persists immediately without ever entering the draft phase', async () => {
    seedFields([]);
    useWorkStore.getState().beginDraft(2);
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));

    const outcome = await useWorkStore.getState().drawEnd(geometry);
    expect(outcome).toBe('saved');
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
    expect(createAnnotation).toHaveBeenCalledTimes(1);
    expect(createAnnotation).toHaveBeenCalledWith({
      path: { campaign_id: 99 },
      body: expect.objectContaining({ label_id: 2 }),
    });
  });

  it('drawEnd with no custom fields reverts to a retryable draft on a failed save, instead of dropping the shape', async () => {
    seedFields([]);
    useWorkStore.getState().beginDraft(2);
    vi.mocked(createAnnotation).mockRejectedValueOnce(new Error('network error'));

    const outcome = await useWorkStore.getState().drawEnd(geometry);
    expect(outcome).toBe('save-failed');
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 2,
      geometry,
      savedId: null,
      sliceId: null,
    });
    expect(createAnnotation).toHaveBeenCalledTimes(1);

    // The shape is not lost: a normal commitDraft retry can still save it.
    vi.mocked(createAnnotation).mockResolvedValueOnce(apiSuccess(savedAnnotation));
    const retried = await useWorkStore.getState().commitDraft();
    expect(retried).toBe(true);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
  });

  // Nothing required is outstanding, so holding the shape back would only risk
  // losing it: it is stored as drawn and the answers follow as an update.
  it('drawEnd stores the shape immediately when every field is optional, keeping the questions open', async () => {
    seedFields([optionalField]);
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    useWorkStore.getState().beginDraft(3);

    const outcome = await useWorkStore.getState().drawEnd(geometry);

    expect(outcome).toBe('saved');
    expect(createAnnotation).toHaveBeenCalledTimes(1);
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 3,
      geometry,
      savedId: 999,
      savedUpdatedAt: savedAnnotation.updated_at,
      sliceId: null,
    });

    useWorkStore.getState().setFormValues({ '2': 'answered late' });
    expect(await useWorkStore.getState().commitDraft()).toBe(true);

    expect(updateAnnotation).toHaveBeenCalledWith({
      path: { campaign_id: 99, annotation_id: 999 },
      query: { expected_updated_at: savedAnnotation.updated_at },
      body: expect.objectContaining({ label_id: 3, form_values: { '2': 'answered late' } }),
    });
    expect(createAnnotation).toHaveBeenCalledTimes(1);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
    expect(useWorkStore.getState().formValues).toEqual({});
  });

  it('drawEnd leaves a retryable draft when the immediate save fails', async () => {
    seedFields([optionalField]);
    vi.mocked(createAnnotation).mockRejectedValueOnce(new Error('network error'));
    useWorkStore.getState().beginDraft(3);

    const outcome = await useWorkStore.getState().drawEnd(geometry);

    expect(outcome).toBe('save-failed');
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 3,
      geometry,
      savedId: null,
      sliceId: null,
    });

    vi.mocked(createAnnotation).mockResolvedValueOnce(apiSuccess(savedAnnotation));
    expect(await useWorkStore.getState().commitDraft()).toBe(true);
  });

  it('drawEnd is a no-op outside the sketching phase', async () => {
    const outcome = await useWorkStore.getState().drawEnd(geometry);
    expect(outcome).toBe('nothing');
    expect(createAnnotation).not.toHaveBeenCalled();
  });
});

describe('editDraftGeometry', () => {
  it('updates an open draft geometry', async () => {
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    const moved: GeoJSON.Geometry = { type: 'Point', coordinates: [5, 6] };
    useWorkStore.getState().editDraftGeometry(moved);
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 1,
      geometry: moved,
      savedId: null,
      sliceId: null,
    });
  });

  it('is a no-op outside the draft phase', () => {
    useWorkStore.getState().editDraftGeometry(geometry);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
  });
});

describe('closeDraft', () => {
  it('keeps an invalid numeric draft editable and accepts a correction at the boundary', async () => {
    seedFields([{ id: 1, title: 'Cover', type: 'number', required: true, max: 100 }]);
    const work = useWorkStore.getState();
    work.beginDraft(1);
    await work.drawEnd(geometry);
    work.setFormValues({ '1': 120 });
    expect(await work.closeDraft()).toBe('save-failed');
    expect(createAnnotation).not.toHaveBeenCalled();
    expect(useWorkStore.getState().draft.phase).toBe('draft');
    work.setFormValues({ '1': 100 });
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    expect(await work.closeDraft()).toBe('saved');
  });

  it('discards an incomplete draft (required field unanswered)', async () => {
    seedFields([requiredField, { id: 2, type: 'number', title: 'Cover', max: 100 }]);
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ '2': 120 });
    const outcome = await useWorkStore.getState().closeDraft();
    expect(outcome).toBe('discarded');
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
    expect(createAnnotation).not.toHaveBeenCalled();
  });

  it('saves a complete draft', async () => {
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ '1': 'answered' });
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));

    const outcome = await useWorkStore.getState().closeDraft();
    expect(outcome).toBe('saved');
    expect(createAnnotation).toHaveBeenCalledTimes(1);
    expect(useWorkStore.getState().draft).toEqual({ phase: 'idle' });
    expect(useWorkStore.getState().formValues).toEqual({});
  });

  it('reverts to the draft phase on a failed save, instead of discarding the annotation', async () => {
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ '1': 'answered' });
    vi.mocked(createAnnotation).mockRejectedValue(new Error('network error'));

    const outcome = await useWorkStore.getState().closeDraft();
    expect(outcome).toBe('save-failed');
    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 1,
      geometry,
      savedId: null,
      sliceId: null,
    });
    expect(useWorkStore.getState().formValues).toEqual({ '1': 'answered' });

    // Nothing was lost: a normal commitDraft retry can still save it.
    vi.mocked(createAnnotation).mockResolvedValueOnce(apiSuccess(savedAnnotation));
    const retried = await useWorkStore.getState().commitDraft();
    expect(retried).toBe(true);
  });

  it('is a no-op when there is nothing open', async () => {
    const outcome = await useWorkStore.getState().closeDraft();
    expect(outcome).toBe('nothing');
    expect(createAnnotation).not.toHaveBeenCalled();
  });
});

describe('form setters', () => {
  it('setFlagged clears flagComment when turned off', () => {
    useWorkStore.getState().setFlagComment('why');
    useWorkStore.getState().setFlagged(true);
    expect(useWorkStore.getState().flagComment).toBe('why');
    useWorkStore.getState().setFlagged(false);
    expect(useWorkStore.getState().flagComment).toBe('');
  });

  it('setSelection carries the anchor its on-map controls hang from', () => {
    useWorkStore.getState().setSelection({ 1: 'a', 2: 'b', 3: 'c' }, [4, 5]);
    expect(useWorkStore.getState().selection).toEqual([1, 2, 3]);
    expect(useWorkStore.getState().selectionAnchor).toEqual([4, 5]);

    useWorkStore.getState().clearEdit();
    expect(useWorkStore.getState().selectionAnchor).toBeNull();
  });
});

describe('a commit that resolves after the user has moved on', () => {
  /** Deferred createAnnotation: the test decides when the save
   *  returns, which is the window the next shape gets drawn in. */
  function deferSave() {
    let settle: () => void = () => {};
    const pending = new Promise<Awaited<ReturnType<typeof createAnnotation<true>>>>((resolve) => {
      settle = () => resolve(apiSuccess(savedAnnotation));
    });
    vi.mocked(createAnnotation).mockReturnValueOnce(pending);
    return () => settle();
  }

  it('leaves the draft drawn in the meantime alone, answers included', async () => {
    useWorkStore.getState().beginDraft(1);
    await useWorkStore.getState().drawEnd(geometry);
    useWorkStore.getState().setFormValues({ '1': 'first shape' });

    const settle = deferSave();
    const inFlight = useWorkStore.getState().commitDraft();

    // The user draws the next shape and answers it while the first save is out.
    const second: GeoJSON.Geometry = { type: 'Point', coordinates: [3, 4] };
    useWorkStore.getState().beginDraft(2);
    await useWorkStore.getState().drawEnd(second);
    useWorkStore.getState().setFormValues({ '1': 'second shape' });

    settle();
    expect(await inFlight).toBe(true);

    expect(useWorkStore.getState().draft).toEqual({
      phase: 'draft',
      labelId: 2,
      geometry: second,
      savedId: null,
      sliceId: null,
    });
    expect(useWorkStore.getState().formValues).toEqual({ '1': 'second shape' });
  });
});

describe('probe points', () => {
  beforeEach(() => useWorkStore.setState({ probes: [], activeProbe: null }));

  /** Drop `count` probes, each one deliberately added. */
  const drop = (points: LonLat[]) => {
    for (const point of points) useWorkStore.getState().probeAt(point, true);
  };

  it('drops the first probe on a click and moves that one afterwards', () => {
    const work = useWorkStore.getState();
    work.probeAt([1, 2]);
    work.probeAt([3, 4]);

    expect(useWorkStore.getState().probes).toEqual([[3, 4]]);
    expect(useWorkStore.getState().activeProbe).toBe(0);
  });

  describe('saved polygon probes', () => {
    const polygonAnnotation = makeAnnotation({
      geometry_wkt: 'MULTIPOLYGON (((0 0, 2 0, 2 2, 0 2, 0 0)))',
    });

    beforeEach(() => {
      useWorkStore.getState().resetAll();
      useWorkStore.getState().setProbeMode('select');
      void useWorkStore.getState().selectTool('timeseries');
    });

    it('loads full saved geometry without opening an edit or creating an annotation', async () => {
      vi.mocked(getAnnotation).mockResolvedValue(apiSuccess(polygonAnnotation));
      await useWorkStore.getState().probeAnnotation(polygonAnnotation.id);
      expect(useWorkStore.getState().probes).toEqual([
        {
          type: 'MultiPolygon',
          coordinates: [
            [
              [
                [0, 0],
                [2, 0],
                [2, 2],
                [0, 2],
                [0, 0],
              ],
            ],
          ],
        },
      ]);
      expect(useWorkStore.getState().edit).toBeNull();
      expect(createAnnotation).not.toHaveBeenCalled();
    });

    it.each(['mode', 'tool', 'clear', 'point', 'reset'] as const)(
      'discards a polygon response after a %s change',
      async (change) => {
        let finish!: (value: ReturnType<typeof apiSuccess<typeof polygonAnnotation>>) => void;
        vi.mocked(getAnnotation).mockReturnValueOnce(
          new Promise<Awaited<ReturnType<typeof getAnnotation<true>>>>((resolve) => {
            finish = resolve;
          })
        );
        const request = useWorkStore.getState().probeAnnotation(polygonAnnotation.id);
        const work = useWorkStore.getState();
        if (change === 'mode') work.setProbeMode('draw');
        if (change === 'tool') await work.selectTool('pan');
        if (change === 'clear') work.clearProbes();
        if (change === 'point') work.probeAt([9, 9]);
        if (change === 'reset') work.resetAll();
        finish(apiSuccess(polygonAnnotation));
        await request;
        expect(useWorkStore.getState().probes).toEqual(change === 'point' ? [[9, 9]] : []);
      }
    );
  });

  it('adds another only when the + control armed it, then goes back to moving', () => {
    drop([
      [1, 2],
      [3, 4],
    ]);
    expect(useWorkStore.getState().probes).toEqual([
      [1, 2],
      [3, 4],
    ]);

    useWorkStore.getState().probeAt([5, 6]);
    expect(useWorkStore.getState().probes).toEqual([
      [1, 2],
      [5, 6],
    ]);
  });

  it('moves whichever probe was picked up, not just the newest', () => {
    drop([
      [1, 2],
      [3, 4],
    ]);
    useWorkStore.getState().selectProbe(0);
    useWorkStore.getState().probeAt([9, 9]);

    expect(useWorkStore.getState().probes).toEqual([
      [9, 9],
      [3, 4],
    ]);
  });

  it('drops the oldest past the cap rather than refusing the click', () => {
    drop(Array.from({ length: MAX_PROBES + 1 }, (_, i): LonLat => [i, 0]));
    const points = useWorkStore.getState().probes;
    expect(points).toHaveLength(MAX_PROBES);
    expect(points[0]).toEqual([1, 0]);
    expect(points.at(-1)).toEqual([MAX_PROBES, 0]);
  });

  it('removes one by index, keeping the active marker on the same probe', () => {
    drop([
      [1, 2],
      [3, 4],
      [5, 6],
    ]);
    expect(useWorkStore.getState().activeProbe).toBe(2);

    useWorkStore.getState().removeProbe(1);
    expect(useWorkStore.getState().probes).toEqual([
      [1, 2],
      [5, 6],
    ]);
    expect(useWorkStore.getState().activeProbe).toBe(1);

    useWorkStore.getState().clearProbes();
    expect(useWorkStore.getState().probes).toEqual([]);
    expect(useWorkStore.getState().activeProbe).toBeNull();
  });
});

// A write rides in the delta until the tiles are refetched, so the map shows it
// without dropping every loaded tile.
describe('what the tiles have not caught up with', () => {
  const changes = (over: Partial<Parameters<typeof apiSuccess>[0]> = {}) =>
    apiSuccess({
      server_time: '2026-08-19T10:00:00Z',
      changes: [],
      truncated: false,
      ...over,
    });

  it('draws a saved shape without changing the tile cache key', async () => {
    seedFields([optionalField]);
    const { tileKey } = useWorkStore.getState();
    vi.mocked(createAnnotation).mockResolvedValue(apiSuccess(savedAnnotation));
    useWorkStore.getState().beginDraft(1);

    expect(await useWorkStore.getState().drawEnd(geometry)).toBe('saved');

    expect(useWorkStore.getState().tileKey).toBe(tileKey);
    expect(deltaWrites(useWorkStore.getState().delta)).toEqual([
      { id: 999, labelId: 1, geometry, origin: 'local' },
    ]);
  });

  it('refetches the tiles once the delta is full', () => {
    const { tileKey } = useWorkStore.getState();
    const many = Array.from({ length: TILE_REFRESH_AFTER }, (_, i) => ({
      id: i + 1,
      labelId: 1,
      geometry,
      origin: 'local' as const,
    }));

    useWorkStore.getState().recordWrites(many);

    expect(useWorkStore.getState().tileKey).not.toBe(tileKey);
    // Still drawn: the tiles carrying them are only now being fetched.
    expect(deltaWrites(useWorkStore.getState().delta)).toHaveLength(TILE_REFRESH_AFTER);
  });

  it('marks another annotator down as remote, and its own work as its own', async () => {
    seedCampaign(makeCampaign({ id: 99 }), { currentUserId: 'me' });
    vi.mocked(getAnnotationChanges).mockResolvedValue(
      changes({
        changes: [
          { id: 1, label_id: 3, created_by_user_id: 'someone-else', geometry_wkt: 'POINT(1 2)' },
          { id: 2, label_id: 3, created_by_user_id: 'me', geometry_wkt: 'POINT(3 4)' },
        ],
      })
    );

    await useWorkStore.getState().syncRemoteAnnotations();

    expect(deltaWrites(useWorkStore.getState().delta).map((w) => [w.id, w.origin])).toEqual([
      [1, 'remote'],
      [2, 'local'],
    ]);
    expect(useWorkStore.getState().syncCursor).toBe('2026-08-19T10:00:00Z');
  });

  it('stops drawing what another annotator deleted', async () => {
    seedCampaign(makeCampaign({ id: 99 }), { currentUserId: 'me' });
    useWorkStore.getState().recordWrites([{ id: 7, labelId: 1, geometry, origin: 'local' }]);
    vi.mocked(getAnnotationChanges).mockResolvedValue(changes({ deleted: [7] }));

    await useWorkStore.getState().syncRemoteAnnotations();

    expect(deltaWrites(useWorkStore.getState().delta)).toEqual([]);
    // Still the delta's business: the tiles have not caught up either.
    expect(deltaIds(useWorkStore.getState().delta)).toEqual(new Set([7]));
  });

  it('draws a deleted shape again when another annotator restores it', async () => {
    useWorkStore.getState().recordDeletes([7]);
    vi.mocked(getAnnotationChanges).mockResolvedValue(
      changes({
        changes: [
          { id: 7, label_id: 1, created_by_user_id: 'someone-else', geometry_wkt: 'POINT(1 2)' },
        ],
      })
    );

    await useWorkStore.getState().syncRemoteAnnotations();

    expect(deltaWrites(useWorkStore.getState().delta)).toEqual([
      { id: 7, labelId: 1, geometry, origin: 'remote' },
    ]);
  });

  it('does not apply an old poll over a delete made while it was in flight', async () => {
    let resolve!: (value: ReturnType<typeof changes>) => void;
    const response = new Promise<ReturnType<typeof changes>>((done) => {
      resolve = done;
    });
    vi.mocked(getAnnotationChanges).mockReturnValueOnce(response);
    const poll = useWorkStore.getState().syncRemoteAnnotations();
    useWorkStore.getState().recordDeletes([7]);
    resolve(
      changes({
        changes: [{ id: 7, label_id: 1, created_by_user_id: 'u1', geometry_wkt: 'POINT(1 2)' }],
      })
    );

    await poll;

    expect(deltaWrites(useWorkStore.getState().delta)).toEqual([]);
    expect(useWorkStore.getState().syncCursor).toBeNull();
  });

  it('ends the edit of a shape another annotator deleted', async () => {
    seedCampaign(makeCampaign({ id: 99 }), { currentUserId: 'me' });
    useWorkStore.setState({
      edit: { annotation: makeAnnotation({ id: 7 }), geometry, pending: geometry, busy: false },
      selection: [7],
    });
    vi.mocked(getAnnotationChanges).mockResolvedValue(changes({ deleted: [7] }));

    await useWorkStore.getState().syncRemoteAnnotations();

    expect(useWorkStore.getState().edit).toBeNull();
    expect(useWorkStore.getState().selection).toEqual([]);
  });

  // The click is how we find out, so it is also where we stop drawing it.
  it('drops an annotation that is already gone when it is opened', async () => {
    seedCampaign(makeCampaign({ id: 99 }), { currentUserId: 'me' });
    vi.mocked(getAnnotation).mockResolvedValue({
      data: undefined,
      error: { detail: [] },
      request: new Request('http://test'),
      response: new Response(null, { status: 404 }),
    });

    await useWorkStore.getState().openEdit(7);

    expect(deltaIds(useWorkStore.getState().delta)).toEqual(new Set([7]));
    expect(useWorkStore.getState().edit).toBeNull();
  });

  it('asks the next poll for changes since the last one', async () => {
    seedCampaign(makeCampaign({ id: 99 }), { currentUserId: 'me' });
    vi.mocked(getAnnotationChanges).mockResolvedValue(changes());

    await useWorkStore.getState().syncRemoteAnnotations();
    await useWorkStore.getState().syncRemoteAnnotations();

    expect(vi.mocked(getAnnotationChanges).mock.calls[0][0].query?.since).toBeNull();
    expect(vi.mocked(getAnnotationChanges).mock.calls[1][0].query?.since).toBe(
      '2026-08-19T10:00:00Z'
    );
  });

  it('retires stale overlay writes even when the delta missed their deletion', async () => {
    const work = useWorkStore.getState();
    work.recordWrites([{ id: 7, labelId: 1, geometry, origin: 'local' }]);
    useWorkStore.setState({ reconcileAt: 0 });
    vi.mocked(getAnnotationChanges).mockResolvedValue(changes());
    await work.syncRemoteAnnotations();
    expect(useWorkStore.getState().tileKey).not.toBe(work.tileKey);
    expect(deltaIds(useWorkStore.getState().delta).size).toBe(0);
  });

  // More than an overlay should draw: the tiles are the cheaper way to catch up.
  it('refetches the tiles rather than merging a truncated poll', async () => {
    seedCampaign(makeCampaign({ id: 99 }), { currentUserId: 'me' });
    const { tileKey } = useWorkStore.getState();
    vi.mocked(getAnnotationChanges).mockResolvedValue(changes({ truncated: true }));

    await useWorkStore.getState().syncRemoteAnnotations();

    expect(useWorkStore.getState().tileKey).not.toBe(tileKey);
    expect(deltaWrites(useWorkStore.getState().delta)).toEqual([]);
  });
});

describe('what the map draws saved annotations from', () => {
  it("carries the annotator's own label styles, which is what the tiles paint with", () => {
    seedCampaign(makeCampaign({ id: 99 }));
    usePrefsStore.getState().setLabelStyle(1, { fillColor: '#ff0000' });

    const { result } = renderHook(() => useSavedAnnotations());

    expect(result.current.labelStyles?.[1]).toEqual({ fillColor: '#ff0000' });
  });

  it('hands the same object back until something it is made of changes', () => {
    seedCampaign(makeCampaign({ id: 99 }));
    const { result, rerender } = renderHook(() => useSavedAnnotations());
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);

    useWorkStore.getState().recordWrites([{ id: 1, labelId: 1, geometry, origin: 'local' }]);
    rerender();
    expect(result.current).not.toBe(first);
  });
});
