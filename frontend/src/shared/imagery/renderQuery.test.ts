import { expect, it } from 'vitest';
import { restampTileUrl } from './renderQuery';

const url = 'https://tiles.test/{z}/{x}/{y}';

it('translates selected bands to MPC asset indices without keeping stale indices', () => {
  const params = {
    assets: ['image'],
    bidx: [4, 3, 2],
    extra_params: { asset_bidx: 'image|1,2,3' },
  };
  const query = new URL(restampTileUrl(url, 'mpc', params)).searchParams;
  expect(query.getAll('asset_bidx')).toEqual(['image|4,3,2']);
  expect(query.has('bidx')).toBe(false);
});

it('counts output bands rather than nested function arguments', () => {
  const expression = 'where(nir>0,(nir-red)/maximum(nir+red,1e-6),0)';
  const query = (expression: string) =>
    new URL(restampTileUrl(url, 'hosted', { expression, rescale: '-1,1', colormap_name: 'rdylgn' }))
      .searchParams;
  expect(query(expression).get('colormap_name')).toBe('rdylgn');
  expect(query(expression).getAll('rescale')).toEqual(['-1,1']);
  expect(query(`${expression};red;green`).getAll('rescale')).toHaveLength(3);
});
