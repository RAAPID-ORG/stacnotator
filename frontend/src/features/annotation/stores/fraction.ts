/**
 * The partial area fraction tool's state for the current task.
 *
 * One label chosen is an ordinary answer: the whole pixel is that label. Two
 * or more make the pixel a mix. Each chosen label then needs a probe on a spot
 * the annotator takes to be pure for it; once every label has one, saving the
 * probes compares the task point's time series with each probe's and records
 * the share of the pixel each label covers (see campaign/fractions.ts).
 */
import { create } from 'zustand';
import type { LabelFraction } from '~/api/client';
import type { LonLat } from '~/shared/map/types';
import { extractErrorMessage } from '~/shared/utils/errorHandler';
import { computeFractions, dominantLabel, type LabelShare } from '../campaign/fractions';
import { timeSeriesCache } from '../panels/Timeseries/cache';
import { campaignState } from './campaign';
import { usePrefsStore } from './prefs';
import { useTasksStore } from './tasks';
import { useWorkStore } from './work';

export interface FractionSaved {
  shares: LabelShare[];
  sharedDates: number | null;
}

/** Why the probes could not be saved: a known reason the panel words itself,
 *  or a request's own message. */
export type FractionError =
  | { key: 'noTimeseries' | 'noSharedDates' | 'tooFewReferences' }
  | { message: string };

interface FractionState {
  /** Several labels may be chosen; off, the label grid picks one as always. */
  mixed: boolean;
  /** Chosen labels in the order chosen, which is also their colour order. */
  labelIds: number[];
  /** The label whose probe the next map click places. */
  activeLabelId: number | null;
  probes: Record<number, LonLat>;
  /** Set once the probes are saved: they are locked and the shares are what
   *  gets submitted. */
  saved: FractionSaved | null;
  computing: boolean;
  error: FractionError | null;

  setMixed: (mixed: boolean) => void;
  /** Choose a label (making it the active one), or make a chosen one active. */
  chooseLabel: (labelId: number) => void;
  dropLabel: (labelId: number) => void;
  placeProbe: (at: LonLat) => void;
  saveProbes: () => Promise<void>;
  /** Unlock the probes to move them again; the shares go with the lock. */
  editProbes: () => void;
  reset: () => void;
  /** Load a stored breakdown, so reopening a task shows what was submitted. */
  restore: (stored: LabelFraction[] | null | undefined) => void;
}

const EMPTY = {
  mixed: false,
  labelIds: [] as number[],
  activeLabelId: null as number | null,
  probes: {} as Record<number, LonLat>,
  saved: null as FractionSaved | null,
  computing: false,
  error: null as FractionError | null,
};

/** Keeps the label the rest of the page reads - the Submit button's readiness,
 *  the label hint - in step: a single chosen label is just that label, a
 *  saved mix is filed under its largest share, an unsaved mix has none yet. */
function syncSelectedLabel(state: Pick<FractionState, 'mixed' | 'labelIds' | 'saved'>) {
  if (!state.mixed) return;
  const label =
    state.labelIds.length === 1
      ? state.labelIds[0]
      : state.saved
        ? dominantLabel(state.saved.shares)
        : null;
  useWorkStore.getState().setSelectedLabelId(label);
}

/** Every request the save makes is checked against this, so a save that
 *  finishes after the user moved on is dropped rather than applied. */
let saveToken = 0;

export const useFractionStore = create<FractionState>()((set, get) => {
  const update = (patch: Partial<FractionState>) => {
    set(patch);
    syncSelectedLabel(get());
  };

  return {
    ...EMPTY,

    setMixed: (mixed) => {
      saveToken += 1;
      if (!mixed) {
        // Back to a single label: keep the first chosen one selected.
        const first = get().labelIds[0] ?? useWorkStore.getState().selectedLabelId;
        set({ ...EMPTY });
        useWorkStore.getState().setSelectedLabelId(first ?? null);
        return;
      }
      const current = useWorkStore.getState().selectedLabelId;
      update({
        ...EMPTY,
        mixed: true,
        labelIds: current === null ? [] : [current],
        activeLabelId: current,
      });
    },

    chooseLabel: (labelId) => {
      const s = get();
      if (s.saved || s.computing) return;
      if (s.labelIds.includes(labelId)) {
        set({ activeLabelId: labelId });
        return;
      }
      update({ labelIds: [...s.labelIds, labelId], activeLabelId: labelId, error: null });
    },

    dropLabel: (labelId) => {
      const s = get();
      if (s.saved || s.computing) return;
      const labelIds = s.labelIds.filter((id) => id !== labelId);
      const probes = { ...s.probes };
      delete probes[labelId];
      update({
        labelIds,
        probes,
        activeLabelId: s.activeLabelId === labelId ? (labelIds.at(-1) ?? null) : s.activeLabelId,
        error: null,
      });
    },

    placeProbe: (at) => {
      const s = get();
      if (s.saved || s.computing || s.activeLabelId === null) return;
      const probes = { ...s.probes, [s.activeLabelId]: at };
      // Walk on to the next label still without a probe, so placing a pair is
      // two clicks rather than click, pick, click.
      const next = s.labelIds.find((id) => !probes[id]) ?? s.activeLabelId;
      set({ probes, activeLabelId: next, error: null });
    },

    saveProbes: async () => {
      const s = get();
      if (s.saved || s.computing || s.labelIds.length < 2) return;
      if (s.labelIds.some((id) => !s.probes[id])) return;
      const location = useTasksStore.getState().focus?.timeseriesLocation;
      const { campaign } = campaignState();
      const series = campaign.time_series;
      if (!location || series.length === 0) {
        set({ error: { key: 'noTimeseries' } });
        return;
      }

      const token = ++saveToken;
      set({ computing: true, error: null });
      try {
        const ids = series.map((ts) => ts.id);
        const [target, ...references] = await Promise.all([
          timeSeriesCache.get(campaign.id, ids, location),
          ...s.labelIds.map((id) => {
            const [lon, lat] = s.probes[id];
            return timeSeriesCache.get(campaign.id, ids, { lon, lat });
          }),
        ]);
        if (token !== saveToken) return;
        if (!target || references.some((r) => !r)) {
          update({ computing: false, error: { key: 'noTimeseries' } });
          return;
        }
        const result = computeFractions(
          target,
          s.labelIds.map((labelId, k) => ({ labelId, data: references[k]! })),
          series.map((ts) => ({
            id: ts.id,
            domainMin: ts.index.domain_min,
            domainMax: ts.index.domain_max,
          })),
          { removeCloudy: usePrefsStore.getState().timeseriesChart.removeCloudy }
        );
        if (!result.ok) {
          update({ computing: false, error: { key: result.reason } });
          return;
        }
        update({
          computing: false,
          saved: { shares: result.shares, sharedDates: result.sharedDates },
          activeLabelId: null,
        });
      } catch (error) {
        if (token === saveToken) {
          update({ computing: false, error: { message: extractErrorMessage(error) } });
        }
      }
    },

    editProbes: () => {
      saveToken += 1;
      const s = get();
      update({ saved: null, computing: false, activeLabelId: s.labelIds[0] ?? null });
    },

    reset: () => {
      saveToken += 1;
      set({ ...EMPTY });
    },

    restore: (stored) => {
      saveToken += 1;
      if (!stored || stored.length < 2) {
        set({ ...EMPTY });
        return;
      }
      update({
        ...EMPTY,
        mixed: true,
        labelIds: stored.map((f) => f.label_id),
        probes: Object.fromEntries(stored.map((f) => [f.label_id, [f.probe.lon, f.probe.lat]])),
        saved: {
          shares: stored.map((f) => ({
            labelId: f.label_id,
            fraction: f.fraction,
            distance: f.distance ?? 0,
          })),
          sharedDates: null,
        },
      });
    },
  };
});

/** What a submit sends for the current task: the saved breakdown of a mix,
 *  nothing for a single label. `blocked` when a mix is chosen but its probes
 *  are not saved yet - submitting then would quietly drop the mix. */
export function fractionsForSubmit():
  | { kind: 'single' }
  | { kind: 'blocked' }
  | { kind: 'mix'; labelId: number; fractions: LabelFraction[] } {
  const s = useFractionStore.getState();
  if (!s.mixed || s.labelIds.length < 2) return { kind: 'single' };
  if (!s.saved) return { kind: 'blocked' };
  const labelId = dominantLabel(s.saved.shares);
  if (labelId === null) return { kind: 'blocked' };
  return {
    kind: 'mix',
    labelId,
    fractions: s.saved.shares.map((share) => {
      const [lon, lat] = s.probes[share.labelId];
      return {
        label_id: share.labelId,
        fraction: share.fraction,
        probe: { lon, lat },
        distance: share.distance,
      };
    }),
  };
}

/** Whether a plain map click places a fraction probe rather than doing what
 *  the active tool would. */
export function fractionPlacingProbe(): boolean {
  const s = useFractionStore.getState();
  return s.mixed && !s.saved && !s.computing && s.activeLabelId !== null;
}
