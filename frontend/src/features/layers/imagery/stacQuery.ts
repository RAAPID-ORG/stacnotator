import { sameValue } from '~/shared/utils/equality';
import type { ItemSortOption } from './types';

const SORTBY: Record<ItemSortOption, Array<{ field: string; direction: string }>> = {
  date_desc: [{ field: 'datetime', direction: 'desc' }],
  date_asc: [{ field: 'datetime', direction: 'asc' }],
  cloud_cover_asc: [
    { field: 'eo:cloud_cover', direction: 'asc' },
    { field: 'datetime', direction: 'desc' },
  ],
};

interface AutoQueryOptions {
  maxCloudCover?: number;
  itemSort?: ItemSortOption;
  itemId?: string;
}

/** Sentinel-2 publishes granules that hold no pixels at all, and with no pixels
 *  their cloud cover reads 0, so a cloud-sorted search puts them first. Their
 *  footprint still covers the tile, so a first-valid mosaic stops on them and
 *  draws nothing. Guarded like the cloud filter: an item without the property
 *  stays in. */
const EMPTY_GRANULE_FILTER = {
  op: 'or',
  args: [
    { op: 'isNull', args: [{ property: 's2:nodata_pixel_percentage' }] },
    { op: '<', args: [{ property: 's2:nodata_pixel_percentage' }, 100] },
  ],
};

const publishesEmptyGranules = (stacCollectionId: string) =>
  stacCollectionId.startsWith('sentinel-2');

/** Canonical auto-generated STAC search query, shared by the wizard, the
 *  collection editor, and bulk apply. Cloud filtering must keep items without
 *  an `eo:cloud_cover` property (`isNull OR <=`), otherwise SAR/non-optical
 *  items are silently dropped at ingest and search. */
export const buildStacAutoQuery = (
  stacCollectionId: string,
  options: AutoQueryOptions
): Record<string, unknown> =>
  autoQuery(stacCollectionId, options, publishesEmptyGranules(stacCollectionId));

const autoQuery = (
  stacCollectionId: string,
  { maxCloudCover, itemSort, itemId }: AutoQueryOptions,
  skipEmptyGranules: boolean
): Record<string, unknown> => {
  const cloudCoverFilter =
    maxCloudCover !== undefined && maxCloudCover < 100
      ? [
          {
            op: 'or',
            args: [
              { op: 'isNull', args: [{ property: 'eo:cloud_cover' }] },
              { op: '<=', args: [{ property: 'eo:cloud_cover' }, maxCloudCover] },
            ],
          },
        ]
      : [];

  return {
    collections: [stacCollectionId],
    filter: {
      op: 'and',
      args: [
        {
          op: 'anyinteracts',
          args: [{ property: 'datetime' }, { interval: ['{sliceStart}', '{sliceEnd}'] }],
        },
        ...cloudCoverFilter,
        ...(skipEmptyGranules ? [EMPTY_GRANULE_FILTER] : []),
        // One chosen item rather than everything the slice's dates hold.
        ...(itemId ? [{ op: 'in', args: [{ property: 'id' }, [itemId]] }] : []),
      ],
    },
    'filter-lang': 'cql2-json',
    sortby: SORTBY[itemSort ?? 'date_desc'],
  };
};

/** The one STAC item a query is pinned to (the wizard's single-item pick), if any. */
export const pinnedItemOf = (query: unknown): string | null => {
  const args = (query as { filter?: { args?: unknown[] } } | null)?.filter?.args;
  for (const clause of Array.isArray(args) ? args : []) {
    const { op, args: inner } = (clause ?? {}) as { op?: unknown; args?: unknown[] };
    if (
      op === 'in' &&
      Array.isArray(inner) &&
      sameValue(inner[0], { property: 'id' }) &&
      Array.isArray(inner[1]) &&
      inner[1].length === 1 &&
      typeof inner[1][0] === 'string'
    ) {
      return inner[1][0];
    }
  }
  return null;
};

/** The sort a stored query was built with, if it is one of ours. */
const itemSortOf = (query: unknown): ItemSortOption | undefined => {
  const sortby = (query as { sortby?: unknown } | null)?.sortby;
  return (Object.keys(SORTBY) as ItemSortOption[]).find((sort) => sameValue(SORTBY[sort], sortby));
};

/** The cloud-cover ceiling a stored query filters on, if any. */
export const cloudCoverOf = (node: unknown): number | undefined => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = cloudCoverOf(child);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!node || typeof node !== 'object') return undefined;
  const { op, args } = node as { op?: unknown; args?: unknown };
  if (
    op === '<=' &&
    Array.isArray(args) &&
    sameValue(args[0], { property: 'eo:cloud_cover' }) &&
    typeof args[1] === 'number'
  ) {
    return args[1];
  }
  return cloudCoverOf(Object.values(node));
};

/**
 * A stored query split back into what the editor shows: the sort and cloud ceiling
 * it was built from, and the query itself only when someone wrote it by hand. A query
 * the auto-builder would produce again from those settings is not custom, so editing
 * the settings keeps changing it.
 */
export const readStoredQuery = (
  stacCollectionId: string,
  query: Record<string, unknown> | null | undefined,
  maxCloudCover: number | undefined
): { itemSort?: ItemSortOption; custom?: Record<string, unknown> } => {
  if (!query) return {};
  const itemSort = itemSortOf(query);
  // Queries saved before empty granules were filtered are still ours: the next
  // save rebuilds them with the filter.
  const isAuto = [true, false].some((skip) =>
    sameValue(autoQuery(stacCollectionId, { maxCloudCover, itemSort }, skip), query)
  );
  return { itemSort, custom: isAuto ? undefined : query };
};
