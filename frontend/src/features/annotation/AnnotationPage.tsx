import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { createImageryView, getCampaignWithImageryWindows } from '~/api/client';
import { RUN_POLL_MS } from '~/api/queryClient';
import { ensureTilerSession } from '~/api/tilerToken';
import { campaignPath, type CampaignSubpage } from '~/app/routes';
import { useCampaignBreadcrumbs } from '~/app/useCampaignBreadcrumbs';
import { useCampaignIdParam } from '~/shared/hooks/useCampaignIdParam';
import { useProjectIdParam } from '~/shared/hooks/useProjectIdParam';
import { useAccountStore } from '~/shared/stores/account.store';
import { useLayoutStore as useAppLayoutStore } from '~/shared/stores/layout.store';
import { PopoutWindow } from '~/shared/ui/PopoutWindow';
import { handleError } from '~/shared/utils/errorHandler';
import { useIsMobile } from '~/shared/utils/useIsMobile';
import { pageKeymap, resetNavMemory } from './keymap';
import { clearDigitBuffer } from './taskLabelInput';
import { Canvas } from './canvas/Canvas';
import {
  AllTasksDoneGate,
  LoadingGate,
  NoTasksGate,
  NoViewsGate,
  NotFoundGate,
  RegisteringGate,
} from './chrome/Gates';
import { panelName } from './canvas/PanelHost';
import { LayoutEditControls } from './canvas/LayoutEdit/LayoutEditControls';
import { TrayContent } from './canvas/LayoutEdit/TrayContent';
import { SliceNavigation } from './chrome/SliceNavigation';
import { SliceCommentDialog } from './chrome/SliceComments';
import { RestoreScreensToast, SendToScreenButton } from './canvas/Screens/ScreenControls';
import { ScreenWindow } from './canvas/Screens/ScreenWindow';
import { Toolbar } from './chrome/Toolbar/Toolbar';
import { TourOverlay } from './chrome/Tour/TourOverlay';
import { useHotkeys } from './hotkeys';
import { extentOf } from './campaign/annotation';
import { windowsShown } from './campaign/imagery';
import { groupTimeseriesIntoWindows } from './campaign/timeseries';
import { isAudienceMember } from '~/features/campaigns/utils/labellingPolicy';
import {
  annotationFiltersFromParams,
  type AnnotationFilterState,
} from '~/features/campaigns/components/review/annotationFilterState';
import {
  coversPanels,
  defaultWindowItem,
  startingLayout,
  fromGridLayout,
  mergeLayoutChange,
  mobileStack,
  packItem,
  toGridLayout,
  withoutKeys,
  type LayoutItem,
} from './canvas/grid';
import { reviewFilterPatch, type TaskFilter } from './campaign/tasks';
import { markLanes } from './campaign/timeMarks';
import { TASK_STATUSES } from '~/shared/utils/taskStatus';
import {
  applyCameraTarget,
  fitAnnotation,
  focusCameraTarget,
  focusFirstViewSetup,
  loadCameraTarget,
  mainCamera,
  rememberedExplorePlace,
  rememberExplorePlace,
} from './map/camera';
import { buildPanels, MAIN_MAP_PANEL, type PanelDef } from './panels/panels';
import { loadCampaign } from './loadCampaign';
import { usePolicy, useCampaignStore } from './stores/campaign';
import { useImageryStore } from './stores/imagery';
import {
  SCREEN_DEFAULT_BOUNDS,
  useLayoutStore,
  usePoppedPanels,
  useRestorableScreens,
} from './stores/layout';
import { usePrefsStore } from './stores/prefs';
import { useTasksStore } from './stores/tasks';
import { trackLabellingHistory } from './stores/history';
import {
  focusTimedTask,
  noteTaskActivity,
  resetTaskTiming,
  setTaskTimingVisible,
} from './taskTiming';
import { useRemoteSync, useWorkStore } from './stores/work';
import { useBrowseStore } from './stores/browse';

type LoadState = 'loading' | 'ready' | 'failed';

interface DeepLink {
  taskId?: number;
  taskSetId?: number;
  workMode?: 'tasks' | 'explore';
  isReviewMode: boolean;
  annotationId?: number;
  center?: [number, number];
  browseFilters: AnnotationFilterState;
  browsePosition?: number;
}

/** Number(null) is 0, so every numeric parameter needs the presence check. */
/** One stable function, so the poll is not restarted on every render. */
const syncDrawTasks = async (): Promise<void> => {
  await Promise.all([
    useWorkStore.getState().syncRemoteAnnotations(),
    useTasksStore.getState().syncRemoteTasks(),
  ]);
};

function numberParam(params: URLSearchParams, name: string): number | undefined {
  const raw = params.get(name);
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function parseDeepLink(params: URLSearchParams): DeepLink {
  const mode = params.get('mode');
  const lat = numberParam(params, 'lat');
  const lon = numberParam(params, 'lon');
  return {
    taskId: numberParam(params, 'task'),
    taskSetId: numberParam(params, 'taskSet'),
    workMode: mode === 'tasks' || mode === 'explore' ? mode : undefined,
    isReviewMode: params.get('review') === 'true',
    annotationId: numberParam(params, 'annotation'),
    center: lat !== undefined && lon !== undefined ? [lon, lat] : undefined,
    browseFilters: annotationFiltersFromParams(params),
    browsePosition: numberParam(params, 'position'),
  };
}

export function AnnotationPage() {
  const campaignId = useCampaignIdParam();
  const projectId = useProjectIdParam();
  const currentUserId = useAccountStore((s) => s.account?.id ?? null);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { t, i18n } = useTranslation('annotation');

  const [load, setLoad] = useState<LoadState>('loading');
  const [bypassRegistering, setBypassRegistering] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [autoTourChecked, setAutoTourChecked] = useState(false);
  const [settingUpFirstView, setSettingUpFirstView] = useState(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const campaign = useCampaignStore((s) => s.campaign);
  const catalog = useCampaignStore((s) => s.catalog);
  const view = useCampaignStore((s) => s.view);
  const workMode = useCampaignStore((s) => s.workMode);
  const setWorkMode = useCampaignStore((s) => s.setWorkMode);
  const policy = usePolicy();

  const isFullscreen = useAppLayoutStore((s) => s.isFullscreen);
  const showAlert = useAppLayoutStore((s) => s.showAlert);
  const editing = useLayoutStore((s) => s.editing);
  const currentLayout = useLayoutStore((s) => s.currentLayout);
  const newWindowSize = useLayoutStore((s) => s.newWindowSize);
  const screens = useLayoutStore((s) => s.screens);
  const popped = usePoppedPanels();
  const restorableScreens = useRestorableScreens();

  // Which imagery window the canvas outlines as active.
  const activeCollectionId = useImageryStore((s) => s.address?.collectionId ?? null);

  const visibleTasks = useTasksStore((s) => s.visibleTasks);
  const tasksLoaded = useTasksStore((s) => s.loaded);
  const allTasks = useTasksStore((s) => s.allTasks);
  const taskFilter = useTasksStore((s) => s.filter);
  const taskSets = useTasksStore((s) => s.taskSets);
  const scopedTaskSetName = taskSets.find((set) => set.id === taskFilter.taskSetId)?.name;

  useCampaignBreadcrumbs(projectId, campaignId, campaign?.name, t('page.breadcrumb'));
  useEffect(() => useCampaignStore.getState().setMobile(isMobile), [isMobile]);
  useEffect(() => trackLabellingHistory(campaignId), [campaignId, currentUserId]);

  // ------------------------------------------------------------------
  // Time on task
  // ------------------------------------------------------------------
  const timedTaskId = useTasksStore((s) => s.visibleTasks[s.currentIndex]?.id ?? null);
  const lon = useTasksStore((s) => s.focus?.center[0]);
  const lat = useTasksStore((s) => s.focus?.center[1]);
  useLayoutEffect(() => {
    if (load !== 'ready' || timedTaskId == null || lon == null || lat == null) return;
    // Read the zoom only on arrival. Changing sources must not undo a pan.
    const { address } = useImageryStore.getState();
    const workingZoom = address
      ? (useCampaignStore.getState().catalog?.sources.get(address.sourceId)?.default_zoom ?? null)
      : null;
    applyCameraTarget(focusCameraTarget({ mode: workMode, center: [lon, lat], workingZoom }));
  }, [load, workMode, timedTaskId, lon, lat]);

  useEffect(() => {
    clearDigitBuffer();
    if (workMode === 'tasks') useWorkStore.getState().clearEdit();
  }, [timedTaskId, workMode]);
  useEffect(() => {
    focusTimedTask(timedTaskId);
    return () => focusTimedTask(null);
  }, [timedTaskId]);

  useEffect(() => {
    const onVisibility = () => setTaskTimingVisible(document.visibilityState === 'visible');
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const goTo =
    (subpage: CampaignSubpage | '', search = '') =>
    () =>
      navigate(campaignPath(projectId, campaignId, subpage || undefined) + search);

  // ------------------------------------------------------------------
  // Load
  // ------------------------------------------------------------------
  useEffect(() => {
    const link = parseDeepLink(searchParams);
    setSearchParams({}, { replace: true });
    useBrowseStore.getState().seed(link.browseFilters, link.browsePosition ?? null);
    setBypassRegistering(false);
    setAutoTourChecked(false);
    setSettingUpFirstView(false);
    setLoad('loading');
    // Tiles this campaign serves through our own tiler are cookie-authorized,
    // and the cookie is scoped to the campaign.
    void ensureTilerSession(String(campaignId));

    let cancelled = false;
    void loadCampaign(campaignId, {
      now: Date.now(),
      currentUserId,
      isReviewMode: link.isReviewMode,
      workMode: link.workMode,
      taskSetId: link.taskSetId,
      preferTaskId: link.taskId,
      annotationId: link.annotationId,
    })
      .then(async ({ annotationId }) => {
        if (cancelled) return;
        setLoad('ready');

        // Point the camera at what was just loaded. Nothing else does: the
        // cameras outlive any one campaign, so a page that never framed its own
        // would open on the whole world.
        const { catalog: cat, workMode: mode } = useCampaignStore.getState();
        const address = useImageryStore.getState().address;
        const workingZoom = address
          ? (cat?.sources.get(address.sourceId)?.default_zoom ?? null)
          : null;
        applyCameraTarget(
          loadCameraTarget({
            mode,
            taskCenter: useTasksStore.getState().focus?.center ?? null,
            campaignBbox: cat?.bbox ?? null,
            workingZoom,
            deepLinkCenter: link.center,
            explorePlace: rememberedExplorePlace(campaignId),
          })
        );

        if (annotationId != null) {
          // Order matters: leaving the edit tool clears the session, so the
          // tool has to be armed before the annotation is opened.
          await useWorkStore.getState().selectTool('edit');
          await useWorkStore.getState().openEdit(annotationId);
          // The link only carries a centre; a shape larger than the working
          // view would show as a fill with no outline.
          const opened = useWorkStore.getState().edit;
          if (!cancelled && opened?.annotation.id === annotationId) {
            fitAnnotation(extentOf(opened.geometry), workingZoom);
          }
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setLoad('failed');
        handleError(error, t('page.loadFailed'));
      });

    // Leaving a campaign clears everything scoped to it. The stores are
    // re-seeded by the next load; what is left here is the state that lives
    // outside them - a held-down A/D still stepping slices, a half-typed label
    // number - which no load would reset.
    return () => {
      cancelled = true;
      useTasksStore.getState().reset();
      useWorkStore.getState().resetAll();
      useBrowseStore.getState().reset();
      useAppLayoutStore.getState().cancelConfirmDialog();
      resetNavMemory();
      resetTaskTiming();
    };
    // A new campaign is a whole new page; nothing else re-runs the load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId, currentUserId]);

  // Unsubscribed in the same commit that leaves Explore, so the move to the
  // task the annotator returns to never overwrites where Explore was.
  useEffect(() => {
    if (load !== 'ready' || workMode !== 'explore') return;
    return mainCamera.onChange(({ center, zoom }) =>
      rememberExplorePlace(campaignId, { center, zoom })
    );
  }, [load, workMode, campaignId]);

  // The task and its set stay in the address, read back by the load above, so
  // a reload or a return through the browser's history lands where the user
  // was. Replaced rather than pushed: every task is not a history entry.
  useEffect(() => {
    if (load !== 'ready') return;
    const place = new URLSearchParams();
    if (workMode === 'tasks' && timedTaskId !== null) place.set('task', String(timedTaskId));
    if (taskFilter.taskSetId !== null) place.set('taskSet', String(taskFilter.taskSetId));
    if (place.toString() !== searchParams.toString()) setSearchParams(place, { replace: true });
  }, [load, workMode, timedTaskId, taskFilter.taskSetId, searchParams, setSearchParams]);

  // ------------------------------------------------------------------
  // Hotkeys
  // ------------------------------------------------------------------
  // pageKeymap() reads the stores directly, so the deps are what should
  // rebuild the table rather than what the closure literally names: the
  // campaign's id and settings, not the object a status poll replaces.
  const bindings = useMemo(
    () => (campaign && catalog ? pageKeymap() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [campaign?.id, campaign?.settings, catalog, view, workMode, isMobile, i18n.language]
  );
  useHotkeys(bindings, [bindings]);

  // Explore draws everyone's annotations; tasks mode counts everyone's
  // progress, and draw tasks do both. Each keeps up with what it shows.
  useRemoteSync(
    campaign?.id ?? null,
    workMode === 'explore'
      ? useWorkStore.getState().syncRemoteAnnotations
      : campaign?.settings.task_output === 'draw'
        ? syncDrawTasks
        : useTasksStore.getState().syncRemoteTasks
  );

  // A deep link can seed a mode the campaign's policy does not allow this
  // user. The toolbar switch is disabled for them, which alone would strand
  // them on a dead end - bounce to Tasks once tasks exist.
  useEffect(() => {
    if (!campaign || !tasksLoaded || workMode !== 'explore' || allTasks.length === 0) return;
    if (!isAudienceMember(campaign.settings.labelling_policy.explore, policy)) setWorkMode('tasks');
  }, [campaign, tasksLoaded, workMode, allTasks.length, policy, setWorkMode]);

  // ------------------------------------------------------------------
  // Tour
  // ------------------------------------------------------------------
  // Both the "seen" flag and the remembered screen split are scoped to this
  // user on this campaign.
  const scope = campaign && currentUserId ? `${currentUserId}:${campaign.id}` : null;
  useEffect(() => {
    useLayoutStore.getState().setScope(isMobile ? null : scope);
  }, [scope, isMobile]);

  useEffect(() => {
    if (!scope || autoTourChecked) return;
    // A campaign with no views, or one whose first view is being laid out right
    // now, is still in its layout-authoring flow. Count the tour as checked for
    // this visit so setup does not get a tour on top of it - and note the tour
    // drives edit mode itself, so it would cancel the layout in progress. It is
    // offered on a later visit.
    if (campaign?.imagery_views.length === 0 || settingUpFirstView) {
      setAutoTourChecked(true);
      return;
    }
    // In tasks mode wait for a visible task, so the task steps have something
    // to walk through.
    if (workMode === 'tasks' && visibleTasks.length === 0) return;
    setAutoTourChecked(true);
    if (!usePrefsStore.getState().toursSeen.includes(scope)) setTourOpen(true);
  }, [
    scope,
    autoTourChecked,
    campaign?.imagery_views.length,
    settingUpFirstView,
    workMode,
    visibleTasks.length,
  ]);

  const applyFilter = (next: TaskFilter) => {
    if (catalog) useTasksStore.getState().setFilter(next, Date.now(), catalog);
  };
  const showAllTasks = () =>
    applyFilter({ ...taskFilter, assignedTo: [], statuses: [...TASK_STATUSES] });
  // Whatever the filter is scoped to stays scoped: finishing one task set
  // means reviewing that set, not the whole campaign.
  const reviewDoneTasks = () => {
    useCampaignStore.getState().setReviewMode(true);
    applyFilter({ ...taskFilter, ...reviewFilterPatch() });
  };

  // The tour widens the filter for its duration; the filter it widened *from*
  // has to survive that, so it is held aside rather than read back off state.
  const filterBeforeTour = useRef<TaskFilter | null>(null);

  // ------------------------------------------------------------------
  // Canvas
  // ------------------------------------------------------------------
  const panels: PanelDef[] = useMemo(() => {
    if (!campaign || !catalog) return [];
    const built = buildPanels({
      campaign,
      catalog,
      view,
      mode: workMode,
      layout: currentLayout,
      activeCollectionId,
      onScreen: new Set(Object.keys(screens.assignment)),
    });
    // The main map is the leader every other camera follows and the page would
    // be left with no map at all, so it gets no send control.
    if (isMobile || !editing) return built;
    return built.map((panel) =>
      panel.id === MAIN_MAP_PANEL
        ? panel
        : {
            ...panel,
            header: (
              <>
                {panel.header}
                <SendToScreenButton
                  panelId={panel.id}
                  label={panelName(panel)}
                  screenIds={screens.screens.map((s) => s.id)}
                  currentScreen={screens.assignment[panel.id]}
                  onSend={(target) => {
                    const layout = useLayoutStore.getState();
                    if (target === 'main') return layout.returnPanelToMain(panel.id);
                    layout.sendToScreen(
                      panel.id,
                      target,
                      toGridLayout(layout.currentLayout).find((it) => it.i === panel.id),
                      canvasRef.current?.clientWidth ?? 0
                    );
                  }}
                />
              </>
            ),
          }
    );
    // Panel titles are translated when built, so a language change rebuilds them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    campaign,
    catalog,
    view,
    workMode,
    currentLayout,
    activeCollectionId,
    isMobile,
    editing,
    screens,
    i18n.language,
  ]);

  const panelIds = useMemo(() => panels.map((p) => p.id), [panels]);
  const windowSize = defaultWindowItem(newWindowSize.perRow, newWindowSize.rows);

  // Every panel needs a grid slot; a campaign that grew a time series (or a
  // view that grew a window) since the layout was saved has panels the saved
  // layout never heard of. Pack those in rather than dropping them.
  const gridItems = useMemo(
    () =>
      panelIds.reduce((items, id) => packItem(items, id, windowSize), toGridLayout(currentLayout)),
    [currentLayout, panelIds, windowSize.w, windowSize.h] // eslint-disable-line react-hooks/exhaustive-deps
  );

  // Mobile ignores the saved desktop grid for a single stacked column. Its half
  // rows are sized off the viewport rather than the canvas box, which would
  // need the grid laid out before its own layout could be computed.
  const mobileLayout = useMemo(() => {
    if (!isMobile || !campaign || !catalog) return undefined;
    const keys = groupTimeseriesIntoWindows(campaign.time_series).map((w) => w.key);
    const windowIds = windowsShown(catalog, view, currentLayout.hidden).map((c) => c.id);
    return mobileStack(windowIds, keys, window.innerHeight);
  }, [isMobile, campaign, catalog, view, currentLayout.hidden]);

  // A sent-away panel keeps its slot in the stored layout (that is where it
  // returns to) but is withheld from the grid so it can use the space.
  const canvasLayout = withoutKeys(gridItems, popped);
  const canvasPanelIds = panelIds.filter((id) => !popped.has(id));

  const handleLayoutChange = (next: LayoutItem[]) => {
    if (!coversPanels(next, canvasPanelIds)) return;
    const layout = useLayoutStore.getState();
    const previous = toGridLayout(layout.currentLayout);
    layout.setLayout(
      fromGridLayout(mergeLayoutChange(next, previous, popped), layout.currentLayout)
    );
  };

  // A sent-away panel can disappear from under us (a view switch drops its
  // collection, settings drop a time series): return it to the main canvas.
  useEffect(() => {
    useLayoutStore.getState().pruneScreensTo(new Set(panelIds));
  }, [panelIds]);

  const panelsById = useMemo(() => new Map(panels.map((p) => [p.id, p])), [panels]);
  const screenPanels = (screenId: number): PanelDef[] =>
    Object.entries(screens.assignment)
      .filter(([, id]) => id === screenId)
      .flatMap(([panelId]) => panelsById.get(panelId) ?? []);

  // ------------------------------------------------------------------
  // Registration polling and imagery renewal
  // ------------------------------------------------------------------
  const isRegistering =
    campaign?.registration_status === 'registering' || campaign?.embedding_status === 'registering';
  // Only a campaign's first setup holds the page. Once it has a view, imagery
  // registered again (a new source, expired MPC searches) loads in its panels.
  const isSettingUp =
    campaign?.embedding_status === 'registering' ||
    (campaign?.registration_status === 'registering' && campaign.imagery_views.length === 0);
  const renewAt = campaign?.imagery_renew_at;

  // Registration runs off the request path: poll the same response the initial
  // load used until it is done. MPC tile URLs expire, so a long session reads
  // them again when the backend says they are due, which renews them.
  useEffect(() => {
    if (load !== 'ready' || campaign?.id !== campaignId) return;
    if (!isRegistering && !renewAt) return;
    let cancelled = false;
    let refreshing = false;
    const refresh = () => {
      if (refreshing) return;
      refreshing = true;
      void getCampaignWithImageryWindows({
        path: { campaign_id: campaignId },
        throwOnError: true,
      })
        .then(({ data }) => {
          if (cancelled) return;
          if (!data) throw new Error('Campaign registration response contains no data');
          const current = useCampaignStore.getState().campaign;
          if (current?.id !== campaignId) return;
          useCampaignStore.getState().setCampaign({
            ...current,
            imagery_sources: data.imagery_sources,
            imagery_renew_at: data.imagery_renew_at,
            registration_status: data.registration_status,
            registration_errors: data.registration_errors,
            embedding_status: data.embedding_status,
          });
        })
        .catch((error) => {
          if (!cancelled) {
            handleError(error, 'Failed to refresh campaign registration', { showUser: false });
          }
        })
        .finally(() => {
          refreshing = false;
        });
    };
    const timer =
      renewAt && !isRegistering
        ? window.setTimeout(refresh, Math.max(0, Date.parse(renewAt) - Date.now()))
        : window.setInterval(refresh, RUN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(timer);
    };
  }, [campaignId, campaign?.id, load, isRegistering, renewAt]);

  // ------------------------------------------------------------------
  // Gates
  // ------------------------------------------------------------------
  if (load === 'loading') return <LoadingGate />;
  if (load === 'failed' || !campaign || !catalog) return <NotFoundGate />;

  // An admin lays out the first view while imagery registers; the panels show
  // it is still registering once there is one.
  const awaitsFirstView = policy.isAdmin && campaign.imagery_views.length === 0;
  if (isSettingUp && !bypassRegistering && !awaitsFirstView) {
    return (
      <RegisteringGate
        campaign={campaign}
        isCampaignAdmin={policy.isAdmin}
        onBypass={() => setBypassRegistering(true)}
        onNavigateSettings={goTo('settings')}
      />
    );
  }

  if (campaign.imagery_views.length === 0) {
    return (
      <NoViewsGate
        campaign={campaign}
        isCampaignAdmin={policy.isAdmin}
        onNavigateSettings={goTo('settings')}
        onCreateFirstView={(startWith) => {
          void createImageryView({
            path: { campaign_id: campaign.id },
            body: {
              name: t('page.defaultViewName'),
              source_ids: campaign.imagery_sources.map((s) => s.id),
            },
          })
            .then((res) => {
              const currentCampaign = useCampaignStore.getState().campaign;
              if (!res.data || currentCampaign?.id !== campaign.id) return;
              setSettingUpFirstView(true);
              setBypassRegistering(true);
              useCampaignStore
                .getState()
                .setCampaign({ ...currentCampaign, imagery_views: [res.data] });
              const layout = useLayoutStore.getState();
              layout.setLayout(
                startingLayout(
                  layout.currentLayout,
                  startWith,
                  currentCampaign.imagery_sources.flatMap((s) => s.collections.map((c) => c.id)),
                  groupTimeseriesIntoWindows(currentCampaign.time_series).map((w) => w.key)
                )
              );
              focusFirstViewSetup(currentCampaign.imagery_sources[0]?.default_zoom ?? null);
              useLayoutStore.getState().startEditing();
            })
            .catch((error) => handleError(error, t('page.createViewFailed')));
        }}
      />
    );
  }

  const showCanvas = workMode === 'explore' || visibleTasks.length > 0;
  const layoutControls = (
    <LayoutEditControls
      campaign={campaign}
      view={view}
      isCampaignAdmin={policy.isAdmin}
      mustSaveDefault={settingUpFirstView}
      onSetupFinished={() => setSettingUpFirstView(false)}
    />
  );

  return (
    // Activity is captured here rather than on `document` so that panels popped
    // out to another screen count too: they are React portals, so their events
    // still propagate up this tree even though they live in another document.
    <div
      className="annotation-workspace motion-fade-in flex min-h-0 flex-1 flex-col"
      onPointerDownCapture={noteTaskActivity}
      onPointerMoveCapture={noteTaskActivity}
      onKeyDownCapture={noteTaskActivity}
      onWheelCapture={noteTaskActivity}
    >
      <Toolbar
        campaign={campaign}
        tasks={allTasks}
        taskSets={taskSets}
        taskFilter={taskFilter}
        onTaskFilterChange={(patch) => applyFilter({ ...taskFilter, ...patch })}
        policy={policy}
        layoutControls={!editing ? layoutControls : null}
        onNavigateCampaign={goTo('')}
        onNavigateWorkPage={
          workMode === 'tasks' ? goTo('tasks', '?taskSet=all') : goTo('annotations')
        }
        onNavigateSettings={goTo('settings')}
        onOpenTour={() => setTourOpen(true)}
      />

      {showCanvas ? (
        <Canvas
          panels={panels}
          layout={canvasLayout}
          onLayoutChange={handleLayoutChange}
          editing={editing && !isMobile}
          onHidePanel={(id) => useLayoutStore.getState().hideWindow(Number(id))}
          fullscreen={isFullscreen}
          outerRef={canvasRef}
          mobileLayout={mobileLayout}
        />
      ) : workMode === 'tasks' && !tasksLoaded ? (
        <LoadingGate text={t('page.loadingTasks')} />
      ) : allTasks.length === 0 ? (
        <NoTasksGate
          isCampaignAdmin={policy.isAdmin}
          onNavigateTasks={goTo('tasks')}
          onSwitchToExplore={() => setWorkMode('explore')}
        />
      ) : (
        <AllTasksDoneGate
          onShowAllTasks={showAllTasks}
          onReview={reviewDoneTasks}
          scopeName={scopedTaskSetName}
        />
      )}

      {showCanvas && !editing && isMobile && <SliceNavigation mobile />}

      <SliceCommentDialog />

      {!isMobile && editing && (
        <TrayContent
          catalog={catalog}
          view={view}
          isCampaignAdmin={policy.isAdmin}
          settingUpFirstView={settingUpFirstView}
          footerActions={layoutControls}
        />
      )}

      {!isMobile &&
        screens.screens.map((screen) => (
          <ScreenWindow
            key={screen.id}
            screenId={screen.id}
            panels={screenPanels(screen.id)}
            layout={screen.layout}
            editing={editing}
            onLayoutChange={(l) => useLayoutStore.getState().setScreenLayout(screen.id, l)}
            onHidePanel={(id) => useLayoutStore.getState().hideWindow(Number(id))}
            onClose={() => useLayoutStore.getState().closeScreen(screen.id)}
            bounds={screen.bounds ?? SCREEN_DEFAULT_BOUNDS}
            onBounds={(b) => useLayoutStore.getState().rememberScreenBounds(screen.id, b)}
            onBlocked={() => showAlert(t('page.screenBlocked'), 'error')}
            windowComponent={PopoutWindow}
          />
        ))}

      {!isMobile && !editing && (
        <RestoreScreensToast
          count={restorableScreens}
          onRestore={() => useLayoutStore.getState().restoreSavedScreens()}
          onHide={() => useLayoutStore.getState().hideRestorePrompt()}
        />
      )}

      <TourOverlay
        open={tourOpen && !settingUpFirstView}
        variant={workMode}
        hasTimeseries={campaign.time_series.length > 0}
        hasFormFields={campaign.settings.form_fields.length > 0}
        hasDatedFields={markLanes(campaign.settings.form_fields).length > 0}
        needsBroaderFilter={workMode === 'tasks' && visibleTasks.length === 0}
        onBroadenFilter={() => {
          filterBeforeTour.current = taskFilter;
          showAllTasks();
        }}
        onRestoreFilter={() => {
          if (filterBeforeTour.current) applyFilter(filterBeforeTour.current);
          filterBeforeTour.current = null;
        }}
        onClose={() => {
          setTourOpen(false);
          if (scope) usePrefsStore.getState().markTourSeen(scope);
        }}
      />
    </div>
  );
}
