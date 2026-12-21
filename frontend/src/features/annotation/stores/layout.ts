import { create } from 'zustand';
import type { ImageryViewOut } from '~/api/client';
import {
  defaultWindowItem,
  hideAllWindows,
  hideWindow,
  scaleWidthToScreen,
  showWindow,
  freePanelSlot,
  fromGridLayout,
  packItem,
  placeTimeline,
  toGridLayout,
  viewLayout,
  EMPTY_LAYOUT,
  GRID_COLS,
  TIMELINE_HORIZONTAL_ROWS,
  type LayoutItem,
  type WorkspaceLayout,
} from '../canvas/grid';
import {
  closeScreen,
  dropEmptyScreens,
  EMPTY_SCREENS,
  isSplit,
  openScreen,
  rememberScreenBounds,
  restorableScreens,
  returnPanelFromScreen,
  saveSplitLayout,
  sendToScreen,
  splitLayout,
  splitWindows,
  type ScreenBounds,
  type ScreensState,
} from '../canvas/screens';

/** Initial OS-window size for a newly opened screen. */
export const SCREEN_DEFAULT_BOUNDS: ScreenBounds = { width: 1280, height: 860, left: 80, top: 60 };
/** A screen opened for the timeline alone: a strip as wide as the default
 *  screen and as tall as the window bar plus a horizontal timeline. */
const TIMELINE_SCREEN_BOUNDS: ScreenBounds = { ...SCREEN_DEFAULT_BOUNDS, height: 100 };
/** Rough horizontal overhead of a screen window, used to estimate its canvas
 *  width before the window has reported one. */
const SCREEN_CHROME_PX = 40;

const screensKey = (scope: string) => `annotation:screens:${scope}`;

function readSavedScreens(scope: string | null): ScreensState | null {
  if (!scope) return null;
  try {
    const raw = localStorage.getItem(screensKey(scope));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ScreensState;
    return Array.isArray(parsed.screens) && parsed.assignment ? parsed : null;
  } catch {
    return null;
  }
}

interface LayoutState {
  /** The main canvas as shown: the single-screen layout, or the split canvas
   *  while any panel is on a screen. */
  currentLayout: WorkspaceLayout;
  /** What "cancel" reverts to for the rest of this view's visit. */
  savedLayout: WorkspaceLayout;
  /** The single-screen layout, set aside untouched while screens are open. */
  single: { current: WorkspaceLayout; saved: WorkspaceLayout } | null;
  viewId: number | null;
  editing: boolean;
  newWindowSize: { perRow: number; rows: number };
  /** `data-tour` name of a header menu held open from outside, so the guided
   *  tour can show what is inside a picker while it explains it. */
  forcedOpenControl: string | null;

  /** `${userId}:${campaignId}` - the screen split is per user per campaign. */
  scope: string | null;
  screens: ScreensState;
  /** A remembered split this scope could reopen, offered by the restore toast. */
  savedScreens: ScreensState | null;
  /** The toast is hidden for this visit; the split itself stays remembered. */
  restorePromptHidden: boolean;

  /** A freshly loaded campaign's layout; open screens keep their split canvas. */
  seedLayout: (layout: WorkspaceLayout, viewId: number | null) => void;
  setLayout: (layout: WorkspaceLayout) => void;
  setNavigationPanel: (id: 'timeline' | 'imagery', visible: boolean) => void;
  setPanelOptions: (
    id: 'main' | 'timeline' | 'imagery',
    options: Pick<LayoutItem, 'orientation' | 'expanded_sections' | 'slice_navigation'>
  ) => void;
  /** Swap in another view's windows, leaving the page chrome where it is. */
  loadViewLayout: (view: ImageryViewOut | null) => void;
  showWindow: (collectionId: number) => void;
  hideWindow: (collectionId: number) => void;
  hideAllWindows: (collectionIds: readonly number[]) => void;
  setNewWindowSize: (size: { perRow: number; rows: number }) => void;
  startEditing: () => void;
  setForcedOpenControl: (name: string | null) => void;
  saveLayout: () => void;
  cancelEditing: () => void;

  setScope: (scope: string | null) => void;
  sendToScreen: (
    panelId: string,
    target: number | 'new',
    item: LayoutItem | undefined,
    canvasPx: number
  ) => void;
  /** Move one panel off its screen, back to the main canvas. */
  returnPanelToMain: (panelId: string) => void;
  closeScreen: (id: number) => void;
  setScreenLayout: (id: number, layout: LayoutItem[]) => void;
  rememberScreenBounds: (id: number, bounds: ScreenBounds) => void;
  /** Return any panel the page no longer has (a view switch dropped its
   *  collection, settings dropped a time series). */
  pruneScreensTo: (validPanelIds: ReadonlySet<string>) => void;
  restoreSavedScreens: () => void;
  /** Close every screen and forget the split, back to the single-screen layout. */
  leaveScreens: () => void;
  hideRestorePrompt: () => void;
}

/** Swap which layout the canvas shows when screens open or the last one closes. */
function switchCanvas(s: LayoutState, screens: ScreensState): Partial<LayoutState> {
  if (isSplit(s.screens) === isSplit(screens)) return {};
  if (!isSplit(screens)) {
    return s.single
      ? { currentLayout: s.single.current, savedLayout: s.single.saved, single: null }
      : {};
  }
  return {
    single: { current: s.currentLayout, saved: s.savedLayout },
    currentLayout: splitLayout(screens.canvas, s.viewId, s.currentLayout),
    savedLayout: splitLayout(screens.canvas, s.viewId, s.savedLayout),
  };
}

/** An edit session's unsaved single-screen changes end with it. */
const endSingleDraft = (single: LayoutState['single']) =>
  single && { current: single.saved, saved: single.saved };

export const useLayoutStore = create<LayoutState>((set, get) => {
  /** The split is remembered as it last stood with a screen open, so closing a
   *  screen stays undoable. Going empty writes nothing rather than erasing:
   *  only `forgetScreens` forgets. */
  const persistScreens = (screens: ScreensState) => {
    if (screens.screens.length === 0) return;
    set({ savedScreens: screens });
    const { scope } = get();
    if (!scope) return;
    try {
      localStorage.setItem(screensKey(scope), JSON.stringify(screens));
    } catch {
      // private mode / quota: the split just won't survive a reload
    }
  };

  /** Forget which panels sat on which screen. The split canvas is a layout of
   *  its own and outlives that unless `keepCanvas` is false. */
  const forgetScreens = (keepCanvas: boolean) => {
    const canvas = keepCanvas ? get().screens.canvas : undefined;
    const remembered = canvas ? { ...EMPTY_SCREENS, canvas } : null;
    set((s) => ({
      savedScreens: remembered,
      restorePromptHidden: false,
      screens: { ...s.screens, canvas },
    }));
    const { scope } = get();
    if (!scope) return;
    try {
      if (remembered) localStorage.setItem(screensKey(scope), JSON.stringify(remembered));
      else localStorage.removeItem(screensKey(scope));
    } catch {
      // ignore storage failures
    }
  };

  const updateScreens = (next: (current: ScreensState) => ScreensState) => {
    const s = get();
    const screens = dropEmptyScreens(next(s.screens));
    const canvas = switchCanvas(s, screens);
    let currentLayout = canvas.currentLayout ?? s.currentLayout;
    // A panel coming home while others stay out lands on the split canvas,
    // where its old slot may have been taken.
    if (isSplit(screens)) {
      const withheld = new Set(Object.keys(screens.assignment));
      for (const id of Object.keys(s.screens.assignment)) {
        if (!withheld.has(id)) currentLayout = freePanelSlot(currentLayout, id, withheld);
      }
    }
    set({ screens, ...canvas, currentLayout });
    persistScreens(screens);
  };

  return {
    currentLayout: EMPTY_LAYOUT,
    savedLayout: EMPTY_LAYOUT,
    single: null,
    viewId: null,
    editing: false,
    forcedOpenControl: null,
    newWindowSize: { perRow: 6, rows: 9 },
    scope: null,
    screens: EMPTY_SCREENS,
    savedScreens: null,
    restorePromptHidden: false,

    seedLayout: (layout, viewId) =>
      set((s) => {
        const seeded = {
          currentLayout: layout,
          savedLayout: layout,
          single: null,
          viewId,
          editing: false,
        };
        const fromSingle = { ...s, ...seeded, screens: EMPTY_SCREENS };
        return { ...seeded, ...switchCanvas(fromSingle, s.screens) };
      }),
    setLayout: (currentLayout) => set({ currentLayout }),
    setNavigationPanel: (id, visible) =>
      set((s) => {
        if (id === 'timeline') {
          if (visible && s.currentLayout.main.timeline) return s;
          return { currentLayout: placeTimeline(s.currentLayout, visible ? 'horizontal' : null) };
        }
        if (!visible) {
          const main = { ...s.currentLayout.main };
          delete main[id];
          return { currentLayout: { ...s.currentLayout, main } };
        }
        const items = packItem(toGridLayout(s.currentLayout), id, { w: 12, h: 14 });
        const layout = fromGridLayout(items, s.currentLayout);
        const imagery = layout.main[id];
        if (!imagery) return { currentLayout: layout };
        return {
          currentLayout: {
            ...layout,
            main: { ...layout.main, [id]: { ...imagery, orientation: 'vertical' } },
          },
        };
      }),
    setPanelOptions: (id, options) =>
      set((s) => {
        const item = s.currentLayout.main[id];
        if (!item) return s;
        let layout = s.currentLayout;
        const previousOrientation =
          item.orientation ?? (id === 'timeline' ? 'vertical' : 'horizontal');
        if (id !== 'main' && options.orientation && options.orientation !== previousOrientation) {
          if (id === 'timeline') layout = placeTimeline(layout, options.orientation);
          else {
            const size = options.orientation === 'horizontal' ? { w: 36, h: 5 } : { w: 12, h: 14 };
            layout = fromGridLayout(
              packItem(
                toGridLayout(layout).filter((panel) => panel.i !== id),
                id,
                size
              ),
              layout
            );
          }
        }
        return {
          currentLayout: {
            ...layout,
            main: { ...layout.main, [id]: { ...layout.main[id], ...options } },
          },
        };
      }),

    loadViewLayout: (view) =>
      set((s) => {
        const viewId = view?.id ?? null;
        const windows = viewLayout(view);
        const shown = s.single ? (splitWindows(s.screens.canvas, viewId) ?? windows) : windows;
        return {
          viewId,
          currentLayout: { main: s.currentLayout.main, ...shown },
          savedLayout: { main: s.savedLayout.main, ...shown },
          single: s.single && {
            current: { main: s.single.current.main, ...windows },
            saved: { main: s.single.saved.main, ...windows },
          },
        };
      }),

    showWindow: (collectionId) =>
      set((s) => ({
        currentLayout: showWindow(
          s.currentLayout,
          collectionId,
          defaultWindowItem(s.newWindowSize.perRow, s.newWindowSize.rows)
        ),
      })),

    hideWindow: (collectionId) =>
      set((s) => ({ currentLayout: hideWindow(s.currentLayout, collectionId) })),

    hideAllWindows: (collectionIds) =>
      set((s) => ({ currentLayout: hideAllWindows(s.currentLayout, collectionIds) })),
    setNewWindowSize: (newWindowSize) => set({ newWindowSize }),
    startEditing: () => set({ editing: true }),
    setForcedOpenControl: (forcedOpenControl) => set({ forcedOpenControl }),
    // A layout saved with nothing on a secondary screen is the user saying they
    // no longer work on one, and is the only thing that forgets the split.
    // Saved while split, the canvas is kept on this device only.
    saveLayout: () => {
      const s = get();
      if (isSplit(s.screens)) {
        updateScreens((c) => ({
          ...c,
          canvas: saveSplitLayout(c.canvas, s.viewId, s.currentLayout),
        }));
      } else {
        forgetScreens(true);
      }
      set((s) => ({
        savedLayout: s.currentLayout,
        editing: false,
        single: endSingleDraft(s.single),
      }));
    },
    cancelEditing: () =>
      set((s) => ({
        currentLayout: s.savedLayout,
        editing: false,
        single: endSingleDraft(s.single),
      })),

    // A scope change is a different campaign or user: drop the live windows
    // and pick up that scope's remembered split instead.
    setScope: (scope) =>
      set((s) => {
        const savedScreens = readSavedScreens(scope);
        const screens = { ...EMPTY_SCREENS, canvas: savedScreens?.canvas };
        return {
          ...switchCanvas(s, screens),
          scope,
          screens,
          savedScreens,
          restorePromptHidden: false,
        };
      }),

    sendToScreen: (panelId, target, item, canvasPx) =>
      updateScreens((current) => {
        const opened = target === 'new' ? openScreen(current) : { state: current, id: target };
        // A new screen is seeded with the bounds it will actually open at, so
        // the width the panel is scaled against is the real one.
        const timeline = panelId === 'timeline';
        const seeded =
          target === 'new'
            ? rememberScreenBounds(
                opened.state,
                opened.id,
                timeline ? TIMELINE_SCREEN_BOUNDS : SCREEN_DEFAULT_BOUNDS
              )
            : opened.state;
        const bounds = seeded.screens.find((s) => s.id === opened.id)?.bounds;
        const screenPx = (bounds?.width ?? SCREEN_DEFAULT_BOUNDS.width) - SCREEN_CHROME_PX;
        // Rows are a fixed height so h transfers as-is, but a grid column is
        // narrower in a screen window.
        // The timeline runs horizontally on a screen, across its full width.
        const size = timeline
          ? { w: GRID_COLS, h: TIMELINE_HORIZONTAL_ROWS }
          : item
            ? { w: scaleWidthToScreen(item.w, canvasPx, screenPx), h: item.h }
            : { w: 20, h: 12 };
        return sendToScreen(seeded, panelId, opened.id, size);
      }),

    returnPanelToMain: (panelId) => updateScreens((c) => returnPanelFromScreen(c, panelId)),

    closeScreen: (id) => updateScreens((c) => closeScreen(c, id)),

    setScreenLayout: (id, layout) =>
      updateScreens((c) => ({
        ...c,
        screens: c.screens.map((s) => (s.id === id ? { ...s, layout } : s)),
      })),

    rememberScreenBounds: (id, bounds) => updateScreens((c) => rememberScreenBounds(c, id, bounds)),

    pruneScreensTo: (valid) => {
      const stale = Object.keys(get().screens.assignment).filter((id) => !valid.has(id));
      if (stale.length === 0) return;
      updateScreens((c) => stale.reduce((acc, id) => returnPanelFromScreen(acc, id), c));
    },

    restoreSavedScreens: () => {
      const { savedScreens } = get();
      if (savedScreens) updateScreens(() => savedScreens);
    },

    leaveScreens: () => {
      updateScreens(() => EMPTY_SCREENS);
      forgetScreens(false);
    },

    hideRestorePrompt: () => set({ restorePromptHidden: true }),
  };
});

/** Panel ids living in a screen window, withheld from the main grid. */
export function usePoppedPanels(): ReadonlySet<string> {
  const assignment = useLayoutStore((s) => s.screens.assignment);
  return new Set(Object.keys(assignment));
}

/** How many screens the remembered split would reopen, 0 when there is nothing
 *  to offer. */
export function useRestorableScreens(): number {
  const open = useLayoutStore((s) => s.screens);
  const saved = useLayoutStore((s) => s.savedScreens);
  const hidden = useLayoutStore((s) => s.restorePromptHidden);
  return hidden ? 0 : restorableScreens(open, saved);
}
