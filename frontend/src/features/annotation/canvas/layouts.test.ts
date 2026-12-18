import { describe, it, expect } from 'vitest';
import type { ImageryViewOut } from '~/api/client';
import type { WorkspaceLayout } from './grid';
import {
  defaultWindowItem,
  hideAllWindows,
  hideWindow,
  mainLayoutChanged,
  showWindow,
  STARTING_MAIN,
  startingLayout,
  viewLayout,
} from './grid';

const baseLayout = (): WorkspaceLayout => ({
  main: {
    main: { i: 'main', x: 0, y: 0, w: 60, h: 20 },
    minimap: { i: 'minimap', x: 0, y: 20, w: 20, h: 10 },
    controls: { i: 'controls', x: 40, y: 20, w: 20, h: 10 },
    timeseries: {},
  },
  windows: {},
  hidden: [],
});

describe('mainLayoutChanged', () => {
  it('is false when the two layouts have an identical main part', () => {
    const a = baseLayout();
    const b = baseLayout();
    expect(mainLayoutChanged(a, b)).toBe(false);
  });

  it('is true when the main map item moved', () => {
    const a = baseLayout();
    const b = { ...a, main: { ...a.main, main: { ...a.main.main, x: 5 } } };
    expect(mainLayoutChanged(a, b)).toBe(true);
  });

  // A hand-written chrome-key predicate is easy to write without 'controls',
  // which silently skips the "applies to all views" warning when only the
  // controls panel moves. MainLayout's typed 'controls' field makes that
  // unrepresentable - a controls-only move must be detected here.
  it('detects a controls-only move', () => {
    const a = baseLayout();
    const b = { ...a, main: { ...a.main, controls: { ...a.main.controls, x: 45 } } };
    expect(mainLayoutChanged(a, b)).toBe(true);
  });

  it('is false when only the view windows differ (main part untouched)', () => {
    const a = baseLayout();
    const b: WorkspaceLayout = {
      ...a,
      windows: { 5: { i: '5', x: 0, y: 0, w: 10, h: 9 } },
    };
    expect(mainLayoutChanged(a, b)).toBe(false);
  });
});

describe('hideWindow / showWindow / hideAllWindows', () => {
  it('showWindow packs a window beside the last one on its row when there is room', () => {
    const withOne: WorkspaceLayout = {
      ...baseLayout(),
      windows: { 1: { i: '1', x: 0, y: 30, w: 10, h: 9 } },
    };
    const next = showWindow({ ...withOne, hidden: [2] }, 2, { w: 10, h: 9 });
    expect(next.windows[2]).toEqual({ i: '2', x: 10, y: 30, w: 10, h: 9 });
    expect(next.hidden).toEqual([]);
  });

  it('showWindow starts a new row when the current row is full', () => {
    const full: WorkspaceLayout = {
      ...baseLayout(),
      windows: { 1: { i: '1', x: 0, y: 30, w: 60, h: 9 } },
    };
    const next = showWindow({ ...full, hidden: [2] }, 2, { w: 10, h: 9 });
    expect(next.windows[2]).toEqual({ i: '2', x: 0, y: 39, w: 10, h: 9 });
  });

  it('showWindow on an empty view sits flush below the main chrome', () => {
    const next = showWindow({ ...baseLayout(), hidden: [1] }, 1, { w: 10, h: 9 });
    // Chrome bottom is max(main:0+20, minimap:20+10, controls:20+10) = 30.
    expect(next.windows[1]).toEqual({ i: '1', x: 0, y: 30, w: 10, h: 9 });
  });

  it('hideWindow takes just that window off the canvas and remembers it is hidden', () => {
    const layout: WorkspaceLayout = {
      ...baseLayout(),
      windows: {
        1: { i: '1', x: 0, y: 30, w: 10, h: 9 },
        2: { i: '2', x: 10, y: 30, w: 10, h: 9 },
      },
    };
    const next = hideWindow(layout, 1);
    expect(next.windows).toEqual({ 2: { i: '2', x: 10, y: 30, w: 10, h: 9 } });
    expect(next.hidden).toEqual([1]);
  });

  it('hideAllWindows clears every window but keeps the main chrome untouched', () => {
    const layout: WorkspaceLayout = {
      ...baseLayout(),
      windows: {
        1: { i: '1', x: 0, y: 30, w: 10, h: 9 },
        2: { i: '2', x: 10, y: 30, w: 10, h: 9 },
      },
    };
    const next = hideAllWindows(layout, [1, 2, 3]);
    expect(next.windows).toEqual({});
    expect(next.hidden).toEqual([1, 2, 3]);
    expect(next.main).toEqual(layout.main);
  });
});

describe('defaultWindowItem', () => {
  it('divides the grid width evenly across the requested columns per row', () => {
    expect(defaultWindowItem(6, 9)).toEqual({ w: 10, h: 9 });
  });

  it('floors an uneven division', () => {
    expect(defaultWindowItem(4, 5)).toEqual({ w: 15, h: 5 });
  });
});

describe('viewLayout', () => {
  const view = (layout: object | null, personal: object | null = null) =>
    ({
      default_canvas_layout: layout,
      personal_canvas_layout: personal,
    }) as unknown as ImageryViewOut;

  it("reads the user's own layout before the campaign default, hidden windows included", () => {
    const item = { i: '4', x: 0, y: 30, w: 10, h: 9 };
    const own = viewLayout(
      view({ layout_data: [], hidden: [] }, { layout_data: [item], hidden: ['5'] })
    );
    expect(own).toEqual({ windows: { 4: item }, hidden: [5] });
    expect(viewLayout(view(null))).toEqual({ windows: {}, hidden: [] });
  });
});

describe('startingLayout', () => {
  // The server's default chrome: controls and minimap down the right side.
  const serverDefault = (): WorkspaceLayout => ({
    main: {
      main: { i: 'main', x: 0, y: 0, w: 43, h: 25, slice_navigation: true },
      minimap: { i: 'minimap', x: 50, y: 0, w: 10, h: 10 },
      controls: { i: 'controls', x: 43, y: 0, w: 7, h: 25 },
      timeseries: {},
    },
    windows: {},
    hidden: [],
  });

  it('keeps the main map small in both, and keeps its own options', () => {
    for (const choice of ['single', 'windows'] as const) {
      const { main } = startingLayout(serverDefault(), choice, [1, 2], []).main;
      expect({ w: main.w, h: main.h }).toEqual(STARTING_MAIN);
      expect(main.slice_navigation).toBe(true);
    }
  });

  it('single map hides every window and sets map, controls and minimap side by side', () => {
    const layout = startingLayout(serverDefault(), 'single', [1, 2], []);

    expect(layout.hidden).toEqual([1, 2]);
    expect(layout.windows).toEqual({});
    const { main, controls, minimap } = layout.main;
    expect(controls.x).toBe(main.x + main.w);
    expect(minimap.x).toBe(controls.x + controls.w);
    const gapRight = 60 - (minimap.x + minimap.w);
    expect(Math.abs(main.x - gapRight)).toBeLessThanOrEqual(1);
  });

  it('with windows lines them up in one full-width row under the panels', () => {
    const layout = startingLayout(hideAllWindows(serverDefault(), [1]), 'windows', [1, 2, 3], []);

    expect(layout.hidden).toEqual([]);
    expect(layout.main.main).toMatchObject(
      startingLayout(serverDefault(), 'single', [], []).main.main
    );
    const row = Object.values(layout.windows);
    expect(new Set(row.map((item) => item.y))).toEqual(new Set([25]));
    expect(row.map((item) => item.x)).toEqual([0, 20, 40]);
    expect(row.every((item) => item.w === 20)).toBe(true);
  });

  it('stacks the first two time-series windows under the minimap and leaves the rest', () => {
    const keys = ['timeseries:1', 'timeseries:2', 'timeseries:3'];
    const { timeseries, minimap, controls } = startingLayout(
      serverDefault(),
      'windows',
      [1],
      keys
    ).main;

    expect(Object.keys(timeseries)).toEqual(keys.slice(0, 2));
    const size = { x: minimap.x, w: minimap.w, h: minimap.h };
    expect(timeseries['timeseries:1']).toMatchObject({ ...size, y: 10 });
    expect(timeseries['timeseries:2']).toMatchObject({ ...size, y: 20 });
    expect(controls.y + controls.h).toBe(30);
    expect(startingLayout(serverDefault(), 'single', [], keys).main.main.y).toBe(2);
  });

  it('keeps windows wide enough to read as maps and starts the rest hidden', () => {
    const ids = [1, 2, 3, 4, 5, 6, 7, 8];
    const layout = startingLayout(serverDefault(), 'windows', ids, []);

    expect(Object.keys(layout.windows).map(Number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Object.values(layout.windows).every((item) => item.w === 10)).toBe(true);
    expect(layout.hidden).toEqual([7, 8]);
  });
});
