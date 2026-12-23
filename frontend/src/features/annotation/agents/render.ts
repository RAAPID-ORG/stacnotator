import {
  Chart,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Title,
} from 'chart.js';
import OlMap from 'ol/Map';
import View from 'ol/View';
import GeoJSONFormat from 'ol/format/GeoJSON';
import WKT from 'ol/format/WKT';
import type BaseLayer from 'ol/layer/Base';
import TileLayer from 'ol/layer/Tile';
import { intersects } from 'ol/extent';
import { fromLonLat } from 'ol/proj';
import type ImageTile from 'ol/ImageTile';
import type Tile from 'ol/Tile';
import type UrlTile from 'ol/source/UrlTile';
import type TileSource from 'ol/source/Tile';
import type { TileSourceEvent } from 'ol/source/Tile';
import TileState from 'ol/TileState';
import type { CampaignOutFull } from '~/api/client';
import { basemapLayer } from '~/shared/imagery/layerSpecs';
import { campaignBasemapProxyBase } from '~/shared/imagery/tileUrls';
import { extractErrorMessage } from '~/shared/utils/errorHandler';
import { createLayer, destroyLayer } from '~/shared/map/layers';
import { tileRetryPending } from '~/shared/map/tileLoading';
import type { LayerSpec } from '~/shared/map/types';
import type { ImageryCatalog } from '../campaign/imagery';
import { wktToGeometry } from '../campaign/annotation';
import { geometryLocation } from '../timeseriesLocation';
import { sceneSourceOf } from '../campaign/scenes';
import { sliceRaster } from '../campaign/tileUrls';
import { probeColor } from '../map/compose';
import {
  prepareSeries,
  parseSeriesDate,
  timeBounds,
  formatDateLabel,
  monthTicks,
  calculateLabelInterval,
} from '../panels/Timeseries/chartData';
import { timeSeriesCache } from '../panels/Timeseries/cache';
import { DEFAULT_TIMESERIES_CHART } from '../stores/prefs';
import { metersPerPixel, packView, type CellRect } from './pack';
import { lonLatToPixel } from './probe';
import { withTaskScenes, type TaskScenes } from './scenes';
import {
  DEFAULT_COLUMNS,
  DEFAULT_ZOOM,
  fitCellPx,
  shortDateRange,
  viewCenter,
  type AgentTask,
  type ImageLimits,
  type ViewCenter,
  type ViewCell,
  type ViewSpec,
} from './view';

Chart.register(LineController, LineElement, PointElement, LinearScale, Legend, Title);

const MAP_TIMEOUT_MS = 30_000;
// OpenLayers schedules frames with requestAnimationFrame, which a background tab never
// runs. Rendering on a timer keeps a page in a hidden tab drawing, only slower.
const RENDER_PUMP_MS = 200;
/** Pure red, the colour agents are told marks the task. */
const FOCUS_COLOR = '#ff0000';
const FOCUS_LINE_PX = 2;
/** Below this an extent box is unreadable, so the point gets a crosshair instead. */
const MIN_BOX_PX = 6;
const CROSSHAIR_ARM_PX = 10;
/** Anything this bright in every channel is cloud, haze, snow or glare. */
const BRIGHT_CHANNEL_MIN = 200;
const JPEG_QUALITY = 0.9;
const CLOUDY_DOT_COLOR = 'rgb(162, 159, 155)';
const SERIES_COLORS = ['#2563eb', '#16a34a', '#dc2626', '#7c3aed', '#ea580c', '#0891b2'];
/** A probe's lines take its marker colour, so several series at one probe differ by dash,
 *  as on the annotation page. */
const SERIES_DASHES = [[], [6, 3], [2, 2], [8, 3, 2, 3]];
const PROBE_GAP_PX = 3;
const PROBE_ARM_PX = 9;

export interface RenderInput {
  task: AgentTask;
  view: ViewSpec;
  limits: ImageLimits;
  campaign: CampaignOutFull;
  catalog: ImageryCatalog;
  /** Where the offscreen maps are mounted: OpenLayers needs a laid-out element. */
  stage: HTMLElement;
  /** Points marked P1, P2... on every map cell and charted beside the task. */
  probes?: { lon: number; lat: number }[];
}

export interface RenderedImage {
  image_base64: string;
  meta: Record<string, unknown>;
}

const NO_IMAGE = 'no image';

interface CellMeta {
  i: number;
  row: number;
  col: number;
  /** [x, y, width, height] in image pixels, which is where probes are aimed. */
  rect: [number, number, number, number];
  kind: 'imagery' | 'basemap' | 'timeseries';
  /** Printed on the image, large enough to read at the size the model sees it. */
  label: string;
  warning?: string;
  [key: string]: unknown;
}

interface DrawnCell {
  image: HTMLCanvasElement | null;
  rect: CellRect;
  meta: CellMeta;
  metersPerPixel?: number;
}

type Place = Pick<CellMeta, 'i' | 'row' | 'col' | 'rect'>;

/**
 * One packed image and the metadata the agent reads it with. The image is fitted to the
 * model's limits so nothing is lost to downscaling, every cell carries a short label the
 * model can read, and every map cell of a point task reports the pixels inside the sample
 * extent as numbers, so an answer never hangs on a few pixels alone.
 */
export async function renderView(input: RenderInput): Promise<RenderedImage> {
  const { task, view, campaign, catalog, limits } = input;
  const cellPx = fitCellPx(view, limits);
  const columns = view.columns ?? DEFAULT_COLUMNS;
  const packed = packView(view.cells, columns, cellPx);
  const canvas = document.createElement('canvas');
  canvas.width = packed.width;
  canvas.height = packed.height;
  const ctx = canvas.getContext('2d')!;

  const sceneKey = (cell: ViewCell) => {
    const { lon, lat } = viewCenter(task, view, cell);
    const collection =
      cell.slice_id == null
        ? undefined
        : [...catalog.collections.values()].find((collection) =>
            collection.slices.some((slice) => slice.id === cell.slice_id)
          );
    const source = collection && sceneSourceOf(catalog, collection);
    return `${lon},${lat}|${source?.id ?? ''}`;
  };
  const groups = new Map<string, ViewCell[]>();
  for (const cell of view.cells) {
    const key = sceneKey(cell);
    groups.set(key, [...(groups.get(key) ?? []), cell]);
  }
  const scenesByLocation = new Map<string, TaskScenes | Error>(
    await Promise.all(
      [...groups].map(async ([key, group]) => {
        const { lon, lat } = viewCenter(task, view, group[0]);
        try {
          return [
            key,
            await withTaskScenes(catalog, group, [lon, lat], view.zoom ?? DEFAULT_ZOOM, cellPx),
          ] as const;
        } catch (error) {
          return [
            key,
            new Error(extractErrorMessage(error, 'Planet scene search failed')),
          ] as const;
        }
      })
    )
  );
  const rowTops = [...new Set(packed.rects.map((r) => r.y))];
  const place = (rect: CellRect): Place => ({
    i: rect.index,
    row: rowTops.indexOf(rect.y),
    col: Math.round(rect.x / cellPx),
    rect: [rect.x, rect.y, rect.width, rect.height],
  });

  const isPoint = task.geometry_wkt.startsWith('POINT');
  const extentMeters = isPoint ? (campaign.settings.sample_extent_meters ?? null) : null;
  const cells: DrawnCell[] = await Promise.all(
    packed.rects.map((rect) => {
      const cell = view.cells[rect.index];
      const group = scenesByLocation.get(sceneKey(cell))!;
      const drawing =
        group instanceof Error
          ? Promise.reject(group)
          : cell.slice_id != null && group.empty.has(cell.slice_id)
            ? Promise.reject(new Error('no Planet scenes around this point on this date'))
            : drawCell(cell, rect, place(rect), { ...input, catalog: group.catalog });
      return drawing.catch(
        (err: unknown): DrawnCell => ({
          image: null,
          rect,
          meta: {
            ...place(rect),
            kind: kindOf(cell),
            label: NO_IMAGE,
            warning: extractErrorMessage(err, String(err)),
          },
        })
      );
    })
  );

  for (const { image, rect, meta, metersPerPixel: mpp } of cells) {
    const center = viewCenter(task, view, view.cells[rect.index]);
    const zoom = view.cells[rect.index].zoom ?? view.zoom ?? DEFAULT_ZOOM;
    if (meta.kind !== 'timeseries') drawNoData(ctx, rect);
    if (image) ctx.drawImage(image, rect.x, rect.y);
    if (image && mpp && isPoint) {
      const sidePx = extentMeters ? extentMeters / metersPerPixel(task.lat, zoom) : 0;
      const [x, y] = lonLatToPixel([center.lon, center.lat], zoom, rect.width, rect.height, [
        task.lon,
        task.lat,
      ]);
      const visible = x >= 0 && y >= 0 && x < rect.width && y < rect.height;
      meta.task_in_view = visible;
      if (extentMeters && visible) meta.inside_box = boxStats(image, sidePx, x, y);
      drawFocus(ctx, rect, sidePx, x, y);
    }
    drawLabel(ctx, rect, meta);
    if (image && input.probes?.length && typeof meta.zoom === 'number')
      drawProbes(ctx, rect, center, meta.zoom, input.probes);
  }

  return {
    image_base64: await toBase64(canvas),
    meta: {
      task: { task_id: task.task_id, lat: task.lat, lon: task.lon },
      size: [packed.width, packed.height],
      grid: { columns, cell_px: cellPx },
      ...(view.cell_px && cellPx !== view.cell_px ? { cell_px_asked: view.cell_px } : {}),
      ...(extentMeters ? { sample_extent_meters: extentMeters } : {}),
      ...hoistShared(cells.map((c) => c.meta)),
      planet_errors: [...scenesByLocation.values()].flatMap((group) =>
        group instanceof Error ? [group.message] : group.errors
      ),
    },
  };
}

/** Tiles that were still loading when a view was drawn: drawing it again can fill them. A
 *  failed tile is no data (MPC answers 204 where a date has no scene), which redrawing never
 *  fills. */
export const hasMissingTiles = ({ meta }: RenderedImage): boolean =>
  (meta.cells as CellMeta[]).some((cell) => cell.tiles_missing === true);

/** Cells that could not be drawn at all, such as a chart whose data request failed: asking
 *  for the view again has to draw it again rather than hand back the same gap. */
export const hasFailedCells = ({ meta }: RenderedImage): boolean =>
  (meta.cells as CellMeta[]).some((cell) => cell.label === NO_IMAGE);

const kindOf = (cell: ViewCell): CellMeta['kind'] =>
  cell.timeseries_ids != null ? 'timeseries' : cell.basemap_id != null ? 'basemap' : 'imagery';

/** Source and visualization are usually the same for every cell: say them once. */
function hoistShared(cells: CellMeta[]): Record<string, unknown> {
  const shared: Record<string, unknown> = {};
  const imagery = cells.filter((c) => c.kind === 'imagery' && c.source !== undefined);
  for (const key of ['source', 'visualization']) {
    if (imagery.length > 1 && new Set(imagery.map((c) => c[key])).size === 1) {
      shared[key] = imagery[0][key];
      for (const cell of imagery) delete cell[key];
    }
  }
  return { ...shared, cells };
}

async function drawCell(
  cell: ViewCell,
  rect: CellRect,
  place: Place,
  input: RenderInput
): Promise<DrawnCell> {
  const { task, view, campaign, catalog, stage } = input;

  if (cell.timeseries_ids != null) {
    return drawChart(cell, cell.timeseries_ids, rect, place, input);
  }

  const zoom = cell.zoom ?? view.zoom ?? DEFAULT_ZOOM;
  const center = viewCenter(task, view, cell);
  const layers: LayerSpec[] = [];
  let kind: CellMeta['kind'];
  let label: string;
  let details: Record<string, unknown>;
  if (cell.slice_id != null) {
    kind = 'imagery';
    const target = resolveSlice(catalog, cell.slice_id, cell.visualization ?? null);
    layers.push({ kind: 'raster', ...sliceRaster(catalog, target.address) });
    label = target.dates + (cell.visualization ? `, ${target.vizName}` : '');
    details = {
      slice_id: cell.slice_id,
      dates: target.isoDates,
      source: target.sourceName,
      visualization: target.vizName,
    };
  } else {
    const basemap = catalog.basemaps.get(cell.basemap_id!);
    if (!basemap) throw new Error(`unknown basemap ${cell.basemap_id}`);
    layers.push(basemapLayer(basemap, campaignBasemapProxyBase(campaign.id)));
    kind = 'basemap';
    label = `${basemap.name}, date unknown`;
    details = { basemap_id: basemap.id, name: basemap.name, dates: 'unknown' };
  }

  const footprint = taskFootprint(task.geometry_wkt);
  if (footprint) layers.push(footprint);

  const mpp = metersPerPixel(center.lat, zoom);
  const { image, tileErrors, emptyTiles, complete } = await renderMap(
    stage,
    layers,
    [center.lon, center.lat],
    zoom,
    rect.width
  );
  const warning = !complete
    ? 'tiles still missing when drawn: hatched areas are no data'
    : tileWarning(tileErrors, emptyTiles);
  return {
    image,
    rect,
    metersPerPixel: mpp,
    meta: {
      ...place,
      kind,
      label: `${label}, z${Math.round(zoom * 100) / 100}${cell.center || view.center ? ', nearby' : ''}`,
      ...details,
      zoom,
      center,
      m_per_px: Number(mpp.toFixed(2)),
      ...(warning ? { warning } : {}),
      ...(!complete ? { tiles_missing: true } : {}),
    },
  };
}

/** The tiler's answer when no scene of the slice passes its filters (MPC and titiler-pgstac). */
export const isEmptyTileResponse = (status: number, body: string): boolean =>
  status === 404 && body.includes('No assets found');

export function tileWarning(failed: number, empty: number): string | undefined {
  const parts = [
    ...(empty
      ? [
          `${empty} tiles have no scene for these dates (none passes the imagery filters, such as cloud cover)`,
        ]
      : []),
    ...(failed ? [`${failed} tiles failed to load`] : []),
  ];
  return parts.length ? `${parts.join('; ')}: hatched areas are no data` : undefined;
}

/** An image tile hides its HTTP status, so ask once more for the failed ones to tell a date
 *  without a scene, which drawing again never fills, from a tile that failed to load. */
async function countEmptyTiles(errored: [Tile, TileSource][], view: View): Promise<number> {
  const empty = await Promise.all(
    errored.map(async ([tile, source]) => {
      const url = (source as UrlTile).getTileUrlFunction()?.(
        tile.tileCoord,
        1,
        view.getProjection()
      );
      if (!url) return false;
      try {
        const credentials =
          (tile as ImageTile).getCrossOrigin?.() === 'use-credentials' ? 'include' : 'omit';
        const response = await fetch(url, { credentials });
        return isEmptyTileResponse(response.status, await response.text());
      } catch {
        return false;
      }
    })
  );
  return empty.filter(Boolean).length;
}

function taskFootprint(wkt: string): LayerSpec | null {
  if (wkt.startsWith('POINT')) return null;
  return {
    kind: 'features',
    id: 'task-footprint',
    features: [{ geometry: new GeoJSONFormat().writeGeometryObject(new WKT().readGeometry(wkt)) }],
    style: { stroke: { color: FOCUS_COLOR, width: FOCUS_LINE_PX } },
    zIndex: 5,
  };
}

interface SliceTarget {
  address: { sourceId: number; collectionId: number; sliceIndex: number; vizId: string };
  sourceName: string;
  vizName: string;
  dates: string;
  isoDates: string;
}

function resolveSlice(cat: ImageryCatalog, sliceId: number, vizName: string | null): SliceTarget {
  for (const collection of cat.collections.values()) {
    const sliceIndex = collection.slices.findIndex((s) => s.id === sliceId);
    if (sliceIndex < 0) continue;
    const source = cat.sources.get(cat.sourceOf.get(collection.id)!)!;
    const viz = vizName
      ? source.visualizations.find((v) => v.name === vizName)
      : source.visualizations[0];
    if (!viz) throw new Error(`no visualization ${vizName} on ${source.name}`);
    const slice = collection.slices[sliceIndex];
    return {
      address: {
        sourceId: source.id,
        collectionId: collection.id,
        sliceIndex,
        vizId: String(viz.id),
      },
      sourceName: source.name,
      vizName: viz.name,
      dates: shortDateRange(slice.start_date, slice.end_date),
      isoDates: `${slice.start_date.slice(0, 10)}/${slice.end_date.slice(0, 10)}`,
    };
  }
  throw new Error(`unknown slice ${sliceId}`);
}

async function renderMap(
  stage: HTMLElement,
  specs: LayerSpec[],
  center: [number, number],
  zoom: number,
  size: number
): Promise<{
  image: HTMLCanvasElement;
  tileErrors: number;
  emptyTiles: number;
  complete: boolean;
}> {
  const target = document.createElement('div');
  target.style.width = `${size}px`;
  target.style.height = `${size}px`;
  stage.appendChild(target);

  const layers = specs.map(createLayer);
  // OpenLayers counts an errored tile as finished, so rendercomplete can fire
  // before the layer's error recovery has retried it.
  const failed = new Map<Tile, TileSource>();
  const settled = () => [...failed.keys()].every((tile) => !tileRetryPending(tile));
  const tileSources = layers
    .map((layer) => (layer instanceof TileLayer ? (layer.getSource() as TileSource | null) : null))
    .filter((source): source is TileSource => source != null);

  const view = new View({
    center: fromLonLat(center),
    zoom,
    minZoom: Math.min(0, zoom),
    multiWorld: true,
  });
  const viewExtent = view.calculateExtent([size, size]);
  // Sources are pooled across concurrent cells, so only track tiles this map draws.
  const inView = (source: TileSource, tile: Tile) => {
    const grid = source.getTileGridForProjection(view.getProjection());
    const z = grid.getZForResolution(view.getResolution()!, source.zDirection);
    return (
      tile.tileCoord[0] === z && intersects(grid.getTileCoordExtent(tile.tileCoord), viewExtent)
    );
  };
  const listeners = tileSources.map((source) => {
    const onError = ({ tile }: TileSourceEvent) => {
      if (inView(source, tile)) failed.set(tile, source);
    };
    const onLoaded = ({ tile }: TileSourceEvent) => failed.delete(tile);
    source.on('tileloaderror', onError);
    source.on('tileloadend', onLoaded);
    return () => {
      source.un('tileloaderror', onError);
      source.un('tileloadend', onLoaded);
    };
  });

  const map = new OlMap({
    target,
    layers,
    controls: [],
    interactions: [],
    pixelRatio: 1,
    // Keep fitted probe scales and centres exact, even when the frame spans a whole world.
    view,
  });
  const pump = setInterval(() => map.renderSync(), RENDER_PUMP_MS);

  try {
    const complete = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), MAP_TIMEOUT_MS);
      // Judged when the frame is drawn, so a tile that recovers after it still waits for the next.
      let settledWhenDrawn = false;
      map.on('postrender', () => (settledWhenDrawn = settled()));
      map.on('rendercomplete', () => {
        if (!settledWhenDrawn) return;
        clearTimeout(timer);
        resolve(true);
      });
      map.renderSync();
    });
    const errored = [...failed].filter(([tile]) => tile.getState() === TileState.ERROR);
    const image = composite(target, size);
    const emptyTiles = await countEmptyTiles(errored, view);
    return { image, tileErrors: errored.length - emptyTiles, emptyTiles, complete };
  } finally {
    clearInterval(pump);
    listeners.forEach((remove) => remove());
    map.setTarget(undefined);
    layers.forEach((layer: BaseLayer) => destroyLayer(layer));
    target.remove();
  }
}

/** Flattens a map's layer canvases into one, the way OpenLayers' own export example does. */
function composite(target: HTMLElement, size: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  for (const layerCanvas of target.querySelectorAll<HTMLCanvasElement>('.ol-layer canvas')) {
    if (layerCanvas.width === 0) continue;
    const parent = layerCanvas.parentElement;
    const opacity = parent?.style.opacity || layerCanvas.style.opacity;
    ctx.globalAlpha = opacity === '' ? 1 : Number(opacity);
    const transform = /^matrix\(([^(]*)\)$/.exec(layerCanvas.style.transform);
    const [a, b, c, d, e, f] = transform
      ? transform[1].split(',').map(Number)
      : [
          parseFloat(layerCanvas.style.width) / layerCanvas.width,
          0,
          0,
          parseFloat(layerCanvas.style.height) / layerCanvas.height,
          0,
          0,
        ];
    ctx.setTransform(a, b, c, d, e, f);
    ctx.drawImage(layerCanvas, 0, 0);
  }
  ctx.globalAlpha = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return out;
}

/** The pixels inside the sample extent as drawn, before anything is put on top. At least
 *  the centre pixel is read, however small the extent is at this zoom. */
function boxStats(image: HTMLCanvasElement, sidePx: number, x: number, y: number) {
  const side = Math.max(1, Math.round(sidePx));
  const x0 = Math.round(x - side / 2);
  const y0 = Math.round(y - side / 2);
  if (x0 < 0 || y0 < 0 || x0 + side > image.width || y0 + side > image.height) return undefined;
  const { data } = image.getContext('2d')!.getImageData(x0, y0, side, side);
  let [r, g, b, seen, bright] = [0, 0, 0, 0, 0];
  for (let p = 0; p < data.length; p += 4) {
    if (data[p + 3] === 0) continue;
    seen += 1;
    r += data[p];
    g += data[p + 1];
    b += data[p + 2];
    if (Math.min(data[p], data[p + 1], data[p + 2]) >= BRIGHT_CHANNEL_MIN) bright += 1;
  }
  if (seen === 0) return { no_data_share: 1 };
  const [mr, mg, mb] = [r / seen, g / seen, b / seen].map(Math.round);
  return {
    mean_rgb: [mr, mg, mb],
    // Excess green of the drawn colours, -1..1: above about 0.1 usually means living
    // vegetation in a true colour rendering.
    green_index: Number(((2 * mg - mr - mb) / Math.max(1, 2 * mg + mr + mb)).toFixed(2)),
    bright_share: Number((bright / seen).toFixed(2)),
    no_data_share: Number((1 - (seen * 4) / data.length).toFixed(2)),
  };
}

async function drawChart(
  cell: ViewCell,
  ids: number[],
  rect: CellRect,
  place: Place,
  { task, view, campaign, stage, probes = [] }: RenderInput
): Promise<DrawnCell> {
  const center = viewCenter(task, view, cell);
  const nearby = Boolean(cell.center || view.center);
  const points = [nearby ? center : geometryLocation(wktToGeometry(task.geometry_wkt)), ...probes];
  const data = await Promise.all(
    points.map(async (point) => (await timeSeriesCache.get(campaign.id, ids, point)) ?? {})
  );
  const { smoothing } = DEFAULT_TIMESERIES_CHART;
  const removeCloudy = cell.remove_cloudy ?? DEFAULT_TIMESERIES_CHART.removeCloudy;
  // One line per series at the task, then the same per probe, each in its marker's colour.
  const lines = points.flatMap((_, p) =>
    ids.map((id, i) => {
      const series = campaign.time_series.find((t) => t.id === id);
      const name = series?.name ?? `Series ${id}`;
      const point = p === 0 ? (nearby ? 'nearby' : 'task') : `P${p}`;
      const rows = data[p][id] ?? [];
      if (rows.some((row) => !Number.isFinite(parseSeriesDate(row.time)))) {
        throw new Error('Invalid time-series observation date');
      }
      return {
        id,
        series,
        point,
        label: lineLabel(name, point, ids.length, probes.length),
        color: p === 0 ? SERIES_COLORS[i % SERIES_COLORS.length] : probeColor(p - 1),
        dash: p === 0 ? [] : SERIES_DASHES[i % SERIES_DASHES.length],
        samples: prepareSeries(rows, removeCloudy, cell.smoothed ? smoothing : undefined),
      };
    })
  );
  const bounds = timeBounds(lines.map((line) => line.samples));
  const tickTimes = bounds ? monthTicks(bounds.min, bounds.max) : [];
  const interval = calculateLabelInterval(tickTimes.length);

  const canvas = document.createElement('canvas');
  canvas.width = rect.width;
  canvas.height = rect.height;
  canvas.style.width = `${rect.width}px`;
  canvas.style.height = `${rect.height}px`;
  stage.appendChild(canvas);
  const chart = new Chart(canvas, {
    type: 'line',
    data: {
      datasets: lines.map((line) => {
        const pointColors = line.samples.map(({ cloudy }) =>
          cloudy ? CLOUDY_DOT_COLOR : line.color
        );
        return {
          label: line.label,
          data: line.samples,
          borderDash: line.dash,
          borderColor: line.color,
          backgroundColor: line.color,
          pointBackgroundColor: pointColors,
          pointBorderColor: pointColors,
          pointRadius: 2,
        };
      }),
    },
    options: {
      animation: false,
      responsive: false,
      devicePixelRatio: 1,
      layout: { padding: { top: labelHeight(rect) + 4, right: 8, left: 4, bottom: 4 } },
      plugins: { legend: { position: 'top', align: 'end' } },
      scales: {
        x: {
          type: 'linear',
          ...bounds,
          afterBuildTicks(scale) {
            scale.ticks = tickTimes.map((value) => ({ value }));
          },
          ticks: {
            autoSkip: false,
            callback: (value, i) => (i % interval === 0 ? formatDateLabel(Number(value)) : ''),
          },
        },
      },
    },
  });

  const image = document.createElement('canvas');
  image.width = rect.width;
  image.height = rect.height;
  const ctx = image.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, rect.width, rect.height);
  ctx.drawImage(canvas, 0, 0);
  chart.destroy();
  canvas.remove();

  const columns = ['date', 'value', 'cloudy', ...(cell.smoothed ? ['smoothed'] : [])];
  return {
    image,
    rect,
    meta: {
      ...place,
      kind: 'timeseries',
      center,
      label: [
        'type' in points[0]
          ? 'time series (task polygon mean)'
          : 'polygonSample' in points[0]
            ? 'time series (point sampled inside task polygon)'
            : 'time series',
        removeCloudy ? 'cloudy removed' : 'grey dots cloudy',
      ]
        .concat('daily UTC median per pixel, clear readings preferred')
        .concat('type' in points[0] && probes.length ? ['probes are point samples'] : [])
        .concat(cell.smoothed ? ['smoothed'] : [])
        .join(', '),
      series: lines.map((line) => ({
        timeseries_id: line.id,
        name: line.series?.name,
        index: line.series?.ts_type,
        ...(probes.length ? { point: line.point } : {}),
        columns,
        rows: line.samples.map(({ x, raw, cloudy, y }) => {
          const row = [new Date(x).toISOString().slice(0, 10), round(raw), cloudy ? 1 : 0];
          return cell.smoothed ? [...row, round(y)] : row;
        }),
      })),
    },
  };
}

/** What no tile covers stays transparent in a map cell: hatched underneath, so a gap
 *  cannot pass for dark water or shadow. */
function drawNoData(ctx: CanvasRenderingContext2D, rect: CellRect) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.fillStyle = '#6b6b6b';
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.strokeStyle = '#8f8f8f';
  ctx.lineWidth = 4;
  for (let d = -rect.height; d < rect.width; d += 16) {
    ctx.beginPath();
    ctx.moveTo(rect.x + d, rect.y + rect.height);
    ctx.lineTo(rect.x + d + rect.height, rect.y);
    ctx.stroke();
  }
  ctx.restore();
}

/** The sample extent as a box drawn just outside it, so every pixel inside stays visible.
 *  A polygon task carries its own outline, drawn as a map layer. */
function drawFocus(
  ctx: CanvasRenderingContext2D,
  rect: CellRect,
  sidePx: number,
  x: number,
  y: number
) {
  const cx = rect.x + x;
  const cy = rect.y + y;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.lineWidth = FOCUS_LINE_PX;
  ctx.strokeStyle = FOCUS_COLOR;
  ctx.beginPath();
  if (sidePx >= MIN_BOX_PX) {
    const half = sidePx / 2 + FOCUS_LINE_PX / 2;
    ctx.rect(cx - half, cy - half, 2 * half, 2 * half);
  } else {
    const gap = Math.max(4, sidePx / 2 + 3);
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      ctx.moveTo(cx + dx * gap, cy + dy * gap);
      ctx.lineTo(cx + dx * (gap + CROSSHAIR_ARM_PX), cy + dy * (gap + CROSSHAIR_ARM_PX));
    }
  }
  ctx.stroke();
  ctx.restore();
}

/** The legend names the series and, once there are probes, the point; a single series
 *  needs only the point. */
function lineLabel(name: string, point: string, seriesCount: number, probeCount: number) {
  if (point === 'task') return probeCount ? `${name}, task` : name;
  if (point === 'nearby') return `${name}, nearby`;
  return seriesCount > 1 ? `${name} ${point}` : point;
}

/** Each probe as a numbered crosshair in its chart colour, open in the middle so the
 *  probed pixel itself stays visible. */
function drawProbes(
  ctx: CanvasRenderingContext2D,
  rect: CellRect,
  center: ViewCenter,
  zoom: number,
  probes: { lon: number; lat: number }[]
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();
  ctx.font = `bold ${fontPx(rect)}px sans-serif`;
  ctx.textBaseline = 'middle';
  const height = labelHeight(rect);
  const marks = probes.flatMap((probe, index) => {
    const [px, py] = lonLatToPixel([center.lon, center.lat], zoom, rect.width, rect.height, [
      probe.lon,
      probe.lat,
    ]);
    if (px < 0 || py < 0 || px > rect.width || py > rect.height) return [];
    return [{ index, x: rect.x + px, y: rect.y + py }];
  });
  const reach = PROBE_GAP_PX + PROBE_ARM_PX;
  type Box = [number, number, number, number];
  const overlaps = ([l, t, w, h]: Box, [l2, t2, w2, h2]: Box) =>
    l < l2 + w2 && l2 < l + w && t < t2 + h2 && t2 < t + h;
  const placed: Box[] = [];
  // Each label goes in the first corner around its crosshair that stays in the cell, below the
  // cell title and clear of other labels, so points picked close together stay named. The
  // crosshairs are drawn after the labels, so no label hides one.
  for (const { index, x, y } of marks) {
    const text = `P${index + 1}`;
    const width = ctx.measureText(text).width + 8;
    const right = x + PROBE_GAP_PX + 2;
    const left = x - PROBE_GAP_PX - 2 - width;
    const corners: Box[] = [
      [right, y - reach - height, width, height],
      [left, y - reach - height, width, height],
      [right, y + reach, width, height],
      [left, y + reach, width, height],
    ];
    const inCell = ([l, t, w, h]: Box) =>
      l >= rect.x &&
      t >= rect.y + height &&
      l + w <= rect.x + rect.width &&
      t + h <= rect.y + rect.height;
    const box =
      corners.find((c) => inCell(c) && !placed.some((o) => overlaps(c, o))) ??
      corners.find(inCell) ??
      corners[0];
    placed.push(box);
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(box[0], box[1], width, height);
    ctx.fillStyle = probeColor(index);
    ctx.fillText(text, box[0] + 4, box[1] + height / 2);
  }
  for (const { index, x, y } of marks) {
    const arms = () => {
      ctx.beginPath();
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        ctx.moveTo(x + dx * PROBE_GAP_PX, y + dy * PROBE_GAP_PX);
        ctx.lineTo(x + dx * reach, y + dy * reach);
      }
      ctx.stroke();
    };
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 4;
    arms();
    ctx.strokeStyle = probeColor(index);
    ctx.lineWidth = 2;
    arms();
  }
  ctx.restore();
}

const fontPx = (rect: CellRect) => Math.max(13, Math.min(22, Math.round(rect.width * 0.07)));
const labelHeight = (rect: CellRect) => Math.round(fontPx(rect) * 1.4);

function drawLabel(ctx: CanvasRenderingContext2D, rect: CellRect, meta: CellMeta) {
  const text = `#${meta.i} ${meta.label}${meta.warning ? ' (!)' : ''}`;
  const height = labelHeight(rect);
  ctx.save();
  ctx.font = `bold ${fontPx(rect)}px sans-serif`;
  ctx.fillStyle = meta.warning ? 'rgba(160,0,0,0.85)' : 'rgba(0,0,0,0.75)';
  ctx.fillRect(rect.x, rect.y, Math.min(rect.width, ctx.measureText(text).width + 10), height);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, rect.x + 5, rect.y + height / 2, rect.width - 10);
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.width - 1, rect.height - 1);
  ctx.restore();
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

function toBase64(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) return reject(new Error('could not encode the view'));
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      },
      'image/jpeg',
      JPEG_QUALITY
    );
  });
}
