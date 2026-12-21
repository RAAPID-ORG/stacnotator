import type { ChartType, Plugin } from 'chart.js';
import type { SpectralIndexOut } from '~/api/client';
import i18n from '~/shared/i18n';
import type { SmoothingOptions } from '../../stores/prefs';
import type { TimeSeriesRow } from './cache';
import { savitzkyGolay } from './smoothing';

declare module 'chart.js' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- required to match chart.js' own signature
  interface PluginOptionsByType<TType extends ChartType> {
    referenceLines?: { values: number[]; axisId: string };
  }
}

export const DAY = 86_400_000;

export function parseSeriesDate(date: string): number {
  if (/^\d{8}$/.test(date))
    return Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`);
  // Earth Engine timestamps arrive as timezone-naive UTC datetimes.
  return Date.parse(/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(date) ? `${date}Z` : date);
}

export function prepareSeries(
  rows: TimeSeriesRow[],
  removeCloudy: boolean,
  smoothing?: SmoothingOptions
) {
  const samples = rows
    .filter((row) => !removeCloudy || row.cloud !== 1)
    .map(({ time, values, cloud }) => ({
      x: parseSeriesDate(time),
      y: values,
      raw: values,
      cloudy: cloud === 1,
    }))
    .filter(({ x, raw }) => Number.isFinite(x) && Number.isFinite(raw))
    .sort((a, b) => a.x - b.x);
  if (!smoothing) return samples;
  const shown = savitzkyGolay(
    samples.map((s) => s.raw),
    smoothing.window,
    smoothing.order,
    samples.map((s) => s.x)
  );
  return samples.map((sample, i) => ({ ...sample, y: shown[i]! }));
}

export function timeBounds(lines: { x: number }[][]) {
  const populated = lines.filter((line) => line.length);
  if (!populated.length) return undefined;
  const min = Math.min(...populated.map((line) => line[0].x));
  const max = Math.max(...populated.map((line) => line[line.length - 1].x));
  return min === max ? { min: min - DAY / 2, max: max + DAY / 2 } : { min, max };
}

export function monthTicks(min: number, max: number) {
  const ticks = [min];
  const month = new Date(min);
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  month.setUTCMonth(month.getUTCMonth() + 1);
  for (; month.getTime() <= max; month.setUTCMonth(month.getUTCMonth() + 1)) {
    ticks.push(month.getTime());
  }
  return ticks;
}

export function formatDateLabel(time: number, detail: 'month' | 'day' | 'time' = 'month') {
  const date = new Date(time);
  const month = new Intl.DateTimeFormat(i18n.resolvedLanguage ?? 'en', {
    month: 'short',
    timeZone: 'UTC',
  }).format(date);
  if (detail === 'time') return `${date.getUTCDate()} ${month} ${date.toISOString().slice(11, 16)}`;
  if (detail === 'day') return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}`;
  return `${month} '${String(date.getUTCFullYear()).slice(2)}`;
}

/** Label interval (in months) based on total months covered: fewer months
 *  shown per label as the range grows, so the x-axis doesn't overcrowd. */
export function calculateLabelInterval(totalMonths: number): number {
  if (totalMonths <= 6) return 1;
  if (totalMonths <= 12) return 2;
  if (totalMonths <= 18) return 3;
  if (totalMonths <= 24) return 4;
  if (totalMonths <= 36) return 6;
  return 12;
}

export interface SliceMarker {
  start: number;
  end: number;
}

export function sliceMarkerFor(
  startDate: string | null | undefined,
  endDate: string | null | undefined
): SliceMarker | null {
  if (!startDate || !endDate) return null;
  const start = parseSeriesDate(startDate);
  const end = parseSeriesDate(endDate);
  if (!(end >= start)) return null;
  return { start, end: /^\d{4}-?\d{2}-?\d{2}$/.test(endDate) ? end + DAY - 1 : end };
}

const markerByChart = new WeakMap<object, SliceMarker>();

/** All of chart.js a marker move needs: repaint the elements already there. */
interface Repaintable {
  render: () => void;
}

/** Moves the marker on a live chart. The marker is plugin state rather than
 *  chart data, so a move repaints the existing elements instead of running an
 *  update pass over every dataset. */
export function setSliceMarker(chart: Repaintable, marker: SliceMarker | null): void {
  const current = markerByChart.get(chart) ?? null;
  if (current?.start === marker?.start && current?.end === marker?.end) return;
  if (marker) markerByChart.set(chart, marker);
  else markerByChart.delete(chart);
  chart.render();
}

/** Subtle band + edge lines behind the chart data, showing which x-axis
 *  range corresponds to the slice currently shown on the map. */
export const sliceMarkerPlugin: Plugin<'line'> = {
  id: 'sliceMarker',
  afterDatasetsDraw(chart) {
    const marker = markerByChart.get(chart);
    if (!marker) return;
    const xScale = chart.scales.x;
    if (!xScale) return;
    const { ctx, chartArea } = chart;
    if (!chartArea) return;

    if (marker.end < xScale.min || marker.start > xScale.max) return;
    const halfStep = marker.start === marker.end ? 2 : 0;
    const xLeft = xScale.getPixelForValue(marker.start) - halfStep;
    const xRight = xScale.getPixelForValue(marker.end) + halfStep;
    const left = Math.max(chartArea.left, Math.min(xLeft, xRight));
    const right = Math.min(chartArea.right, Math.max(xLeft, xRight));
    if (right <= chartArea.left || left >= chartArea.right) return;

    ctx.save();
    ctx.fillStyle = 'rgba(245, 158, 11, 0.10)'; // amber tint
    ctx.fillRect(left, chartArea.top, right - left, chartArea.bottom - chartArea.top);

    ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(Math.round(left) + 0.5, chartArea.top);
    ctx.lineTo(Math.round(left) + 0.5, chartArea.bottom);
    if (right - left > 1) {
      ctx.moveTo(Math.round(right) + 0.5, chartArea.top);
      ctx.lineTo(Math.round(right) + 0.5, chartArea.bottom);
    }
    ctx.stroke();
    ctx.restore();
  },
};

export interface ChartAxis {
  /** chart.js scale id; datasets point at it through `yAxisID`. */
  id: 'y' | 'y2';
  position: 'left' | 'right';
  min: number;
  max: number;
  /** The indices this axis carries, for its title. */
  indexKeys: string[];
  referenceLines: number[];
}

const FALLBACK_AXIS: ChartAxis = {
  id: 'y',
  position: 'left',
  min: 0,
  max: 1,
  indexKeys: [],
  referenceLines: [],
};

function axisOver(
  id: ChartAxis['id'],
  position: ChartAxis['position'],
  members: SpectralIndexOut[]
): ChartAxis {
  const indexKeys = Array.from(new Set(members.map((index) => index.key)));
  return {
    id,
    position,
    min: Math.min(...members.map((index) => index.domain_min)),
    max: Math.max(...members.map((index) => index.domain_max)),
    indexKeys,
    // A threshold that means "water" for MNDWI means nothing against NDVI, so
    // the lines only survive while the axis carries a single index.
    referenceLines: indexKeys.length === 1 ? members[0].reference_lines : [],
  };
}

/** How far apart two ranges must be before a second axis is worth its clutter.
 *  NDVI and MNDWI differ but read fine together; GCVI against either does not. */
const SEPARATE_AXIS_RATIO = 3;

/** The y-axes a chart of these series needs, at most two.
 *
 *  One window can hold indices that do not share a range - NDVI tops out at 1
 *  while GCVI runs to 10 - and squeezing those onto one axis flattens the
 *  smaller one into a flat line. A second axis is only worth the clutter when
 *  the ranges really are of different size, so indices within
 *  `SEPARATE_AXIS_RATIO` of each other stay together.
 *
 *  There is nowhere to put a third scale, which is the common case once a
 *  window holds several indices. Rather than pick two arbitrarily, the ranges
 *  are sorted by size and split at their largest jump: indices of similar scale
 *  stay grouped and only the genuine outlier moves across, with each axis
 *  spanning everything assigned to it. The chart's first series keeps the
 *  left-hand axis. Series whose index the client does not recognise fall back
 *  to a single fixed 0-1 axis. */
export function seriesAxes(indices: (SpectralIndexOut | null | undefined)[]): ChartAxis[] {
  const known = indices.filter((index): index is SpectralIndexOut => !!index);
  if (known.length === 0) return [FALLBACK_AXIS];

  const byDomain = new Map<string, SpectralIndexOut[]>();
  for (const index of known) {
    const domain = `${index.domain_min}:${index.domain_max}`;
    byDomain.set(domain, [...(byDomain.get(domain) ?? []), index]);
  }

  const domains = Array.from(byDomain.values());
  const span = (group: SpectralIndexOut[]) => group[0].domain_max - group[0].domain_min;
  const bySpan = [...domains].sort((a, b) => span(a) - span(b));

  const widest = span(bySpan[bySpan.length - 1]);
  const narrowest = span(bySpan[0]);
  if (widest / narrowest <= SEPARATE_AXIS_RATIO) return [axisOver('y', 'left', known)];

  // Split where the ranges grow the most, comparing by ratio so the break lands
  // on the change in magnitude rather than on the largest absolute range.
  let splitAt = 1;
  let widestJump = -Infinity;
  for (let i = 1; i < bySpan.length; i++) {
    const jump = span(bySpan[i]) / span(bySpan[i - 1]);
    if (jump > widestJump) {
      widestJump = jump;
      splitAt = i;
    }
  }

  let [near, far] = [bySpan.slice(0, splitAt).flat(), bySpan.slice(splitAt).flat()];
  if (!near.includes(known[0])) [near, far] = [far, near];
  return [axisOver('y', 'left', near), axisOver('y2', 'right', far)];
}

/** Which axis a series belongs on; the left one for anything unrecognised. Two
 *  custom indices may share a name with different ranges, so the narrowest axis
 *  that carries the name and spans the range wins. */
export function axisIdFor(
  axes: ChartAxis[],
  index: SpectralIndexOut | null | undefined
): 'y' | 'y2' {
  const fits = axes.filter(
    (axis) =>
      !!index &&
      axis.indexKeys.includes(index.key) &&
      axis.min <= index.domain_min &&
      index.domain_max <= axis.max
  );
  fits.sort((a, b) => a.max - a.min - (b.max - b.min));
  return fits[0]?.id ?? axes[0].id;
}

/** Muted horizontal lines at the values an index calls out, styled to match the
 *  y-axis gridlines. The values come from the chart's own options, so each
 *  chart marks the thresholds that mean something for what it plots. */
export const referenceLinePlugin: Plugin<'line'> = {
  id: 'referenceLines',
  defaults: { values: [] as number[], axisId: 'y' },
  beforeDatasetsDraw(chart, _args, options: { values?: number[]; axisId?: string }) {
    const values = options?.values ?? [];
    const yScale = chart.scales[options?.axisId ?? 'y'];
    if (values.length === 0 || !yScale) return;
    const { ctx, chartArea } = chart;
    if (!chartArea) return;

    ctx.save();
    ctx.strokeStyle = '#e5e5e5';
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const value of values) {
      const y = yScale.getPixelForValue(value);
      if (y < chartArea.top || y > chartArea.bottom) continue;
      const snapped = Math.round(y) + 0.5;
      ctx.moveTo(chartArea.left, snapped);
      ctx.lineTo(chartArea.right, snapped);
    }
    ctx.stroke();
    ctx.restore();
  },
};

/** Where the plot sits inside its canvas and the span of time across it: what
 *  turns a pointer position into a moment and a moment back into a position,
 *  for anything laid over the chart. */
export interface ChartFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  min: number;
  max: number;
}

interface Framed {
  chartArea: { left: number; top: number; width: number; height: number };
  scales: { x?: { min: number; max: number } };
}

export function frameOf(chart: Framed): ChartFrame | null {
  const { chartArea, scales } = chart;
  if (!scales.x || !chartArea || !(scales.x.max > scales.x.min)) return null;
  const { left, top, width, height } = chartArea;
  return { left, top, width, height, min: scales.x.min, max: scales.x.max };
}

export const sameFrame = (a: ChartFrame | null, b: ChartFrame | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    (Object.keys(a) as (keyof ChartFrame)[]).every((k) => a[k] === b[k]));

/** `x` and the result are measured from the plot's left edge. */
export const timeAtX = (frame: ChartFrame, x: number): number =>
  frame.min + (Math.min(Math.max(x, 0), frame.width) / frame.width) * (frame.max - frame.min);

export const xAtTime = (frame: ChartFrame, time: number): number =>
  ((time - frame.min) / (frame.max - frame.min)) * frame.width;
