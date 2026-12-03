import { IconProbe, IconRedo, IconUndo } from '~/shared/ui/Icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { capitalizeFirst } from '~/shared/utils/utility';
import { useShallow } from 'zustand/react/shallow';
import { SliceCommentButton } from '../../chrome/SliceComments';
import { SliceNavigation } from '../../chrome/SliceNavigation';
import { useContainerSize } from '~/shared/hooks/useContainerSize';
import { useHotkeyTip } from '../../hotkeys';
import { windowsShown } from '../../campaign/imagery';
import { awaitingImageryRegistration } from '../../campaign/tileUrls';
import { computeTaskProgress } from '../../campaign/tasks';
import { handleProbeClick, useDrawingInteractions, useEditDrawnId } from '../../drawing';
import { extentOf, geometryTopRight, missingRequiredFields } from '../../campaign/annotation';
import { useCameraZoom } from '~/shared/map/Camera';
import { applyCameraTarget, fitAnnotations, focusCameraTarget, mainCamera } from '../../map/camera';
import {
  ANNOTATION_TILE_MIN_ZOOM,
  annotationsVisibleAt,
  composeLayers,
  type ComposeState,
  type FractionProbeMarker,
} from '../../map/compose';
import { fractionColor } from '../../campaign/fractions';
import { fractionPlacingProbe, useFractionStore } from '../../stores/fraction';
import { MapView, type MapAnchor } from '~/shared/map/MapView';
import { CenterCrosshair } from '../../components/CenterCrosshair';
import { ProbeModeControl } from '../../components/ProbeModeControl';
import type { Probe } from '../../campaign/probes';
import { PillSpinner, StatusPill } from '../../components/StatusPill';
import { ImageryRegistrationNotice } from '../../components/ImageryRegistrationNotice';
import { ImageryLegend } from '../../components/ImageryLegend';
import { Delayed } from '~/shared/ui/Delayed';
import { setForegroundMapLoading, useForegroundLoading } from '~/shared/map/tileLoading';
import type { MapClickEvent } from '~/shared/map/types';
import {
  useCampaign,
  useCampaignStore,
  useCatalog,
  useDrawsShapes,
  useLabels,
  type WorkMode,
} from '../../stores/campaign';
import { useImageryStore } from '../../stores/imagery';
import { historyAvailable, replayLabelling, useHistoryStore } from '../../stores/history';
import { useLayoutStore } from '../../stores/layout';
import { usePrefsStore } from '../../stores/prefs';
import { useMapFocus, useTasksStore } from '../../stores/tasks';
import { useSavedAnnotations, useWorkStore } from '../../stores/work';
import { CollectionPicker } from './controls/CollectionPicker';
import { VisualizationEditor, VisualizationEditorToggle } from './controls/VisualizationEditor';
import { CustomMapControls } from './controls/CustomMapControls';
import { CustomMapLegend } from './controls/CustomMapLegend';
import { LayerSelector } from './controls/LayerSelector';
import { PreloadMenu } from './controls/PreloadMenu';
import { SlicePicker } from './controls/SlicePicker';
import { VectorLayerControls } from './controls/VectorLayerControls';
import { ViewControls } from './controls/ViewControls';
import { TimelineSidebar } from './TimelineSidebar';
import { SelectionControls } from './SelectionControls';
import { usePreloading } from './usePreloading';
import { useSceneNotice } from './SceneNotice';
import { useSceneAutoLoad, useSceneSliceLayers } from '../../stores/scenes';
import { useIsMobile } from '~/shared/utils/useIsMobile';

/** The fraction tool's probes as map markers, in their labels' colours. */
function useFractionMarkers(): FractionProbeMarker[] | undefined {
  const campaign = useCampaign();
  const isTaskMode = useCampaignStore((s) => s.workMode === 'tasks');
  const { mixed, labelIds, probes, activeLabelId } = useFractionStore(
    useShallow((s) => ({
      mixed: s.mixed,
      labelIds: s.labelIds,
      probes: s.probes,
      activeLabelId: s.activeLabelId,
    }))
  );
  return useMemo(() => {
    if (!isTaskMode || !mixed) return undefined;
    const names = new Map(campaign.settings.labels.map((l) => [l.id, l.name]));
    return labelIds.flatMap((labelId, index) =>
      probes[labelId]
        ? [
            {
              labelId,
              at: probes[labelId],
              color: fractionColor(index),
              name: capitalizeFirst(names.get(labelId) ?? ''),
              active: labelId === activeLabelId,
            },
          ]
        : []
    );
  }, [isTaskMode, mixed, labelIds, probes, activeLabelId, campaign.settings.labels]);
}

/** Stable empty array: a fresh [] each render would recompose the layers. */
const EMPTY_PROBES: Probe[] = [];

/** Keeps the leader camera on the shared focus. Working zoom is read at move
 *  time so cycling imagery never yanks a camera the user just positioned. */
function useFocusCamera(mode: WorkMode, workingZoom: number | null): void {
  const focus = useMapFocus();
  const lon = focus?.center[0];
  const lat = focus?.center[1];
  const zoomRef = useRef(workingZoom);
  zoomRef.current = workingZoom;

  useEffect(() => {
    if (lon === undefined || lat === undefined) return;
    applyCameraTarget(
      focusCameraTarget({ mode, center: [lon, lat], workingZoom: zoomRef.current })
    );
  }, [mode, lon, lat]);
}

/** Both modes can drop probes - Explore arms the tool from its palette - so
 *  the way back off the map lives in the header both share. */
function ClearProbes() {
  const { t } = useTranslation('panels');
  const probeCount = useWorkStore((s) => s.probes.length);
  if (probeCount === 0) return null;

  return (
    <button
      type="button"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={() => useWorkStore.getState().clearProbes()}
      title={t('probes.clearN', { count: probeCount })}
      aria-label={t('probes.clearAll')}
      data-testid="clear-probes"
      className="flex h-5 items-center gap-0.5 rounded px-1 text-[10px] font-medium text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
    >
      <span className="tabular-nums">{probeCount}</span>
      <span aria-hidden="true">×</span>
    </button>
  );
}

/** The probe tool and, while it is on, its geometry. Adding a probe is
 *  Shift+click on the map, so there is no separate add control. */
function ProbeToggle({ title }: { title: string }) {
  const active = useWorkStore((s) => s.tool === 'timeseries');
  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => useWorkStore.getState().toggleProbeTool()}
        aria-pressed={active}
        aria-label={title}
        title={title}
        data-testid="probe-toggle"
        className={`flex h-6 w-6 items-center justify-center rounded-md cursor-pointer ${
          active
            ? 'bg-brand-600 text-white hover:bg-brand-700'
            : 'text-neutral-300 hover:bg-neutral-100 hover:text-neutral-500'
        }`}
      >
        <IconProbe className="h-[13px] w-[13px]" />
      </button>
      {active && <ProbeModeControl />}
    </div>
  );
}

/** Filter-scoped "N of M done" - the task set being worked, and the current
 *  filter's assignedTo, which defaults to the viewer. Completion follows the
 *  share of the work the user is actually looking at rather than the whole
 *  campaign's. */
function TaskProgressCounter() {
  const { t } = useTranslation('panels');
  const { allTasks, filter } = useTasksStore(
    useShallow((state) => ({ allTasks: state.allTasks, filter: state.filter }))
  );
  const setId = filter.taskSetId;
  const inScope = useMemo(
    () => (setId === null ? allTasks : allTasks.filter((task) => task.task_set_id === setId)),
    [allTasks, setId]
  );
  const { total, completed } = computeTaskProgress(inScope, filter.assignedTo);

  return (
    <div className="flex items-center gap-2 shrink-0">
      <span className="text-[11px] text-neutral-500">
        <Trans
          t={t}
          i18nKey="mainMap.progress"
          values={{ completed, total }}
          components={{
            completed: <span className="font-semibold text-neutral-900 tabular-nums" />,
            total: <span className="tabular-nums" />,
          }}
        />
      </span>
    </div>
  );
}

export function MainMapHeader() {
  const { t } = useTranslation('panels');
  const detached = useLayoutStore((s) => !!s.currentLayout.main.imagery);
  const isMobile = useIsMobile();
  const isTaskMode = useCampaignStore((s) => s.workMode === 'tasks');
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {detached && !isMobile ? (
        <span className="flex-1 text-[11px] font-medium uppercase tracking-wider text-neutral-500">
          {t('mainMap.title')}
        </span>
      ) : (
        <ImageryControls />
      )}
      <MainMapActions />
      {isTaskMode && <TaskProgressCounter />}
    </div>
  );
}

export function ImageryControls({
  orientation = 'horizontal',
  detached = false,
}: {
  orientation?: 'horizontal' | 'vertical';
  detached?: boolean;
}) {
  const { t } = useTranslation('panels');
  const catalog = useCatalog();
  const mode = useCampaignStore((s) => s.workMode);
  const view = useCampaignStore((s) => s.view);
  const expandedSections = useLayoutStore((s) => s.currentLayout.main.imagery?.expanded_sections);
  const setPanelOptions = useLayoutStore((s) => s.setPanelOptions);
  const setExpanded = (section: 'collections' | 'slices', expanded: boolean) => {
    const sections = (expandedSections ?? []).filter((value) => value !== section);
    if (expanded) sections.push(section);
    setPanelOptions('imagery', { expanded_sections: sections });
  };
  const hotkeyTip = useHotkeyTip();
  const layoutClass = !detached
    ? 'flex-wrap items-center justify-center gap-1'
    : orientation === 'vertical'
      ? 'flex-col items-stretch divide-y divide-neutral-200 [&>*]:py-1.5'
      : 'flex-wrap items-start divide-x divide-neutral-200 [&>*]:flex-1 [&>*]:px-2';

  return (
    <div
      className={`flex min-w-0 flex-1 [&>*]:min-w-0 ${layoutClass}`}
      data-tour="map-controls"
      data-orientation={orientation}
    >
      <LayerSelector
        catalog={catalog}
        sourceIds={view?.source_ids ?? []}
        title={t('mainMap.selectLayer', {
          next: hotkeyTip('i'),
          previous: hotkeyTip('shift+i'),
        })}
        expanded={detached}
      />
      <CollectionPicker
        catalog={catalog}
        sourceIds={view?.source_ids ?? []}
        isTaskMode={mode === 'tasks'}
        expanded={detached && !!expandedSections?.includes('collections')}
        onExpandedChange={detached ? (expanded) => setExpanded('collections', expanded) : undefined}
        title={t('mainMap.selectCollection', {
          shortcut: hotkeyTip('shift+d', t('mainMap.nextCollection')),
        })}
      />
      <SlicePicker
        catalog={catalog}
        expanded={detached && !!expandedSections?.includes('slices')}
        onExpandedChange={detached ? (expanded) => setExpanded('slices', expanded) : undefined}
        title={t('mainMap.selectSlice', {
          shortcut: hotkeyTip('d', t('mainMap.nextSlice')),
        })}
      />
    </div>
  );
}

function HistoryControls() {
  const { t } = useTranslation('annotation');
  useHistoryStore();
  useWorkStore((s) => s.draft);
  useWorkStore((s) => s.edit);
  useTasksStore((s) => s.isSubmitting);
  const button =
    'flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <>
      <button
        type="button"
        aria-label={t('history.undo')}
        title={`${t('history.undo')} (Ctrl/Cmd+Z)`}
        disabled={!historyAvailable(true)}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => void replayLabelling(true)}
        className={button}
      >
        <IconUndo className="h-[13px] w-[13px]" />
      </button>
      <button
        type="button"
        aria-label={t('history.redo')}
        title={`${t('history.redo')} (Ctrl/Cmd+Shift+Z / Ctrl+Y)`}
        disabled={!historyAvailable(false)}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => void replayLabelling(false)}
        className={button}
      >
        <IconRedo className="h-[13px] w-[13px]" />
      </button>
      <div className="mx-0.5 h-3 w-px bg-neutral-200" />
    </>
  );
}

function MainMapActions() {
  const { t } = useTranslation('panels');
  const campaign = useCampaign();
  const catalog = useCatalog();
  const mode = useCampaignStore((s) => s.workMode);
  const view = useCampaignStore((s) => s.view);
  const address = useImageryStore((s) => s.address);
  const isTaskMode = mode === 'tasks';
  const sourceIds = view?.source_ids ?? [];
  const hidden = useLayoutStore((s) => s.currentLayout.hidden);
  const hotkeyTip = useHotkeyTip();

  // View sync only means something with more than one window to keep in step.
  const windowCount = windowsShown(catalog, { source_ids: sourceIds }, hidden).length;

  return (
    <div className="flex flex-wrap items-center justify-center gap-1" data-tour="map-actions">
      {!isTaskMode && <HistoryControls />}
      <SliceCommentButton address={address} hint={hotkeyTip('shift+c')} />
      <VisualizationEditorToggle title={hotkeyTip('k', t('vizEditor.toggle'))} />
      <CustomMapControls catalog={catalog} toggleTitle={hotkeyTip('o')} />
      <VectorLayerControls catalog={catalog} toggleTitle={hotkeyTip('v')} />
      <ViewControls
        isTaskMode={isTaskMode}
        onFocus={() => {
          if (isTaskMode) {
            const focus = useTasksStore.getState().focus;
            if (focus) mainCamera.moveTo({ center: focus.center });
          } else
            void fitAnnotations(catalog.campaignId, useImageryStore.getState().showTaskAnnotations);
        }}
        focusTitle={hotkeyTip(' ')}
        crosshairTitle={hotkeyTip('x')}
        showViewSync={windowCount > 1}
        viewSyncTitle={hotkeyTip('l')}
      />
      {/* Tasks only: there the probe is a detour from the task, so it is
            reached from the map. Explore keeps every probe control in its
            tools panel, beside the tool that drops them. */}
      {isTaskMode && campaign.time_series.length > 0 && <ProbeToggle title={hotkeyTip('t')} />}
      {isTaskMode && <ClearProbes />}
      {isTaskMode && <PreloadMenu />}
    </div>
  );
}

/**
 * A click on the task map, which probes only while the probe tool is armed - a
 * bare click has to stay free to mean nothing, or every attempt to look around
 * moves the marker and refetches.
 */
function taskProbeClick(event: MapClickEvent): void {
  // Placing the fraction probes is the step the annotator is on, so a plain
  // click serves it before the probe tool; Shift still adds a probe.
  if (!event.shiftKey && fractionPlacingProbe()) {
    useFractionStore.getState().placeProbe(event.lonLat);
    return;
  }
  if (useWorkStore.getState().tool === 'timeseries') handleProbeClick(event);
}

function AnnotationToolNotice() {
  const { t } = useTranslation('panels');
  const drawsShapes = useDrawsShapes();
  const isExplore = useCampaignStore((s) => s.workMode === 'explore');
  const tool = useWorkStore((s) => s.tool);
  const probeMode = useWorkStore((s) => s.probeMode);
  const pendingProbe = useWorkStore((s) => s.pendingProbe !== null);
  const hasSelection = useWorkStore((s) => s.edit !== null || s.selection.length > 0);
  const selectedLabelId = useWorkStore((s) => s.selectedLabelId);
  const draftOpen = useWorkStore(
    (s) => s.draft.phase === 'draft' || s.draft.phase === 'committing'
  );
  const labels = useLabels();
  const selectedLabel = labels.find((label) => label.id === selectedLabelId);
  const fractionLabel = useFractionStore((s) =>
    s.mixed && !s.saved && !s.computing ? s.activeLabelId : null
  );

  if (!isExplore && fractionLabel !== null) {
    const label = labels.find((l) => l.id === fractionLabel);
    return (
      <StatusPill>
        <span data-testid="fraction-probe-hint">
          {t('fractions.placeHint', { label: capitalizeFirst(label?.name ?? '') })}
        </span>
      </StatusPill>
    );
  }
  if (tool === 'timeseries') {
    return (
      <StatusPill>
        <span data-testid="probe-hint">
          {pendingProbe ? t('probes.loadingPolygon') : t(`probes.hints.${probeMode}`)}
        </span>
      </StatusPill>
    );
  }
  if (
    drawsShapes &&
    selectedLabel &&
    !draftOpen &&
    (tool === 'annotate' || tool === 'labelVector')
  ) {
    return (
      <StatusPill>
        <span data-testid="label-hint">
          <span className="font-semibold">{capitalizeFirst(selectedLabel.name)}</span>{' '}
          {tool === 'labelVector'
            ? t('labelHint.vector')
            : t(`labelHint.draw.${selectedLabel.geometry_type}`)}
        </span>
      </StatusPill>
    );
  }
  if (isExplore && (tool === 'pan' || (tool === 'edit' && !hasSelection))) {
    return (
      <StatusPill>
        <span data-testid="map-tool-hint">
          {t(tool === 'pan' ? 'mainMap.panHint' : 'mainMap.editHint')}
        </span>
      </StatusPill>
    );
  }
  return null;
}

/** Why a just-drawn shape is not saved yet, and how to finish it. */
function DraftQuestionsHint({ missing }: { missing: string[] }) {
  const { t } = useTranslation('panels');
  return (
    <div
      data-testid="draft-questions-hint"
      className="max-w-56 rounded-md border border-amber-300 bg-amber-50/95 px-2 py-1.5 text-[11px] leading-snug text-amber-900 shadow-sm"
    >
      <p className="font-medium">{t('mainMap.answerToSave', { fields: missing.join(', ') })}</p>
      <p className="mt-0.5 text-amber-700">{t('mainMap.answerHelp')}</p>
    </div>
  );
}

/**
 * The annotate tool draws nothing until a label is chosen, which from the map
 * looks like a broken tool. One pill in the same slot as the zoom notice, so
 * the two can never stack.
 */
function MapNotice({ waitingForRegistration }: { waitingForRegistration: boolean }) {
  const { t } = useTranslation('panels');
  const drawsShapes = useDrawsShapes();
  const needsLabel = useWorkStore((s) => s.tool === 'annotate' && s.selectedLabelId === null);
  const sceneNotice = useSceneNotice();
  const loadingTiles = useForegroundLoading();
  const showAnnotations = useImageryStore((s) => s.showAnnotations);
  const probing = useWorkStore((s) => s.tool === 'timeseries');
  const zoom = useCameraZoom(mainCamera);

  if (waitingForRegistration) return null;
  // The annotation tiles are empty below their zoom floor, by design. Unexplained,
  // that reads as a campaign nobody has worked on. It outranks a label prompt or
  // tiles still loading, which stay true at any zoom and would hide it for good.
  if (drawsShapes && showAnnotations && !probing && !annotationsVisibleAt(zoom)) {
    return (
      sceneNotice ?? (
        <StatusPill>
          <span data-testid="zoom-in-notice">{t('mainMap.zoomIn')}</span>
        </StatusPill>
      )
    );
  }
  if (drawsShapes && needsLabel) {
    return (
      <StatusPill>
        <span data-testid="pick-label-notice">{t('mainMap.pickLabel')}</span>
      </StatusPill>
    );
  }
  // Above the zoom hint: imagery that stopped at the edge of the last search is the
  // more urgent of the two, and only one pill fits the slot. The scene notice comes
  // first again - it says which imagery is missing, where this only says that tiles
  // are on their way, whichever source they are from.
  if (sceneNotice) return sceneNotice;
  if (loadingTiles) {
    // Delayed: a map that fetches a handful of cached tiles is done in under a frame,
    // and a spinner that appears and vanishes reads as a fault rather than as progress.
    return (
      <Delayed delayMs={400}>
        <StatusPill>
          <PillSpinner />
          <span data-testid="imagery-loading-notice">{t('mainMap.loadingImagery')}</span>
        </StatusPill>
      </Delayed>
    );
  }
  return <AnnotationToolNotice />;
}

export function MainMapBody() {
  const detachedTimeline = useLayoutStore((s) => !!s.currentLayout.main.timeline);
  const showSliceNavigation = useLayoutStore((s) => s.currentLayout.main.main.slice_navigation);
  const isMobile = useIsMobile();
  const campaign = useCampaign();
  const catalog = useCatalog();
  const mode = useCampaignStore((s) => s.workMode);
  const drawsShapes = useDrawsShapes();
  const imagery = useImageryStore();
  const customMapOverrides = usePrefsStore((s) => s.customMapOverrides);
  const draft = useWorkStore((s) => s.draft);
  const formValues = useWorkStore((s) => s.formValues);
  const selection = useWorkStore((s) => s.selection);
  const selectionAnchor = useWorkStore((s) => s.selectionAnchor);
  const editGeometry = useWorkStore((s) => s.edit?.pending ?? s.edit?.geometry ?? null);
  // Draw/edit/box-select belong to the map they act on, so this is where the
  // drawing feature's wiring is mounted.
  const { interactions, onMapClick: drawingClick } = useDrawingInteractions();
  const onMapClick = drawsShapes ? drawingClick : taskProbeClick;
  const probes = useWorkStore((s) => (s.probeMarkerHidden ? EMPTY_PROBES : s.probes));
  const activeProbe = useWorkStore((s) => s.activeProbe);
  // Polygon probes are filled, so outside Point mode they would cover the saved
  // annotations Select picks from.
  const probesInteractive = useWorkStore((s) => s.tool === 'timeseries' && s.probeMode === 'point');
  const lastProbe = probes.at(-1);
  const lastPoint = Array.isArray(lastProbe) ? lastProbe : undefined;
  const focus = useMapFocus();
  const originTask = useCampaignStore((s) => s.originTask);
  const fractionProbes = useFractionMarkers();
  const { containerRef, width, height } = useContainerSize();
  const [mapLoading, setMapLoading] = useState(false);
  const foregroundLoading = useForegroundLoading();
  const hidden = useLayoutStore((s) => s.currentLayout.hidden);
  const view = useCampaignStore((s) => s.view);
  const visibleCollectionIds = useMemo(
    () => windowsShown(catalog, view, hidden).map((c) => c.id),
    [catalog, view, hidden]
  );
  useEffect(() => () => setForegroundMapLoading('main', false), []);

  // A shape is a sketch only until it is stored. Stored the moment it was
  // drawn - which is what happens when nothing required is outstanding - it is
  // a saved annotation with its questions still open, and the overlay draws it
  // in its label's own colours rather than leaving it looking unsaved.
  const unsaved =
    (draft.phase === 'draft' || draft.phase === 'committing') && draft.savedId === null;

  // Hidden because something else draws them: the edit interaction draws the
  // feature under its handles, and the sketch layer draws a draft that was
  // stored the moment it was drawn. Nothing else is hidden - hiding a feature
  // nothing then draws is how an annotation disappears.
  const editDrawnId = useEditDrawnId();
  const hiddenIds = useMemo(
    () => (editDrawnId === null ? undefined : new Set([editDrawnId])),
    [editDrawnId]
  );

  const highlightIds = useMemo(
    () => (selection.length > 0 ? new Set(selection) : undefined),
    [selection]
  );

  const annotations = useSavedAnnotations(hiddenIds, highlightIds);

  const draftFeatures = useMemo(
    () => (unsaved ? [{ id: 'draft', geometry: draft.geometry }] : []),
    [unsaved, draft]
  );

  const layers = useMemo(() => {
    const state: ComposeState = {
      ...imagery,
      tileSkeleton: true,
      annotations,
      customMapOverrides,
      focusExtent: focus?.extent ?? null,
      crosshairPoint: focus?.center ?? null,
      crosshairColor: focus?.crosshairColor ?? null,
      draftFeatures,
      draftLabelId: draft.phase === 'idle' ? null : draft.labelId,
      probes,
      activeProbe,
      probesInteractive,
      originTask,
      fractionProbes,
    };
    return composeLayers({ catalog, mode, drawsShapes }, state);
  }, [
    catalog,
    mode,
    drawsShapes,
    imagery,
    annotations,
    customMapOverrides,
    focus,
    draftFeatures,
    draft,
    probes,
    activeProbe,
    probesInteractive,
    originTask,
    fractionProbes,
  ]);

  // A fresh tuple each render would restart preloading forever (its enqueue
  // effect keys on it), so the size crosses as the two scalars it really is.
  const viewportPx = useMemo<[number, number] | null>(
    () => (width > 0 ? [width, height] : null),
    [width, height]
  );

  const address = imagery.address;
  const waitingForRegistration =
    !imagery.showBasemap &&
    awaitingImageryRegistration(campaign.registration_status, catalog, address);
  const workingZoom = address
    ? (catalog.sources.get(address.sourceId)?.default_zoom ?? null)
    : null;

  // Nothing else moves the leader camera off state: task navigation changes the
  // focus, and this is what turns that into a camera move.
  useFocusCamera(mode, workingZoom);

  // Same idea as the tile preloader below, one level up: the scenes each upcoming
  // task will need are searched for while this one is being worked on.
  useSceneAutoLoad();
  useSceneSliceLayers();

  usePreloading({
    enabled: mode === 'tasks',
    activeLoading: foregroundLoading,
    focus: focus?.center ?? null,
    // The tasks the user is about to reach, so their imagery is warm by the
    // time they get there - the whole point of the upcoming tier.
    upcoming: focus?.upcoming,
    viewportPx,
    visibleCollectionIds,
  });

  // A held-back shape is not stored yet, and nothing on the map says why. The
  // reason rides on the shape itself, listing what is outstanding.
  const missing =
    draft.phase === 'draft' ? missingRequiredFields(campaign.settings.form_fields, formValues) : [];

  // Confirm/delete ride on the geometry they act on rather than in a corner of
  // the page, which is what makes them findable on a big map. A draft outranks
  // a selection: it is the thing the user just did.
  const anchor: MapAnchor | null = !drawsShapes
    ? null
    : draft.phase === 'draft' && missing.length > 0
      ? {
          at: geometryTopRight(draft.geometry),
          content: <DraftQuestionsHint missing={missing.map((f) => f.title)} />,
          offset: [10, -5],
        }
      : selection.length > 0 && selectionAnchor
        ? {
            at: selectionAnchor,
            content: <SelectionControls />,
            offset: [10, -5],
            bounds: editGeometry ? extentOf(editGeometry) : undefined,
            // The edit tool draws its shape at any zoom; otherwise it lives in the tiles.
            minZoom: editDrawnId === null ? ANNOTATION_TILE_MIN_ZOOM - 1 : undefined,
          }
        : null;

  return (
    <div className="flex h-full w-full">
      {(!detachedTimeline || isMobile) && <TimelineSidebar />}
      <div
        ref={containerRef}
        data-crosshair-lon={focus?.center?.[0]}
        data-crosshair-lat={focus?.center?.[1]}
        data-probe-lon={lastPoint?.[0]}
        data-probe-lat={lastPoint?.[1]}
        data-probe-count={probes.length}
        data-map-loading={mapLoading}
        // How many annotations this map is drawing itself because the tiles do
        // not carry them yet, and the version of the tiles it is drawing.
        data-annotation-delta={annotations.delta?.ids.size ?? 0}
        data-annotation-tiles-version={annotations.version}
        className="relative h-full min-w-0 flex-1"
      >
        <MapView
          camera={mainCamera}
          layers={layers}
          anchor={anchor}
          interactions={interactions}
          onClick={onMapClick}
          onLoadStateChange={(loading) => {
            setMapLoading(loading);
            setForegroundMapLoading('main', loading);
          }}
        />
        <CustomMapLegend catalog={catalog} />
        <VisualizationEditor />
        {!imagery.showBasemap && <ImageryLegend catalog={catalog} address={address} />}
        <CenterCrosshair />
        {!isMobile && showSliceNavigation && (
          <div className="absolute bottom-1.5 left-1/2 z-20 -translate-x-1/2">
            <SliceNavigation />
          </div>
        )}
        {waitingForRegistration && <ImageryRegistrationNotice />}
        <div className="map-notices pointer-events-none absolute top-2 left-1/2 z-20 w-max max-w-[calc(100%-16px)] -translate-x-1/2">
          <MapNotice waitingForRegistration={waitingForRegistration} />
        </div>
      </div>
    </div>
  );
}
