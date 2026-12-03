/**
 * Partial area fractions: how much of a task's pixel each of several labels
 * covers, judged from time series.
 *
 * The annotator places one probe per label on a spot they take to be pure
 * (all crop, all non-crop, ...). Each probe's time series is that label's
 * reference signal. The task point's series is compared with every reference
 * by Euclidean distance over the dates they share, and the closer a reference,
 * the larger its label's share (inverse-distance weighting).
 *
 * With two labels and a pixel that lies between their references, the inverse
 * distance share d2 / (d1 + d2) equals the linear mixing fraction, so the
 * estimate is exact for a true two-way mix and degrades gracefully otherwise.
 */
import type { TimeSeriesData } from '../panels/Timeseries/cache';

/** One colour per chosen label, in the order chosen: the first label is blue,
 *  the second red (crop / non-crop in the typical two-way case). Shared by the
 *  chips, the map markers and the chart lines. */
export const FRACTION_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#ea580c', '#7c3aed', '#0891b2'];
export const fractionColor = (index: number): string =>
  FRACTION_COLORS[index % FRACTION_COLORS.length];

/** Fewer shared dates than this and the distance says little about the mix. */
export const MIN_SHARED_DATES = 3;

export interface SeriesScale {
  id: number;
  /** The index's value range. Distances are divided by it, so an index that
   *  runs to 10 does not drown out one that tops out at 1. */
  domainMin: number;
  domainMax: number;
}

export interface Reference {
  labelId: number;
  data: TimeSeriesData;
}

export interface LabelShare {
  labelId: number;
  /** 0..1, rounded to hundredths; all shares add up to exactly 1. */
  fraction: number;
  /** Root-mean-square distance between the task series and this label's
   *  reference, in units of each index's range. */
  distance: number;
}

export type FractionResult =
  | { ok: true; shares: LabelShare[]; sharedDates: number }
  | { ok: false; reason: 'tooFewReferences' | 'noSharedDates' };

function usableValues(
  data: TimeSeriesData,
  seriesId: number,
  removeCloudy: boolean
): Map<string, number> {
  const values = new Map<string, number>();
  for (const row of data[seriesId] ?? []) {
    if (removeCloudy && row.cloud === 1) continue;
    if (Number.isFinite(row.values)) values.set(row.time, row.values);
  }
  return values;
}

/** Hundredths that add up to exactly 100 (largest remainder), so the shares
 *  shown are the shares stored. */
export function roundShares(weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (w / total) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - floors[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    floors[index] += 1;
    left -= 1;
  }
  return floors.map((hundredths) => hundredths / 100);
}

/**
 * Each label's share of the task pixel from its distance to that label's
 * reference series.
 *
 * Only dates every location has a usable value for count, so the distances are
 * taken over the same dates and compare fairly. A reference the pixel matches
 * exactly takes the whole pixel.
 */
export function computeFractions(
  target: TimeSeriesData,
  references: Reference[],
  series: SeriesScale[],
  { removeCloudy = true }: { removeCloudy?: boolean } = {}
): FractionResult {
  if (references.length < 2) return { ok: false, reason: 'tooFewReferences' };

  const squared = references.map(() => 0);
  let terms = 0;
  let sharedDates = 0;
  for (const scale of series) {
    const range = scale.domainMax - scale.domainMin || 1;
    const own = usableValues(target, scale.id, removeCloudy);
    const others = references.map((ref) => usableValues(ref.data, scale.id, removeCloudy));
    let shared = 0;
    for (const [time, value] of own) {
      if (!others.every((values) => values.has(time))) continue;
      others.forEach((values, k) => {
        squared[k] += ((value - (values.get(time) as number)) / range) ** 2;
      });
      shared += 1;
    }
    terms += shared;
    sharedDates = Math.max(sharedDates, shared);
  }
  if (sharedDates < MIN_SHARED_DATES) return { ok: false, reason: 'noSharedDates' };

  const distances = squared.map((sum) => Math.sqrt(sum / terms));
  const exact = distances.findIndex((d) => d < 1e-9);
  const weights =
    exact >= 0 ? distances.map((_, k) => (k === exact ? 1 : 0)) : distances.map((d) => 1 / d);
  const fractions = roundShares(weights);
  return {
    ok: true,
    sharedDates,
    shares: references.map((ref, k) => ({
      labelId: ref.labelId,
      fraction: fractions[k],
      distance: Number(distances[k].toFixed(6)),
    })),
  };
}

/** The label a mix is filed under: its largest share, the first chosen on a tie. */
export function dominantLabel(shares: LabelShare[]): number | null {
  let best: LabelShare | null = null;
  for (const share of shares) if (!best || share.fraction > best.fraction) best = share;
  return best?.labelId ?? null;
}
