import { describe, it, expect } from 'vitest';
import {
  prepareSeries,
  timeBounds,
  formatDateLabel,
  monthTicks,
  parseSeriesDate,
  axisIdFor,
  seriesAxes,
  setSliceMarker,
  sliceMarkerFor,
} from './chartData';

const row = (time: string, values = 0.5, cloud = 0) => ({ time, values, cloud });

describe('prepareSeries', () => {
  it('resolves simultaneous scenes by quality before filtering, regardless of row order', () => {
    const rows = [
      row('20250115', 0.8),
      row('2025-01-15T01:00:00+01:00', 0.7),
      row('2025-01-15', 0.1, 1),
      row('2025-01-16', 0.2, 1),
    ];
    for (const input of [rows, [...rows].reverse()]) {
      expect(prepareSeries(input, true)).toEqual([
        { x: Date.UTC(2025, 0, 15), y: 0.75, raw: 0.75, cloudy: false },
      ]);
      expect(prepareSeries(input, false).map((p) => p.y)).toEqual([0.75, 0.2]);
    }
  });

  it('preserves a quadratic in elapsed time across irregular, cloud-filtered observations', () => {
    const days = [1, 2, 3, 6, 13, 20, 28];
    const rows = days.map((d) => row(`202501${String(d).padStart(2, '0')}`, d ** 2 / 1000));
    rows.push(row('20250104', -1, 1));
    const samples = prepareSeries(rows.reverse(), true, { window: 5, order: 2 });
    expect(samples).toHaveLength(days.length);
    samples.forEach(({ x, y }, i) => {
      expect(x).toBe(Date.UTC(2025, 0, days[i]));
      expect(y).toBeCloseTo(days[i] ** 2 / 1000, 8);
    });
  });
});

it('covers only plotted lines and gives single observations a one-day axis', () => {
  const line = prepareSeries([row('20250115')], true);
  expect(timeBounds([[], line])).toEqual({
    min: Date.UTC(2025, 0, 14, 12),
    max: Date.UTC(2025, 0, 15, 12),
  });
  expect(timeBounds([line, prepareSeries([row('20250315')], false)])).toEqual({
    min: Date.UTC(2025, 0, 15),
    max: Date.UTC(2025, 2, 15),
  });
  expect(timeBounds([[]])).toBeUndefined();
});

it('uses UTC for naive timestamps and date labels across timezone boundaries', () => {
  expect(parseSeriesDate('2025-01-15T10:30:00')).toBe(Date.UTC(2025, 0, 15, 10, 30));
  expect(formatDateLabel(parseSeriesDate('2025-01-15T23:00:00-07:00'), 'day')).toBe('16 Jan 2025');
});

it('marks the actual slice dates even in observation gaps', () => {
  expect(sliceMarkerFor('2024-03-10', '2024-03-20')).toEqual({
    start: Date.UTC(2024, 2, 10),
    end: Date.UTC(2024, 2, 21) - 1,
  });
  expect(sliceMarkerFor(null, '2024-01-31')).toBeNull();
  expect(sliceMarkerFor('2024-03-10', '2024-03-01')).toBeNull();
});

describe('setSliceMarker', () => {
  it('repaints when the marker moves and stays quiet when it does not', () => {
    let renders = 0;
    const chart = {
      render: () => {
        renders += 1;
      },
    };

    setSliceMarker(chart, { start: 1, end: 2 });
    expect(renders).toBe(1);

    setSliceMarker(chart, { start: 1, end: 2 });
    expect(renders).toBe(1);

    setSliceMarker(chart, { start: 3, end: 3 });
    expect(renders).toBe(2);

    setSliceMarker(chart, null);
    expect(renders).toBe(3);
  });
});

it('places calendar ticks in months without observations', () => {
  const ticks = monthTicks(Date.UTC(2024, 0, 20), Date.UTC(2024, 2, 12));
  expect(ticks).toEqual([Date.UTC(2024, 0, 20), Date.UTC(2024, 1, 1), Date.UTC(2024, 2, 1)]);
  expect(ticks.map((t) => formatDateLabel(t))).toEqual(["Jan '24", "Feb '24", "Mar '24"]);
});

describe('seriesAxes', () => {
  const index = (key: string, min: number, max: number, lines: number[] = []) => ({
    key,
    label: key,
    formula: '',
    domain_min: min,
    domain_max: max,
    reference_lines: lines,
  });

  const NDVI = index('NDVI', -0.2, 1, [0.25, 0.75]);
  const EVI2 = index('EVI2', -0.2, 1, [0.25, 0.75]);
  const GCVI = index('GCVI', 0, 10, [2, 6]);
  const MNDWI = index('MNDWI', -1, 1, [0]);
  const TCW = index('TCW', -0.5, 0.2, [0]);

  it('uses the index domain rather than a fixed 0-1 axis', () => {
    expect(seriesAxes([GCVI])).toEqual([
      { id: 'y', position: 'left', min: 0, max: 10, indexKeys: ['GCVI'], referenceLines: [2, 6] },
    ]);
  });

  it('keeps indices that share a range on one axis', () => {
    const axes = seriesAxes([NDVI, EVI2]);
    expect(axes).toHaveLength(1);
    expect(axes[0].indexKeys).toEqual(['NDVI', 'EVI2']);
  });

  it('gives a differently scaled index its own axis on the right', () => {
    // Squeezing NDVI onto a 0-10 axis would flatten it into a line.
    const axes = seriesAxes([NDVI, GCVI]);
    expect(axes.map((a) => [a.id, a.position, a.indexKeys])).toEqual([
      ['y', 'left', ['NDVI']],
      ['y2', 'right', ['GCVI']],
    ]);
    expect([axes[0].min, axes[0].max]).toEqual([-0.2, 1]);
    expect([axes[1].min, axes[1].max]).toEqual([0, 10]);
  });

  it('keeps the first series on the left whichever scale it has', () => {
    const axes = seriesAxes([GCVI, NDVI]);
    expect(axes[0].indexKeys).toEqual(['GCVI']);
    expect(axes[1].indexKeys).toEqual(['NDVI']);
  });

  it('splits more than two ranges at the biggest jump in scale', () => {
    // TCW, NDVI and MNDWI all sit within a couple of units; GCVI is the outlier,
    // so it is the only one moved across rather than an arbitrary pair.
    const axes = seriesAxes([NDVI, TCW, GCVI, MNDWI]);
    expect(axes).toHaveLength(2);
    expect(axes[0].indexKeys.sort()).toEqual(['MNDWI', 'NDVI', 'TCW']);
    expect(axes[1].indexKeys).toEqual(['GCVI']);
    expect([axes[0].min, axes[0].max]).toEqual([-1, 1]);
  });

  it('drops reference lines from an axis carrying more than one index', () => {
    // A threshold that means "water" for MNDWI means nothing against NDVI.
    expect(seriesAxes([NDVI, MNDWI])[0].referenceLines).toEqual([]);
  });

  it('keeps the reference lines when several series plot the same index', () => {
    expect(seriesAxes([NDVI, NDVI])[0].referenceLines).toEqual([0.25, 0.75]);
  });

  it('falls back to a single fixed axis when no index is recognised', () => {
    expect(seriesAxes([null, undefined])).toEqual([
      { id: 'y', position: 'left', min: 0, max: 1, indexKeys: [], referenceLines: [] },
    ]);
  });
});

describe('axisIdFor', () => {
  const index = (key: string, min: number, max: number) => ({
    key,
    label: key,
    formula: '',
    domain_min: min,
    domain_max: max,
    reference_lines: [],
  });

  it('sends each series to the axis carrying its index', () => {
    const ndvi = index('NDVI', -0.2, 1);
    const gcvi = index('GCVI', 0, 10);
    const axes = seriesAxes([ndvi, gcvi]);
    expect(axisIdFor(axes, ndvi)).toBe('y');
    expect(axisIdFor(axes, gcvi)).toBe('y2');
  });

  it('keeps two custom indices of one name apart by their ranges', () => {
    const narrow = index('CIre', 0, 1);
    const wide = index('CIre', 0, 10);
    const axes = seriesAxes([narrow, wide]);
    expect(axisIdFor(axes, narrow)).toBe('y');
    expect(axisIdFor(axes, wide)).toBe('y2');
  });

  it('puts an unrecognised series on the left axis', () => {
    expect(axisIdFor(seriesAxes([index('NDVI', -0.2, 1)]), null)).toBe('y');
  });
});
