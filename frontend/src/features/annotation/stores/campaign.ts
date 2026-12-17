import { create } from 'zustand';
import type {
  AnnotationOut,
  CampaignOutFull,
  ImageryViewOut,
  PlanetSceneSliceOut,
} from '~/api/client';
import {
  buildImageryCatalog,
  withSceneLayers,
  withSceneSearch,
  type ImageryCatalog,
} from '../campaign/imagery';
import { withVisualizationEdits } from '../campaign/visualizationEdits';
import {
  canModifyAnnotation,
  extendedLabels,
  type ExtendedLabel,
  type FormField,
} from '../campaign/annotation';
import { sourceStartCollectionId } from '../campaign/imageryNav';
import type { PolicyContext } from '~/features/campaigns/utils/labellingPolicy';
import { viewLayout } from '../canvas/grid';
import { useImageryStore } from './imagery';
import { useLayoutStore } from './layout';
import { usePrefsStore } from './prefs';
import type { LonLat } from '~/shared/map/types';

export type WorkMode = 'tasks' | 'explore';

/** The task the annotator left for Explore. What they draw there is saved as
 *  found near it, until they clear it or go back to Tasks. */
export interface OriginTask {
  id: number;
  annotationNumber: number;
  center: LonLat;
}

/**
 * What the whole page is currently pointed at. Everything else - the panels,
 * the hotkeys, the layer composition - reads the campaign from here rather
 * than being handed it, which is why no context object is threaded through
 * the tree.
 */
interface CampaignState {
  campaign: CampaignOutFull | null;
  catalog: ImageryCatalog | null;
  view: ImageryViewOut | null;
  workMode: WorkMode;
  isReviewMode: boolean;
  isMobile: boolean;
  currentUserId: string | null;
  /** Resolved start collection for task navigation in the selected view. */
  taskStartCollectionId: number | null;
  originTask: OriginTask | null;

  setCampaign: (campaign: CampaignOutFull) => void;
  setWorkMode: (mode: WorkMode) => void;
  setOriginTask: (originTask: OriginTask | null) => void;
  setReviewMode: (isReviewMode: boolean) => void;
  setMobile: (isMobile: boolean) => void;
  /** Recompute the task start, after a star or the view's source order changed. */
  refreshTaskStart: () => void;
  /** What a viewport search found for a scene source: which dates hold imagery
   *  here, and the covers that are already drawable. */
  applySceneSearch: (sourceId: number, vizId: number, found: PlanetSceneSliceOut[]) => void;
  /** Layers minted for dates that were already found, as they are opened. */
  applySceneLayers: (sourceId: number, vizId: number, minted: PlanetSceneSliceOut[]) => void;
  /** Make `view` the selected one. Its imagery nav state and its canvas
   *  windows both come with it, so the whole page belongs to one view. */
  selectView: (view: ImageryViewOut) => void;
}

/**
 * Open the first nonempty source in view order, at its starting collection:
 * its starred one, else its earliest windowed one.
 */
export function startCollectionFor(
  catalog: ImageryCatalog,
  view: ImageryViewOut | null,
  hidden: readonly number[]
): number | null {
  const firstSource = view?.source_ids
    .map((id) => catalog.sources.get(id))
    .find((source) => source && source.collections.length > 0);
  if (!firstSource) return null;
  return sourceStartCollectionId(
    catalog,
    firstSource.id,
    usePrefsStore.getState().pinnedStart,
    hidden
  );
}

/** The campaign's imagery as this viewer draws it, with their own visualization
 *  edits applied. */
export function catalogFor(campaign: CampaignOutFull): ImageryCatalog {
  const edits = usePrefsStore.getState().visualizationEdits;
  return withVisualizationEdits(buildImageryCatalog(campaign), campaign, edits);
}

export const useCampaignStore = create<CampaignState>((set, get) => ({
  campaign: null,
  catalog: null,
  view: null,
  workMode: 'explore',
  isReviewMode: false,
  isMobile: false,
  currentUserId: null,
  taskStartCollectionId: null,
  originTask: null,

  setCampaign: (campaign) => {
    const catalog = catalogFor(campaign);
    const current = get().view;
    const kept = campaign.imagery_views.find((v) => v.id === current?.id) ?? null;
    set({ campaign, catalog, view: kept ?? current });
    if (
      kept &&
      current &&
      (kept.source_ids.length !== current.source_ids.length ||
        kept.source_ids.some((id, index) => id !== current.source_ids[index]))
    ) {
      get().refreshTaskStart();
    }
    // The selected view is gone (an admin deleted it). Moving to the
    // replacement is a real view switch - the imagery address and the canvas
    // windows still belong to the view that went - so it goes through
    // selectView rather than being quietly repointed here.
    if (!kept) {
      const replacement = campaign.imagery_views[0] ?? null;
      if (replacement) get().selectView(replacement);
      else set({ view: null });
    }
  },

  setWorkMode: (workMode) => {
    // Review is a Tasks-only concept; carrying it into Explore would trap the
    // UI in it with no way back short of a reload.
    set((s) => ({
      workMode,
      isReviewMode: workMode === 'explore' ? false : s.isReviewMode,
      originTask: workMode === 'explore' ? s.originTask : null,
    }));
    const imagery = useImageryStore.getState();
    // Crosshair on for Tasks (point placement), off for Explore (free drawing).
    imagery.setCrosshair(workMode === 'tasks');
    // Task-scoped no-data observations mean nothing once the mode changes.
    imagery.setEmptyScope(null);
  },

  applySceneSearch: (sourceId, vizId, found) => {
    const catalog = get().catalog;
    if (catalog) set({ catalog: withSceneSearch(catalog, sourceId, vizId, found) });
  },

  applySceneLayers: (sourceId, vizId, minted) => {
    const catalog = get().catalog;
    if (catalog) set({ catalog: withSceneLayers(catalog, sourceId, vizId, minted) });
  },

  setOriginTask: (originTask) => set({ originTask }),
  setReviewMode: (isReviewMode) => set({ isReviewMode }),
  setMobile: (isMobile) => set({ isMobile }),
  refreshTaskStart: () => {
    const { catalog, view } = get();
    if (!catalog) return;
    set({
      taskStartCollectionId: startCollectionFor(
        catalog,
        view,
        useLayoutStore.getState().currentLayout.hidden
      ),
    });
  },

  selectView: (view) => {
    const { catalog, view: previous } = get();
    if (!catalog) return;
    const start = startCollectionFor(catalog, view, viewLayout(view).hidden);
    useImageryStore.getState().switchView(catalog, previous?.id ?? null, view.id, start);
    useLayoutStore.getState().loadViewLayout(view);
    set({ view, taskStartCollectionId: start });
  },
}));

// An edit redraws the map as it is made: the catalog is what every layer reads.
usePrefsStore.subscribe((prefs, previous) => {
  if (prefs.visualizationEdits === previous.visualizationEdits) return;
  const { campaign, catalog } = useCampaignStore.getState();
  if (!campaign || !catalog) return;
  useCampaignStore.setState({
    catalog: withVisualizationEdits(catalog, campaign, prefs.visualizationEdits),
  });
});

/** Sent with every Explore create, linking the shape to the task it was found
 *  near. */
export const originTaskId = (): number | undefined => useCampaignStore.getState().originTask?.id;

/** Whether the page draws shapes: Explore always, Tasks when the campaign's
 *  tasks are answered by drawing around them instead of picking a label. */
const drawsShapesIn = (s: CampaignState): boolean =>
  s.workMode === 'explore' || s.campaign?.settings.task_output === 'draw';
export const drawsShapes = (): boolean => drawsShapesIn(useCampaignStore.getState());
export const useDrawsShapes = (): boolean => useCampaignStore(drawsShapesIn);

/** The loaded campaign. The page gates on the load, so every panel below it
 *  can treat this as present. */
export function useCampaign(): CampaignOutFull {
  const campaign = useCampaignStore((s) => s.campaign);
  if (!campaign) throw new Error('useCampaign: no campaign loaded');
  return campaign;
}

export function useCatalog(): ImageryCatalog {
  const catalog = useCampaignStore((s) => s.catalog);
  if (!catalog) throw new Error('useCatalog: no campaign loaded');
  return catalog;
}

/** The slice the main window shows: what an annotation records it was drawn on.
 *  None while the basemap is shown instead. */
export function viewedSliceId(): number | null {
  const { catalog } = useCampaignStore.getState();
  const { address, showBasemap } = useImageryStore.getState();
  if (!catalog || !address || showBasemap) return null;
  return catalog.collections.get(address.collectionId)?.slices[address.sliceIndex]?.id ?? null;
}

/** Imperative twin of the hooks above, for hotkeys and event handlers. */
export function campaignState() {
  const { campaign, catalog, view, workMode, isMobile } = useCampaignStore.getState();
  if (!campaign || !catalog) throw new Error('campaignState: no campaign loaded');
  return { campaign, catalog, view, workMode, isMobile };
}

/** The same answer inside React, re-rendered when the campaign or the viewer
 *  changes. */
export function useCanModifyAnnotation(): (
  annotation: Pick<AnnotationOut, 'created_by_user_id'>
) => boolean {
  const campaign = useCampaignStore((s) => s.campaign);
  const userId = useCampaignStore((s) => s.currentUserId);
  return (annotation) =>
    canModifyAnnotation(
      annotation,
      toPolicyContext(campaign, userId),
      campaign?.settings.labelling_policy.modify_others
    );
}

export function useLabels(): ExtendedLabel[] {
  return extendedLabels(useCampaignStore((s) => s.campaign));
}

export function formFields(): FormField[] {
  return (
    useCampaignStore.getState().campaign?.settings.form_fields.filter((f) => !f.archived) ?? []
  );
}

export function toPolicyContext(
  campaign: CampaignOutFull | null,
  userId: string | null
): PolicyContext {
  return {
    userId,
    isAdmin: campaign?.viewer_is_admin ?? false,
    isAuthoritative: campaign?.viewer_is_authoritative_reviewer ?? false,
    isMember: campaign?.viewer_is_member ?? false,
  };
}

export function usePolicy(): PolicyContext {
  const campaign = useCampaignStore((s) => s.campaign);
  const userId = useCampaignStore((s) => s.currentUserId);
  return toPolicyContext(campaign, userId);
}

/** Whether the viewer may change or remove this annotation, by the campaign's
 *  own rule. Outside React, for the click and key handlers. */
export function mayModifyAnnotation(
  annotation: Pick<AnnotationOut, 'created_by_user_id'>
): boolean {
  const { campaign, currentUserId } = useCampaignStore.getState();
  return canModifyAnnotation(
    annotation,
    toPolicyContext(campaign, currentUserId),
    campaign?.settings.labelling_policy.modify_others
  );
}
