import { describe, it, expect } from 'vitest';
import {
  gradientFor,
  formatTick,
  formatRange,
  nextCategoricalColor,
  CATEGORICAL_PALETTE,
} from './colormaps';

describe('gradientFor', () => {
  it('viridis gradient contains first and last stops', () => {
    const g = gradientFor('viridis');
    expect(g).toMatch(/^linear-gradient\(to right/);
    expect(g).toContain('#440154');
    expect(g).toContain('#fde725');
  });

  it('is case-insensitive', () => {
    expect(gradientFor('Viridis')).toBe(gradientFor('viridis'));
    expect(gradientFor('PLASMA')).toBe(gradientFor('plasma'));
  });

  it.each([
    ['spectral', '#9e0142', '#5e4fa2'],
    ['blues', '#f7fbff', '#08306b'],
    ['ylgnbu', '#ffffd9', '#081d58'],
    ['coolwarm', '#3a4cc0', '#b30326'],
  ])('shows %s in the same direction as the raster', (name, low, high) => {
    expect(gradientFor(name)).toMatch(new RegExp(`${low}.*${high}`));
  });

  it('does not invent a grayscale ramp for an unknown palette', () => {
    expect(gradientFor('unknown_colormap_xyz')).toBeUndefined();
  });

  it('empty string falls back to grayscale', () => {
    const g = gradientFor('');
    expect(g).toContain('#000000');
    expect(g).toContain('#ffffff');
  });
});

describe('formatTick', () => {
  it('distinguishes narrow legend ranges around zero and at a nonzero offset', () => {
    expect(formatRange(0.001, 0.004)).toEqual(['0.001', '0.004']);
    expect(formatRange(1.001, 1.004)).toEqual(['1.001', '1.004']);
  });

  it('integer stays integer', () => {
    expect(formatTick(0)).toBe('0');
    expect(formatTick(1)).toBe('1');
    expect(formatTick(-5)).toBe('-5');
    expect(formatTick(100)).toBe('100');
  });

  it('0.5 rounds to one decimal', () => {
    expect(formatTick(0.5)).toBe('0.5');
  });

  it('truncates to 2 decimal places', () => {
    expect(formatTick(1.23456)).toBe('1.23');
  });

  it('trailing zeros stripped', () => {
    expect(formatTick(1.1)).toBe('1.1');
  });
});

describe('nextCategoricalColor', () => {
  it('picks the first palette colour when nothing is used', () => {
    expect(nextCategoricalColor([])).toBe(CATEGORICAL_PALETTE[0]);
  });

  it('skips colours already in use', () => {
    expect(nextCategoricalColor([CATEGORICAL_PALETTE[0]])).toBe(CATEGORICAL_PALETTE[1]);
    expect(nextCategoricalColor([CATEGORICAL_PALETTE[0], CATEGORICAL_PALETTE[1]])).toBe(
      CATEGORICAL_PALETTE[2]
    );
  });

  it('cycles once every palette colour is taken', () => {
    const all = [...CATEGORICAL_PALETTE];
    expect(nextCategoricalColor(all)).toBe(CATEGORICAL_PALETTE[0]);
  });
});
