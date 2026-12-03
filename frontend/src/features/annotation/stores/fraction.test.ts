import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabelFraction } from '~/api/client';
import type { TimeSeriesData } from '../campaign/timeseries';
import { useCampaignStore } from './campaign';
import { fractionScope, useFractionStore } from './fraction';
import { useTasksStore } from './tasks';
import { useWorkStore } from './work';

const cacheGet = vi.fn<(...args: unknown[]) => Promise<TimeSeriesData | null>>();
vi.mock('../panels/Timeseries/cache', () => ({
  timeSeriesCache: { get: (...args: unknown[]) => cacheGet(...args) },
}));

const DATES = ['20240101', '20240201', '20240301', '20240401'];
const series = (values: number[]): TimeSeriesData => ({
  1: values.map((v, i) => ({ time: DATES[i], values: v, cloud: 0 })),
});

const STORED: LabelFraction[] = [
  { label_id: 1, fraction: 0.7, probe: { lon: 1, lat: 1 }, distance: 0.1 },
  { label_id: 2, fraction: 0.3, probe: { lon: 2, lat: 2 }, distance: 0.2 },
];

const TASK_A = fractionScope(7, 1);
const TASK_B = fractionScope(7, 2);

function loadCampaign(id = 7) {
  useCampaignStore.setState({
    campaign: {
      id,
      time_series: [{ id: 1, index: { domain_min: -1, domain_max: 1 } }],
    } as never,
    catalog: {} as never,
    workMode: 'tasks',
  });
}

/** A two-label mix with both probes placed, ready to save. */
function draftMix() {
  const store = useFractionStore.getState();
  useWorkStore.getState().setSelectedLabelId(1);
  store.setMixed(true);
  store.chooseLabel(2);
  store.chooseLabel(1);
  store.placeProbe([1, 1]);
  store.chooseLabel(2);
  store.placeProbe([2, 2]);
}

/** Resolves the cache calls by hand, so a test can act while a save is out. */
function deferCache() {
  const pending: Array<() => void> = [];
  cacheGet.mockImplementation(
    (_campaign, _ids, location) =>
      new Promise((resolve) =>
        pending.push(() => {
          const { lon } = location as { lon: number };
          resolve(
            series(lon === 1 ? [1, 1, 1, 1] : lon === 2 ? [0, 0, 0, 0] : [0.7, 0.7, 0.7, 0.7])
          );
        })
      )
  );
  return () => pending.splice(0).forEach((finish) => finish());
}

beforeEach(() => {
  loadCampaign();
  useTasksStore.setState({
    focus: { timeseriesLocation: { lon: 0.5, lat: 0.5 } } as never,
  });
  useFractionStore.getState().reset();
  useFractionStore.getState().bindTask(TASK_A);
});

afterEach(() => {
  cacheGet.mockReset();
  useFractionStore.getState().reset();
});

describe('bindTask', () => {
  it('keeps a draft when the same task is bound again', () => {
    draftMix();
    useWorkStore.getState().setSelectedLabelId(null); // the form reloading its stored label
    useFractionStore.getState().bindTask(TASK_A);

    const s = useFractionStore.getState();
    expect(s.mixed).toBe(true);
    expect(s.labelIds).toEqual([1, 2]);
    expect(Object.keys(s.probes)).toHaveLength(2);
  });

  it('starts blank on another task', () => {
    draftMix();
    useFractionStore.getState().bindTask(TASK_B);

    const s = useFractionStore.getState();
    expect(s.mixed).toBe(false);
    expect(s.labelIds).toEqual([]);
    expect(s.scope).toBe(TASK_B);
  });
});

describe('restore', () => {
  it('loads a stored mix into an untouched draft', () => {
    useFractionStore.getState().restore(STORED, TASK_A);

    const s = useFractionStore.getState();
    expect(s.mixed).toBe(true);
    expect(s.saved?.shares.map((x) => x.fraction)).toEqual([0.7, 0.3]);
    expect(useWorkStore.getState().selectedLabelId).toBe(1);
  });

  it('does not overwrite edits made while the details loaded', () => {
    useFractionStore.getState().setMixed(true);
    useFractionStore.getState().setMixed(false);
    useFractionStore.getState().restore(STORED, TASK_A);

    expect(useFractionStore.getState().mixed).toBe(false);
  });

  it('ignores a breakdown for a task the draft no longer belongs to', () => {
    useFractionStore.getState().restore(STORED, TASK_B);

    expect(useFractionStore.getState().mixed).toBe(false);
  });
});

describe('saveProbes', () => {
  it('records the shares and files the mix under its largest one', async () => {
    const finish = deferCache();
    draftMix();
    const saving = useFractionStore.getState().saveProbes();
    finish();
    await saving;

    const s = useFractionStore.getState();
    expect(s.saved).not.toBeNull();
    expect(useWorkStore.getState().selectedLabelId).toBe(1);
  });

  it('drops a save that finishes after leaving Tasks mode', async () => {
    const finish = deferCache();
    draftMix();
    useWorkStore.getState().setSelectedLabelId(null);
    const saving = useFractionStore.getState().saveProbes();
    useCampaignStore.getState().setWorkMode('explore');
    useWorkStore.getState().setSelectedLabelId(42); // an Explore pick
    finish();
    await saving;

    const s = useFractionStore.getState();
    expect(s.saved).toBeNull();
    expect(s.computing).toBe(false);
    expect(useWorkStore.getState().selectedLabelId).toBe(42);
  });

  it('drops a save that finishes after moving to another task', async () => {
    const finish = deferCache();
    draftMix();
    const saving = useFractionStore.getState().saveProbes();
    useFractionStore.getState().bindTask(TASK_B);
    useWorkStore.getState().setSelectedLabelId(3);
    finish();
    await saving;

    expect(useFractionStore.getState().saved).toBeNull();
    expect(useWorkStore.getState().selectedLabelId).toBe(3);
  });

  it('drops the draft when another campaign loads', () => {
    draftMix();
    loadCampaign(8);

    const s = useFractionStore.getState();
    expect(s.mixed).toBe(false);
    expect(s.scope).toBeNull();
  });
});
