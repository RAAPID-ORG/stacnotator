import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import {
  createAnnotation,
  getAnnotation,
  getAnnotationChanges,
  updateAnnotation,
  type AnnotationCreate,
  type AnnotationOut,
  type AnnotationUpdate,
} from '~/api/client';
import type { TaskRow } from '~/shared/utils/taskSummary';
import { useLayoutStore as useGlobalLayoutStore } from '~/shared/stores/layout.store';
import { handleError } from '~/shared/utils/errorHandler';
import i18n from '~/shared/i18n';
import {
  extendedLabels,
  geometryToWkt,
  geometryTopRight,
  newAnnotationBody,
  validateForm,
  wktToGeometry,
  type FormValues,
} from '../campaign/annotation';
import {
  deltaIds,
  deltaWrites,
  emptyDelta,
  pendingCount,
  rotate,
  TILE_REFRESH_AFTER,
  withDeletes,
  withWrites,
  type AnnotationDelta,
  type DeltaWrite,
} from '../campaign/annotationDelta';
import type { SliceAddress } from '../campaign/imageryNav';
import { isZonalGeometry, type Probe, type ProbeMode } from '../campaign/probes';
import {
  listNotes,
  toNotes,
  withNote,
  type SliceComment,
  type SliceNotes,
} from '../campaign/sliceComments';
import type { SavedAnnotations } from '../map/compose';
import type { LonLat } from '~/shared/map/types';
import {
  campaignState,
  drawsShapes,
  formFields,
  useCampaignStore,
  useCanModifyAnnotation,
  viewedSliceId,
} from './campaign';
import { useImageryStore } from './imagery';
import { usePrefsStore } from './prefs';

const t = i18n.getFixedT(null, 'annotation');

export type Tool = 'pan' | 'annotate' | 'edit' | 'labelVector' | 'timeseries';
const DEFAULT_TOOL: Tool = 'annotate';

/** The task a shape is saved against, fixed when drawing starts so a shape
 *  finished after moving on still belongs to the task it was drawn for. */
export type TaskLink = Pick<AnnotationCreate, 'origin_task_id' | 'output_of_task_id'>;

/**
 * A shape being drawn. `sketching` means the tool is armed, `draft` means the
 * shape exists but its answers are outstanding, `committing` means a save is
 * in flight - which is also what makes a second, concurrent commit a no-op.
 *
 * `savedId` is the annotation a draft was already stored as: with nothing
 * required outstanding the shape is written the moment it is drawn, so it
 * cannot be lost, and the answers reach it as an update. `sliceId` is the
 * imagery it was drawn on, recorded with it however long its answers take.
 */
type Shape = {
  labelId: number;
  geometry: GeoJSON.Geometry;
  savedId: number | null;
  savedUpdatedAt?: string;
  sliceId: number | null;
};
export type Draft =
  | { phase: 'idle' }
  | { phase: 'sketching'; labelId: number }
  | ({ phase: 'draft' } & Shape)
  | ({ phase: 'committing' } & Shape);

/** One annotation opened for editing. Its full-resolution geometry only
 *  exists on the server (the map shows tiles), so the record is fetched once
 *  and read from here afterwards. */
export interface EditSession {
  annotation: AnnotationOut;
  /** Its answers as edited, saved along with the rest of its details. */
  formValues: FormValues;
  /** The saved geometry the edit interaction starts from. Held stable during
   *  a drag: feeding a moving geometry back as config would tear the
   *  interaction down mid-drag. */
  geometry: GeoJSON.Geometry;
  /** Where the user has dragged it, awaiting confirmation. */
  pending: GeoJSON.Geometry | null;
  busy: boolean;
}

/** Beyond a handful the chart is unreadable and every probe costs a fetch
 *  per series. */
export const MAX_PROBES = 6;

/** `drafted` = the shape is waiting on answers; `nothing` = there was no draft. */
export type SaveOutcome = 'saved' | 'save-failed' | 'drafted' | 'discarded' | 'nothing';

interface WorkState {
  tool: Tool;
  selectedLabelId: number | null;
  comment: string;
  confidence: number | null;
  flagged: boolean;
  flagComment: string;
  formValues: FormValues;
  activeFieldIndex: number | null;
  /** Per-slice notes drafted onto the next save. An annotation opened for
   *  editing keeps its own instead - see `useSliceNotes`. */
  sliceNotes: SliceNotes;
  /** The slice whose note dialog is open, or null. */
  commenting: SliceAddress | null;

  draft: Draft;
  /** The task the shape being drawn is saved against. */
  draftLink: TaskLink;
  /** Local saves not yet covered by the task summary, with IDs when available. */
  drawnShapes: ReadonlyMap<number, number[]>;
  selection: number[];
  pendingSelection: object | null;
  selectionRevisions: Record<string, string>;
  taskAnswer: { taskId: number; updatedAt: string | null } | null;
  /** Where the selection's on-map controls sit: the top-right of the geometry
   *  being edited, or of the box that selected many. */
  selectionAnchor: LonLat | null;
  edit: EditSession | null;

  tileKey: string;
  /** Bumped on every annotation write and delete this page learns about, its
   *  own and the poll's. What the map draws from the delta directly, aggregate
   *  views have to re-ask the server for; this is the signal that they should. */
  annotationRevision: number;
  /** Writes the tiles do not show yet: this session's, and other annotators'
   *  as the poll picks them up. */
  delta: AnnotationDelta;
  /** Database clock the next poll asks for changes since, from the last one. */
  syncCursor: string | null;
  /** Everywhere the timeseries tool has probed, drawn as numbered markers and
   *  charted side by side. Ordered oldest first, capped at MAX_PROBES so the
   *  chart stays readable and one click cannot fan out into a dozen fetches. */
  probes: Probe[];
  probeMode: ProbeMode;
  pendingProbe: object | null;
  probeSketchVersion: number;
  /** The probe a map click moves. Comparing places means dropping a few and
   *  then adjusting one of them, so moving is the default and adding is the
   *  deliberate act (Shift+click). */
  activeProbe: number | null;
  /** The chart legend hid every probe series, so the on-map markers are
   *  meaningless and come off too. */
  probeMarkerHidden: boolean;

  setSelectedLabelId: (id: number | null) => void;
  setComment: (comment: string) => void;
  setConfidence: (confidence: number | null) => void;
  setFlagged: (flagged: boolean) => void;
  setFlagComment: (comment: string) => void;
  setFormValues: (values: FormValues) => void;
  setActiveFieldIndex: (index: number | null) => void;
  setSliceNotes: (notes: SliceNotes) => void;
  openSliceComment: (address: SliceAddress) => void;
  closeSliceComment: () => void;
  /** The form field a click or drag on a time series plot answers, or null
   *  while the plot only navigates. Kept across tasks: answering the same
   *  question on one task after another is the usual run of work. */
  markLane: number | null;
  setMarkLane: (fieldId: number | null) => void;
  setEditFormValues: (values: FormValues) => void;
  /** Store one slice's note. Saves straight away while an annotation is open
   *  for editing - it has nothing else pending to ride along with - and drafts
   *  it onto the next save otherwise. */
  saveSliceComment: (comment: SliceComment) => Promise<void>;
  beginSelection: () => object;
  setSelection: (revisions: Record<string, string>, anchor: LonLat | null) => void;
  /** Move the active probe here, or drop a new one when `add` is set or there
   *  is no active probe yet. */
  probeAt: (probe: Probe, add?: boolean) => void;
  setProbeMode: (mode: ProbeMode) => void;
  probeAnnotation: (annotationId: number, add?: boolean) => Promise<void>;
  /** Make this probe the one a map click moves. */
  selectProbe: (index: number) => void;
  /** Takes that comparison back off the chart. */
  removeProbe: (index: number) => void;
  clearProbes: () => void;
  setProbeMarkerHidden: (hidden: boolean) => void;
  setPendingGeometry: (geometry: GeoJSON.Geometry | null) => void;
  saveEdit: (
    annotation: AnnotationOut,
    body: AnnotationUpdate,
    optimistic?: Partial<AnnotationOut>
  ) => Promise<AnnotationOut>;
  setEditBusy: (busy: boolean) => void;
  /** Refresh the annotation tiles, retiring the delta they now carry. The
   *  answer to a write whose id we never learned, and to the delta growing
   *  past what an overlay should draw. */
  refreshTiles: () => void;
  /** Draw these over the tiles until the tiles carry them. */
  recordWrites: (writes: DeltaWrite[], restoreDeleted?: boolean) => void;
  /** Stop drawing these: gone from the database, still in the tiles. */
  recordDeletes: (ids: number[]) => void;
  /** Pick up what other annotators have done since the last poll. */
  syncRemoteAnnotations: () => Promise<void>;
  resetForm: () => void;
  /** Back to first-load state. Drops the open draft, the selection and the
   *  edit too: they name records in one campaign, so carrying them into
   *  another would commit a shape drawn on the last campaign's map. */
  resetAll: () => void;

  /** Pick the label the next gesture applies. Picking one is how drawing
   *  starts, so it arms the annotate tool - except in label-vector mode,
   *  where the label applies to the features being clicked. */
  selectLabel: (labelId: number) => void;
  selectTool: (tool: Tool) => Promise<void>;
  /** Tasks mode has no tool palette to switch away with, so the probe button
   *  and its key toggle rather than latch. */
  toggleProbeTool: () => void;

  beginDraft: (labelId: number, link?: TaskLink) => void;
  noteDrawn: (link: TaskLink, ids: number[]) => void;
  reconcileDrawn: (tasks: TaskRow[], atStart: ReadonlyMap<number, number[]>) => void;
  /** A shape finished drawing. Only an unanswered required question holds it
   *  back as a draft; otherwise it is stored right away, with its optional
   *  questions still open for answers. */
  drawEnd: (geometry: GeoJSON.Geometry) => Promise<SaveOutcome>;
  editDraftGeometry: (geometry: GeoJSON.Geometry) => void;
  /** Save the open draft. Refuses outside the `draft` phase and while a
   *  required field is unanswered, so saving cannot store less than closing. */
  commitDraft: () => Promise<boolean>;
  /** Resolve the draft the way leaving the tool or Escape does: save when
   *  complete, discard when not. */
  closeDraft: () => Promise<SaveOutcome>;

  openEdit: (annotationId: number) => Promise<void>;
  clearEdit: () => void;
  /** Flag or unflag the open annotation, saving immediately so the checkbox
   *  and the F key share one request shape. */
  saveEditFlag: (flagged: boolean, comment: string | null) => Promise<void>;
}

const emptyForm = {
  selectedLabelId: null as number | null,
  comment: '',
  confidence: null as number | null,
  flagged: false,
  flagComment: '',
  formValues: {} as FormValues,
  activeFieldIndex: null as number | null,
  sliceNotes: {} as SliceNotes,
};

const alert = (message: string, kind: 'error' | 'success') =>
  useGlobalLayoutStore.getState().showAlert(message, kind);

/**
 * How often other annotators' work is picked up, annotations and tasks alike.
 *
 * Sized against the deployment: one backend replica (4 workers, pool 10+10)
 * over a 2-vCore Postgres. A hundred annotators at this interval is 20 polls a
 * second, and a poll that finds nothing costs the database around 0.04 ms - an
 * index seek straight to the window on `(campaign_id, updated_at)` and another
 * on `(campaign_id, deleted_at)`. The request handling around it (auth, the
 * campaign access check) costs more than the query does, and 20 requests a
 * second of that sits far below what the replica serves alongside tiles.
 *
 * Shorter would still be affordable but buys little: at five seconds two people
 * working the same area already see each other before they collide.
 */
const REMOTE_POLL_MS = 5_000;

// Shared by all maps until the campaign is reopened or the overlay needs fresh tiles.
const newTileKey = () => crypto.getRandomValues(new Uint32Array(4)).join('-');

/** Forget deleted shapes. A task whose last known shape went is no longer
 *  drawn; a batch without IDs is reconciled by the next task summary. */
function withoutShapes(
  drawn: ReadonlyMap<number, number[]>,
  deleted: number[]
): ReadonlyMap<number, number[]> {
  const gone = new Set(deleted);
  if (![...drawn.values()].some((ids) => ids.some((id) => gone.has(id)))) return drawn;
  const next = new Map<number, number[]>();
  for (const [taskId, ids] of drawn) {
    const kept = ids.filter((id) => !gone.has(id));
    if (kept.length > 0 || ids.length === 0) next.set(taskId, kept);
  }
  return next;
}

/** Whether this user has shapes saved as draw task `task`'s answer. */
export function drewFor(
  task: TaskRow,
  userId: string | null,
  drawnShapes: ReadonlyMap<number, number[]>
): boolean {
  return drawnShapes.has(task.id) || (task.drawn_by_user_ids ?? []).some((id) => id === userId);
}

export const useWorkStore = create<WorkState>((set, get) => {
  // A blur and a click can save different fields together. Chain only writes
  // from this selection; reopening the same ID starts a separate edit.
  let pendingEdit: { selection: number[]; saved: Promise<AnnotationOut> } | undefined;
  /** Record a change the tiles do not have yet, refreshing them instead once
   *  the delta has grown past what an overlay should be drawing. */
  const applyDelta = (change: (delta: AnnotationDelta) => AnnotationDelta) =>
    set((s) => {
      const delta = change(s.delta);
      const annotationRevision = s.annotationRevision + 1;
      return pendingCount(delta) >= TILE_REFRESH_AFTER
        ? { delta: rotate(delta), tileKey: newTileKey(), annotationRevision }
        : { delta, annotationRevision };
    });

  const recordLocal = (id: number, labelId: number | null, geometry: GeoJSON.Geometry) =>
    applyDelta((d) => withWrites(d, [{ id, labelId, geometry, origin: 'local' }]));

  /** Never throws: the caller decides what a failed save means. */
  const createShape = async ({
    labelId,
    geometry,
    sliceId,
  }: Shape): Promise<AnnotationOut | null> => {
    const { comment, confidence, flagged, flagComment, formValues, sliceNotes, draftLink } = get();
    try {
      const result = await createAnnotation({
        path: { campaign_id: campaignState().campaign.id },
        body: newAnnotationBody(
          geometry,
          labelId,
          {
            formValues,
            comment,
            confidence,
            flagged,
            flagComment,
            sliceComments: listNotes(sliceNotes),
            imagerySliceId: sliceId,
          },
          draftLink
        ),
      });
      const id = result.data?.id ?? null;
      if (id !== null) {
        recordLocal(id, labelId, geometry);
        get().noteDrawn(draftLink, [id]);
      }
      return result.data ?? null;
    } catch {
      return null;
    }
  };

  /** Everything a shape stored on draw gained since. Never throws either. */
  const updateShape = async (
    annotationId: number,
    { labelId, geometry, sliceId, savedUpdatedAt }: Shape
  ): Promise<boolean> => {
    if (!savedUpdatedAt) return false;
    const { comment, formValues, sliceNotes } = get();
    try {
      await updateAnnotation({
        path: { campaign_id: campaignState().campaign.id, annotation_id: annotationId },
        query: { expected_updated_at: savedUpdatedAt },
        body: {
          label_id: labelId,
          comment: comment || null,
          geometry_wkt: geometryToWkt(geometry),
          imagery_slice_id: sliceId,
          form_values: formValues,
          slice_comments: listNotes(sliceNotes),
        },
      });
      recordLocal(annotationId, labelId, geometry);
      return true;
    } catch {
      return false;
    }
  };

  /** The one commit path, for a shape being stored and for one already stored.
   *  A failure leaves it as a retryable `draft` rather than dropping it. */
  const commit = async (shape: Shape): Promise<boolean> => {
    const committing: Draft = { ...shape, phase: 'committing' };
    set({ draft: committing });
    const ok =
      shape.savedId === null
        ? (await createShape(shape)) !== null
        : await updateShape(shape.savedId, shape);
    set((s) => {
      // A save takes a round trip and the user can draw the next shape inside
      // it. Whatever they started since is theirs; resolving onto it would
      // wipe the new draft.
      if (s.draft !== committing) return {};
      return {
        draft: ok ? { phase: 'idle' } : { ...shape, phase: 'draft' },
        // Only what this shape said clears - its answers and its slice notes.
        // Label, comment, confidence and flags are the annotator's current
        // settings, not this shape's: clearing them would disarm the tool
        // after every shape.
        ...(ok ? { formValues: {}, activeFieldIndex: null, sliceNotes: {} } : {}),
      };
    });
    return ok;
  };

  /** Store the shape now and keep its questions open. */
  const storeOnDraw = async (shape: Shape): Promise<SaveOutcome> => {
    const committing: Draft = { ...shape, phase: 'committing' };
    set({ draft: committing });
    const saved = await createShape(shape);
    set((s) =>
      s.draft === committing
        ? {
            draft: {
              ...shape,
              savedId: saved?.id ?? null,
              savedUpdatedAt: saved?.updated_at,
              phase: 'draft',
            },
          }
        : {}
    );
    if (!saved) return 'save-failed';
    return 'saved';
  };

  return {
    ...emptyForm,
    tool: DEFAULT_TOOL,
    commenting: null,
    draft: { phase: 'idle' },
    draftLink: {},
    drawnShapes: new Map(),
    selection: [],
    pendingSelection: null,
    selectionRevisions: {},
    taskAnswer: null,
    selectionAnchor: null,
    edit: null,
    tileKey: newTileKey(),
    annotationRevision: 0,
    delta: emptyDelta(),
    syncCursor: null,
    probes: [],
    probeMode: 'point',
    pendingProbe: null,
    probeSketchVersion: 0,
    activeProbe: null,
    probeMarkerHidden: false,

    setSelectedLabelId: (selectedLabelId) => set({ selectedLabelId }),
    setComment: (comment) => set({ comment }),
    setConfidence: (confidence) => set({ confidence }),
    setFlagged: (flagged) => set((s) => ({ flagged, flagComment: flagged ? s.flagComment : '' })),
    setFlagComment: (flagComment) => set({ flagComment }),
    setFormValues: (formValues) => set({ formValues }),
    setActiveFieldIndex: (activeFieldIndex) => set({ activeFieldIndex }),
    setSliceNotes: (sliceNotes) => set({ sliceNotes }),
    openSliceComment: (commenting) => set({ commenting }),
    closeSliceComment: () => set({ commenting: null }),
    markLane: null,
    setMarkLane: (markLane) => set({ markLane }),
    setEditFormValues: (formValues) =>
      set((s) => (s.edit ? { edit: { ...s.edit, formValues } } : {})),
    beginSelection: () => {
      const pendingSelection = {};
      set((s) => ({
        pendingSelection,
        edit: null,
        selection: s.selection.length ? [] : s.selection,
        selectionRevisions: {},
        selectionAnchor: null,
      }));
      return pendingSelection;
    },
    setSelection: (selectionRevisions, selectionAnchor) =>
      set({
        pendingSelection: null,
        edit: null,
        selection: Object.keys(selectionRevisions).map(Number),
        selectionRevisions,
        selectionAnchor,
      }),
    // At the cap the oldest probe gives way, so the tool keeps working rather
    // than silently doing nothing.
    probeAt: (point, add = false) =>
      set((s) => {
        const adding = add || s.activeProbe === null;
        if (!adding) {
          const probes = s.probes.map((p, i) => (i === s.activeProbe ? point : p));
          return { probes, pendingProbe: null };
        }
        const probes = [...s.probes, point].slice(-MAX_PROBES);
        return { probes, activeProbe: probes.length - 1, pendingProbe: null };
      }),

    setProbeMode: (probeMode) => set({ probeMode, pendingProbe: null }),

    probeAnnotation: async (annotationId, add = false) => {
      const campaign = campaignState().campaign;
      const pendingProbe = {};
      set({ pendingProbe });
      try {
        const { data, error } = await getAnnotation({
          path: { campaign_id: campaign.id, annotation_id: annotationId },
        });
        if (get().pendingProbe !== pendingProbe || campaignState().campaign !== campaign) return;
        if (!data) throw error;
        const geometry = wktToGeometry(data.geometry_wkt);
        if (!isZonalGeometry(geometry)) {
          alert(i18n.t('panels:probes.selectPolygonOnly'), 'error');
          return;
        }
        get().probeAt(geometry, add);
      } catch (error) {
        if (get().pendingProbe === pendingProbe && campaignState().campaign === campaign) {
          handleError(error, i18n.t('panels:probes.loadPolygonFailed'));
        }
      } finally {
        if (get().pendingProbe === pendingProbe) set({ pendingProbe: null });
      }
    },

    selectProbe: (index) =>
      set((s) => (s.probes[index] ? { activeProbe: index, pendingProbe: null } : {})),

    // The active probe follows the list: removing one before it would leave
    // the marker ring on someone else's point.
    removeProbe: (index) =>
      set((s) => {
        const probes = s.probes.filter((_, i) => i !== index);
        if (probes.length === 0) return { probes, activeProbe: null, pendingProbe: null };
        const active = s.activeProbe ?? probes.length - 1;
        return {
          probes,
          pendingProbe: null,
          activeProbe: Math.min(active > index ? active - 1 : active, probes.length - 1),
        };
      }),

    clearProbes: () =>
      set({
        probes: [],
        activeProbe: null,
        pendingProbe: null,
        probeSketchVersion: get().probeSketchVersion + 1,
      }),
    setProbeMarkerHidden: (probeMarkerHidden) => set({ probeMarkerHidden }),
    setPendingGeometry: (pending) =>
      set((s) =>
        s.edit
          ? {
              edit: { ...s.edit, pending },
              selectionAnchor: pending ? geometryTopRight(pending) : s.selectionAnchor,
            }
          : {}
      ),
    saveEdit: async (annotation, body, optimistic) => {
      const { selection, edit } = get();
      if (!edit || edit.annotation.id !== annotation.id) throw new Error(t('work.openFailed'));
      const campaignId = campaignState().campaign.id;
      const previous =
        pendingEdit?.selection === selection ? pendingEdit.saved : Promise.resolve(annotation);
      const request = previous.then(async (base) => {
        const result = await updateAnnotation({
          path: { campaign_id: campaignId, annotation_id: annotation.id },
          query: { expected_updated_at: base.updated_at },
          body,
          throwOnError: false,
        });
        if (result.response?.status === 404) {
          if (get().selection === selection) get().recordDeletes([annotation.id]);
          throw new Error(t('drawing.deletedWhileEditing'));
        }
        if (!result.data) throw result.error;
        return result.data;
      });
      // Each caller reports its own error. Roll back to the last confirmed version.
      const saved = request.catch(() => previous);
      pendingEdit = { selection, saved };
      if (optimistic) set({ edit: { ...edit, annotation: { ...annotation, ...optimistic } } });
      try {
        return await request;
      } finally {
        const latest = await saved;
        if (pendingEdit?.saved === saved) {
          pendingEdit = undefined;
          const current = get();
          if (current.selection === selection && current.edit)
            set({ edit: { ...current.edit, annotation: latest } });
        }
      }
    },
    setEditBusy: (busy) => set((s) => (s.edit ? { edit: { ...s.edit, busy } } : {})),
    refreshTiles: () => set((s) => ({ tileKey: newTileKey(), delta: rotate(s.delta) })),
    recordWrites: (writes, restoreDeleted) =>
      applyDelta((d) => withWrites(d, writes, restoreDeleted)),
    // A deleted annotation leaves nothing to edit: its handles and confirm go too.
    recordDeletes: (ids) => {
      const editing = get().edit?.annotation.id;
      if (editing !== undefined && ids.includes(editing)) get().clearEdit();
      applyDelta((d) => withDeletes(d, ids));
      set((s) => {
        const drawnShapes = withoutShapes(s.drawnShapes, ids);
        return drawnShapes === s.drawnShapes ? {} : { drawnShapes };
      });
    },

    syncRemoteAnnotations: async () => {
      try {
        const { campaign } = campaignState();
        const revision = get().annotationRevision;
        const result = await getAnnotationChanges({
          path: { campaign_id: campaign.id },
          query: {
            since: get().syncCursor,
            include_tasks: useImageryStore.getState().showTaskAnnotations,
          },
        });
        // A write during the request makes its answer stale. Keep the cursor
        // so the next poll can pick up restores without undoing a newer edit.
        if (
          useCampaignStore.getState().campaign !== campaign ||
          get().annotationRevision !== revision
        ) {
          return;
        }
        const data = result.data;
        if (!data) return;
        set({ syncCursor: data.server_time });
        if (data.truncated) {
          // A stale overlay would hide the fresh tiles even after a key change.
          set({
            tileKey: newTileKey(),
            delta: emptyDelta(),
            annotationRevision: revision + 1,
          });
          get().recordDeletes(data.deleted ?? []);
          return;
        }
        const mine = useCampaignStore.getState().currentUserId;
        get().recordWrites(
          data.changes.map((change) => ({
            id: change.id,
            labelId: change.label_id ?? null,
            geometry: wktToGeometry(change.geometry_wkt),
            origin: change.created_by_user_id === mine ? 'local' : 'remote',
          })),
          true
        );
        // After the writes: an annotation created and then deleted inside one
        // poll window arrives as both, and the delete is the later word.
        get().recordDeletes(data.deleted ?? []);
      } catch {
        // A missed poll - or a campaign that unloaded under it - is picked up
        // by the next one.
      }
    },
    resetForm: () => set({ ...emptyForm }),

    resetAll: () =>
      set({
        ...emptyForm,
        tool: DEFAULT_TOOL,
        commenting: null,
        draft: { phase: 'idle' },
        draftLink: {},
        drawnShapes: new Map(),
        selection: [],
        pendingSelection: null,
        selectionRevisions: {},
        taskAnswer: null,
        selectionAnchor: null,
        edit: null,
        tileKey: newTileKey(),
        delta: emptyDelta(),
        syncCursor: null,
        probes: [],
        probeMode: 'point',
        pendingProbe: null,
        probeSketchVersion: get().probeSketchVersion + 1,
        activeProbe: null,
        probeMarkerHidden: false,
      }),

    selectLabel: (labelId) => {
      set({ selectedLabelId: labelId });
      const { tool } = get();
      if (tool !== 'annotate' && tool !== 'labelVector') void get().selectTool('annotate');
    },

    selectTool: async (tool) => {
      const draftWasOpen = get().draft.phase === 'draft';
      // The tool changes first: the pointer must not lag a click behind the
      // button. Resolving the draft afterwards is what Escape does too.
      set({ tool, pendingProbe: null });

      // Dropping the label on pan is "stop drawing". In classify tasks the
      // selected label is the answer waiting to be submitted, not a draw arm.
      if (tool === 'pan' && drawsShapes()) set({ selectedLabelId: null });
      // An unsaved drag would otherwise stay hidden in the tiles with nothing
      // on screen to confirm or cancel it.
      if (tool !== 'edit') get().clearEdit();

      if (tool !== 'annotate' && draftWasOpen) {
        // Parking the draft is only half the recovery: without a word the user
        // sees the tool change and assumes the annotation went with it.
        if ((await get().closeDraft()) === 'save-failed') {
          alert(t('work.draftSaveFailed'), 'error');
        }
      }
    },

    toggleProbeTool: () =>
      void get().selectTool(get().tool === 'timeseries' ? DEFAULT_TOOL : 'timeseries'),

    // Slice notes survive the reset: noticing something about an image and
    // then drawing what it is about is one gesture, and the note belongs to
    // the shape that follows it.
    noteDrawn: ({ output_of_task_id: taskId }, ids) => {
      if (taskId == null) return;
      set((s) => ({
        drawnShapes: new Map(s.drawnShapes).set(taskId, [
          ...(s.drawnShapes.get(taskId) ?? []),
          ...ids,
        ]),
      }));
    },

    reconcileDrawn: (tasks, atStart) => {
      if (!atStart.size) return;
      // The summary covers prior saves, not shapes saved while the poll was in flight.
      const drawnShapes = new Map(get().drawnShapes);
      for (const { id } of tasks) {
        if (drawnShapes.get(id) === atStart.get(id)) drawnShapes.delete(id);
      }
      set({ drawnShapes });
    },

    beginDraft: (labelId, link = {}) =>
      set((s) => ({
        ...emptyForm,
        sliceNotes: s.sliceNotes,
        draft: { phase: 'sketching', labelId },
        draftLink: link,
        selectedLabelId: labelId,
      })),

    drawEnd: async (geometry) => {
      const { draft } = get();
      if (draft.phase !== 'sketching') return 'nothing';
      const shape: Shape = {
        labelId: draft.labelId,
        geometry,
        savedId: null,
        sliceId: viewedSliceId(),
      };
      const fields = formFields();
      if (fields.length === 0) {
        return (await commit(shape)) ? 'saved' : 'save-failed';
      }
      // A required question is the only reason to hold a shape back: it cannot
      // be stored without one. Everything else is stored as drawn, so a shape
      // whose optional questions are never answered is not lost.
      if (fields.some((f) => f.required)) {
        set({
          draft: { ...shape, phase: 'draft' },
          activeFieldIndex: fields[0]?.required ? 0 : null,
        });
        return 'drafted';
      }
      return storeOnDraw(shape);
    },

    // A reshape is drawn on whatever is showing now.
    editDraftGeometry: (geometry) =>
      set((s) =>
        s.draft.phase === 'draft'
          ? { draft: { ...s.draft, geometry, sliceId: viewedSliceId() } }
          : {}
      ),

    commitDraft: async () => {
      const { draft, formValues } = get();
      if (draft.phase !== 'draft') return false;
      if (!validateForm(formFields(), formValues).ok) return false;
      return commit(draft);
    },

    closeDraft: async () => {
      const { draft, formValues, sliceNotes } = get();
      if (draft.phase !== 'draft') return 'nothing';
      const validation = validateForm(formFields(), formValues);
      if (draft.savedId === null && validation.missing.length) {
        set({ draft: { phase: 'idle' }, formValues: {}, activeFieldIndex: null });
        return 'discarded';
      }
      if (validation.invalidNumber !== undefined) return 'save-failed';
      if (draft.savedId !== null) {
        // Already stored; only what was answered since is still outstanding.
        if (!Object.keys(formValues).length && !listNotes(sliceNotes).length) {
          set({ draft: { phase: 'idle' }, activeFieldIndex: null });
          return 'saved';
        }
      }
      return (await commit(draft)) ? 'saved' : 'save-failed';
    },

    openEdit: async (annotationId) => {
      const request = get().beginSelection();
      try {
        const result = await getAnnotation({
          path: { campaign_id: campaignState().campaign.id, annotation_id: annotationId },
          throwOnError: false,
        });
        if (get().pendingSelection !== request) return;
        // Someone deleted it between our last poll and this click. The click
        // is how we found out, so it is also where we stop drawing it.
        if (result.response?.status === 404) {
          get().clearEdit();
          get().recordDeletes([annotationId]);
          return;
        }
        const annotation = result.data;
        if (!annotation) throw result.error;
        const geometry = wktToGeometry(annotation.geometry_wkt);
        set({
          pendingSelection: null,
          edit: {
            annotation,
            formValues: annotation.form_values ?? {},
            geometry,
            pending: null,
            busy: false,
          },
          selection: [annotationId],
          selectionAnchor: geometryTopRight(geometry),
        });
      } catch (error) {
        if (get().pendingSelection !== request) return;
        get().clearEdit();
        handleError(error, t('work.openFailed'));
      }
    },

    // A click on empty map clears whether or not anything was open, so this
    // stays a no-op when there is nothing to clear rather than handing every
    // subscriber a fresh empty selection.
    clearEdit: () =>
      set((s) =>
        s.pendingSelection || s.edit || s.selection.length > 0
          ? {
              pendingSelection: null,
              edit: null,
              selection: [],
              selectionRevisions: {},
              selectionAnchor: null,
            }
          : s
      ),

    saveSliceComment: async (comment) => {
      const { edit } = get();
      if (!edit) {
        set((s) => ({ sliceNotes: withNote(s.sliceNotes, comment) }));
        return;
      }

      const { annotation } = edit;
      const next = listNotes(withNote(toNotes(annotation.slice_comments), comment));
      const patch = { slice_comments: next };
      try {
        await get().saveEdit(annotation, patch, patch);
      } catch (error) {
        handleError(error, t('work.sliceCommentFailed'));
      }
    },

    saveEditFlag: async (flagged, comment) => {
      const { edit } = get();
      if (!edit) return;
      const { annotation } = edit;

      const patch = {
        flagged_for_review: flagged,
        flag_comment: flagged ? comment : null,
      };
      try {
        await get().saveEdit(annotation, patch, patch);
      } catch (error) {
        handleError(error, t('work.flagFailed'));
      }
    },
  };
});

/** The slice notes on screen. An annotation opened for editing shows and
 *  saves its own; everything else is drafting them onto the next save. */
export function useSliceNotes(): SliceNotes {
  const edit = useWorkStore((s) => s.edit);
  const drafted = useWorkStore((s) => s.sliceNotes);
  return useMemo(() => (edit ? toNotes(edit.annotation.slice_comments) : drafted), [edit, drafted]);
}

export interface FormAnswers {
  values: FormValues;
  /** Null while the answers can only be read. */
  setValues: ((values: FormValues) => void) | null;
}

/**
 * The form answers on screen, for anything besides the form itself that shows
 * or sets them. An annotation opened for editing has its own; everything else
 * is the form being filled in for the next save - which in Explore only
 * exists once there is a shape to answer for.
 */
export function useFormAnswers(): FormAnswers {
  const edit = useWorkStore((s) => s.edit);
  const drafted = useWorkStore((s) => s.formValues);
  const answering = useWorkStore((s) => s.draft.phase === 'draft' || s.tool === 'labelVector');
  const exploring = useCampaignStore((s) => s.workMode === 'explore');
  const mayModify = useCanModifyAnnotation();
  const editable = edit !== null && mayModify(edit.annotation);
  return useMemo(() => {
    const { setEditFormValues, setFormValues } = useWorkStore.getState();
    if (edit) return { values: edit.formValues, setValues: editable ? setEditFormValues : null };
    if (exploring && !answering) return { values: {}, setValues: null };
    return { values: drafted, setValues: setFormValues };
  }, [edit, editable, drafted, answering, exploring]);
}

/**
 * Everything the annotation layers draw: the tile cache key, styles, and the
 * overlay of what those tiles do not carry yet. Both the main map and the
 * imagery windows draw the same annotations, so they assemble them here rather
 * than each building their own.
 *
 * Memoized as one object: a feature layer compares its features by identity,
 * and the tile style function is cached on the labels array, so fresh values
 * per render would rebuild the overlay and re-style every tile.
 */
export function useSavedAnnotations(
  hiddenIds?: ReadonlySet<number>,
  highlightIds?: ReadonlySet<number>
): SavedAnnotations {
  const campaign = useCampaignStore((s) => s.campaign);
  const labelStyles = usePrefsStore((s) => s.labelStyles);
  const tileKey = useWorkStore((s) => s.tileKey);
  const delta = useWorkStore((s) => s.delta);

  return useMemo(
    () => ({
      tileKey,
      labels: extendedLabels(campaign),
      labelStyles,
      hiddenIds,
      highlightIds,
      delta: {
        features: deltaWrites(delta).map((write) => ({
          id: write.id,
          geometry: write.geometry,
          properties: { label_id: write.labelId },
        })),
        markers: deltaWrites(delta)
          .filter((write) => write.origin === 'remote')
          .map((write) => ({
            id: write.id,
            geometry: { type: 'Point', coordinates: geometryTopRight(write.geometry) },
            properties: { label_id: write.labelId },
          })),
        ids: deltaIds(delta),
      },
    }),
    [campaign, labelStyles, tileKey, delta, hiddenIds, highlightIds]
  );
}

/** Keep up with other annotators' work while this campaign is open, through
 *  `sync`, which polls from its own cursor. The id is what restarts the poll
 *  when the page moves to another campaign. */
export function useRemoteSync(campaignId: number | null, sync: () => Promise<void>): void {
  useEffect(() => {
    if (campaignId === null) return;
    // Straight away, so the cursor starts where the campaign load left off
    // rather than one interval later.
    let running = false;
    const poll = async () => {
      if (running) return;
      running = true;
      try {
        await sync();
      } finally {
        running = false;
      }
    };
    void poll();
    const timer = setInterval(() => {
      // A tab nobody is looking at catches up when it comes back: the cursor
      // stays where it was, and the poll that resumes covers the whole gap.
      if (document.hidden) return;
      void poll();
    }, REMOTE_POLL_MS);
    return () => clearInterval(timer);
  }, [campaignId, sync]);
}
