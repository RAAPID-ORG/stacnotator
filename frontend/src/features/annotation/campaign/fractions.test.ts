import { describe, expect, it } from 'vitest';
import { computeFractions, dominantLabel, roundShares, type SeriesScale } from './fractions';
import type { TimeSeriesData } from '../panels/Timeseries/cache';

const DATES = ['20240101', '20240201', '20240301', '20240401', '20240501'];
const NDVI: SeriesScale = { id: 1, domainMin: -1, domainMax: 1 };

function series(values: number[], cloudy: number[] = []): TimeSeriesData {
  return {
    1: values.map((v, i) => ({ time: DATES[i], values: v, cloud: cloudy.includes(i) ? 1 : 0 })),
  };
}

const crop = series([0.2, 0.4, 0.8, 0.9, 0.5]);
const nonCrop = series([0.1, 0.1, 0.1, 0.1, 0.1]);

describe('computeFractions', () => {
  it('recovers a linear two-way mix', () => {
    // 70% crop, 30% non-crop.
    const mix = series([0.2, 0.4, 0.8, 0.9, 0.5].map((c) => 0.7 * c + 0.3 * 0.1));
    const result = computeFractions(
      mix,
      [
        { labelId: 10, data: crop },
        { labelId: 20, data: nonCrop },
      ],
      [NDVI]
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.shares.map((s) => s.fraction)).toEqual([0.7, 0.3]);
    expect(result.sharedDates).toBe(5);
    expect(dominantLabel(result.shares)).toBe(10);
  });

  it('gives the whole pixel to a reference it matches exactly', () => {
    const result = computeFractions(
      crop,
      [
        { labelId: 10, data: crop },
        { labelId: 20, data: nonCrop },
      ],
      [NDVI]
    );
    expect(result.ok && result.shares.map((s) => s.fraction)).toEqual([1, 0]);
  });

  it('only compares dates every location has, dropping cloudy ones', () => {
    const cloudyTarget = series([0.2, 0.4, 0.8, 0.9, 0.5], [0, 1, 2]);
    const result = computeFractions(
      cloudyTarget,
      [
        { labelId: 10, data: crop },
        { labelId: 20, data: nonCrop },
      ],
      [NDVI]
    );
    expect(result).toEqual({ ok: false, reason: 'noSharedDates' });
  });

  it('needs at least two references', () => {
    expect(computeFractions(crop, [{ labelId: 10, data: crop }], [NDVI])).toEqual({
      ok: false,
      reason: 'tooFewReferences',
    });
  });

  it('scales each index by its range so wide indices do not dominate', () => {
    const gcvi: SeriesScale = { id: 2, domainMin: 0, domainMax: 10 };
    const withGcvi = (ndvi: number[], g: number[]): TimeSeriesData => ({
      ...series(ndvi),
      2: g.map((v, i) => ({ time: DATES[i], values: v, cloud: 0 })),
    });
    const a = withGcvi([0, 0, 0, 0, 0], [0, 0, 0, 0, 0]);
    const b = withGcvi([1, 1, 1, 1, 1], [10, 10, 10, 10, 10]);
    const half = withGcvi([0.5, 0.5, 0.5, 0.5, 0.5], [5, 5, 5, 5, 5]);
    const result = computeFractions(
      half,
      [
        { labelId: 1, data: a },
        { labelId: 2, data: b },
      ],
      [NDVI, gcvi]
    );
    expect(result.ok && result.shares.map((s) => s.fraction)).toEqual([0.5, 0.5]);
  });
});

describe('roundShares', () => {
  it('adds up to exactly one', () => {
    const shares = roundShares([1, 1, 1]);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(shares).toEqual([0.34, 0.33, 0.33]);
  });
});
