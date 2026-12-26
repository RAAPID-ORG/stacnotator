import { describe, expect, it } from 'vitest';
import { isEmptyTileResponse, tileWarning } from './render';

describe('failed tiles', () => {
  it('tells a date without a scene from a tile that failed to load', () => {
    const noScene =
      '{"error":{"code":"ResourceNotFound","message":"No assets found for tile 15-1-2"}}';
    expect(isEmptyTileResponse(404, noScene)).toBe(true);
    expect(isEmptyTileResponse(404, 'Not Found')).toBe(false);
    expect(isEmptyTileResponse(503, noScene)).toBe(false);
  });

  it('names both causes when a cell has both', () => {
    expect(tileWarning(0, 0)).toBeUndefined();
    expect(tileWarning(0, 4)).toMatch(/^4 tiles have no scene for these dates/);
    expect(tileWarning(2, 4)).toMatch(/no scene .*; 2 tiles failed to load: hatched/);
  });
});
