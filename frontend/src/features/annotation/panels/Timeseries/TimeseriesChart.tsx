import { useCampaign, useCampaignStore, useCatalog } from '../../stores/campaign';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Chart as ChartJS,
  LineElement,
  PointElement,
  LinearScale,
  LineController,
  Title,
  Tooltip,
  Legend,
  type ActiveElement,
  type ChartDataset,
  type ChartEvent,
  type ChartOptions,
} from 'chart.js';
import zoomPlugin from 'chartjs-plugin-zoom';
import type { TimeseriesOut } from '~/api/client';
import { nearestSlice } from '../../campaign/imageryNav';
import { probeColor } from '../../map/compose';
import { useImageryStore } from '../../stores/imagery';
import { useFormAnswers, useWorkStore } from '../../stores/work';
import { isoDay, markLanes } from '../../campaign/timeMarks';
import { TimeLanes, type SnapTo } from './TimeLanes';
import type { TimeSeriesData } from './cache';
import type { TimeseriesLocation } from '../../campaign/probes';
import {
  DAY,
  prepareSeries,
  timeBounds,
  formatDateLabel,
  monthTicks,
  axisIdFor,
  frameOf,
  sameFrame,
  referenceLinePlugin,
  type ChartFrame,
  seriesAxes,
  setSliceMarker,
  sliceMarkerFor,
  sliceMarkerPlugin,
} from './chartData';
import { usePrefsStore } from '../../stores/prefs';
import { useLayoutStore } from '../../stores/layout';

ChartJS.register(
  LineElement,
  PointElement,
  LinearScale,
  LineController,
  Title,
  Tooltip,
  Legend,
  sliceMarkerPlugin,
  referenceLinePlugin,
  zoomPlugin
);

const COLORS = ['#2563eb', '#16a34a', '#dc2626', '#7c3aed', '#ea580c', '#0891b2'];
const CLOUDY_DOT_COLOR = 'rgb(162, 159, 155)';

/** A probe's lines take the colour of its map marker, so several series at one
 *  probe are told apart by dash instead. */
const SERIES_DASHES = [[], [6, 3], [2, 2], [8, 3, 2, 3]];

type LineDataset = ChartDataset<'line', ReturnType<typeof prepareSeries>>;

/** One location on the chart: the task's own point (probeIndex null) or a
 *  probe the user dropped. */
export interface ChartPoint {
  key: string;
  location: TimeseriesLocation;
  /** Appended to each series name in the legend. */
  label: string;
  probeIndex: number | null;
}

export interface ChartProps {
  series: TimeseriesOut[];
  /** Every location with data, in draw order. */
  points: { point: ChartPoint; data: TimeSeriesData }[];
}

export function Chart({ series, points }: ChartProps) {
  const { t } = useTranslation('panels');
  const catalog = useCatalog();
  const view = useCampaignStore((s) => s.view);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<ChartJS<'line'> | null>(null);

  // Held in the preference store, not here: switching task drops this chart
  // back to a spinner and unmounts it, so local state would reset every time.
  const { removeCloudy, showDots, smoothEnabled, smoothing } = usePrefsStore(
    (s) => s.timeseriesChart
  );
  const [hiddenDatasets, setHiddenDatasets] = useState<Set<number>>(new Set());
  const [isZoomed, setIsZoomed] = useState(false);
  const [frame, setFrame] = useState<ChartFrame | null>(null);

  // The form's dated questions are answered in lanes over this chart's axis.
  const fields = useCampaign().settings.form_fields;
  const answers = useFormAnswers();
  const lanes = useMemo(() => markLanes(fields), [fields]);
  const markLane = useWorkStore((s) => s.markLane);
  const setMarkLane = useWorkStore((s) => s.setMarkLane);
  // With a lane selected, Shift+click and Shift+drag on the plot answer it;
  // without Shift the chart shows imagery and pans as it always does.
  const marking = answers.setValues !== null && lanes.some((lane) => lane.field.id === markLane);
  const snapMarks = usePrefsStore((s) => s.snapMarks);
  const lanesAsMenu = usePrefsStore((s) => s.lanesAsMenu);

  const toggleDataset = useCallback((index: number) => {
    setHiddenDatasets((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  // Toggling every probe series off in the legend also takes the map's probe
  // markers away, so the two never disagree about whether those points are
  // being looked at.
  const markerHidden = useMemo(() => {
    const probeDatasets = points.flatMap(({ point }, group) =>
      point.probeIndex === null ? [] : series.map((_, i) => group * series.length + i)
    );
    return probeDatasets.length > 0 && probeDatasets.every((i) => hiddenDatasets.has(i));
  }, [points, series, hiddenDatasets]);

  useEffect(() => {
    useWorkStore.getState().setProbeMarkerHidden(markerHidden);
    return () => useWorkStore.getState().setProbeMarkerHidden(false);
  }, [markerHidden]);

  // Adding or dropping a point shifts every dataset index after it, so the
  // hidden set is cleared rather than left pointing at whatever moved into
  // those slots.
  const pointsKey = points.map(({ point }) => point.key).join('|');
  useEffect(() => {
    setHiddenDatasets(new Set());
  }, [pointsKey]);

  const axes = useMemo(() => seriesAxes(series.map((s) => s.index)), [series]);

  // An axis carrying one index takes that series' colour, which is what ties a
  // line to the scale it is read against; a shared axis stays neutral rather
  // than claiming one of its series' colours.
  const axisColor = useCallback(
    (axisId: string) => {
      const owned = series.findIndex((ts) => axisIdFor(axes, ts.index) === axisId);
      const single = axes.find((a) => a.id === axisId)?.indexKeys.length === 1;
      return single && owned >= 0 ? COLORS[owned % COLORS.length] : '#a3a3a3';
    },
    [axes, series]
  );

  const chartData = useMemo(() => {
    const dotRadius = showDots ? 1.5 : 0;

    const buildDataset = (
      ts: TimeseriesOut,
      index: number,
      source: TimeSeriesData,
      point: ChartPoint,
      datasetIndex: number
    ): LineDataset => {
      const samples = prepareSeries(
        source[ts.id] ?? [],
        removeCloudy,
        smoothEnabled ? smoothing : undefined
      );
      const color =
        point.probeIndex === null ? COLORS[index % COLORS.length] : probeColor(point.probeIndex);
      const pointColors = samples.map(({ cloudy }) => (cloudy ? CLOUDY_DOT_COLOR : color));

      return {
        label: `${ts.name}${point.label}`,
        yAxisID: axisIdFor(axes, ts.index),
        borderDash: point.probeIndex === null ? [] : SERIES_DASHES[index % SERIES_DASHES.length],
        data: samples,
        borderColor: color,
        backgroundColor: color,
        pointRadius: dotRadius,
        pointBackgroundColor: pointColors,
        pointBorderColor: pointColors,
        hidden: hiddenDatasets.has(datasetIndex),
      };
    };

    const datasets: LineDataset[] = points.flatMap(({ point, data }, group) =>
      series.map((ts, index) => buildDataset(ts, index, data, point, group * series.length + index))
    );

    const visible = datasets.filter((dataset) => !dataset.hidden && dataset.data.length);
    const bounds = timeBounds(visible.map((dataset) => dataset.data));
    const sensors = new Set(
      datasets.flatMap((dataset, i) =>
        dataset.hidden || !dataset.data.length ? [] : [series[i % series.length].data_source]
      )
    );
    return { datasets, bounds, sensors };
  }, [series, points, removeCloudy, showDots, smoothEnabled, smoothing, hiddenDatasets, axes]);

  // Resolve the slice currently shown on the map so its date range can be
  // highlighted on the chart. Selecting the slice itself, rather than the
  // address it lives at, keeps a re-address that lands on the same slice from
  // re-rendering the chart.
  const setImageryAddress = useImageryStore((s) => s.setAddress);
  const activeSlice = useImageryStore((s) =>
    s.address
      ? (catalog.collections.get(s.address.collectionId)?.slices[s.address.sliceIndex] ?? null)
      : null
  );

  const sliceMarker = useMemo(
    () => sliceMarkerFor(activeSlice?.start_date, activeSlice?.end_date),
    [activeSlice]
  );

  // Reads the address off the store rather than closing over it, so a slice
  // change leaves the chart's options - and with them its datasets - alone.
  const sliceNear = useCallback(
    (time: number, sensor?: string) => {
      const { address, empties } = useImageryStore.getState();
      // Slice dates include their entire final UTC day, not just midnight.
      const day = Math.floor(time / DAY) * DAY;
      return nearestSlice(catalog, day, address, view, {
        sensor: sensor ?? (chartData.sensors.size === 1 ? [...chartData.sensors][0] : undefined),
        excludedSensors: series
          .map((ts) => ts.data_source)
          .filter((name) => !chartData.sensors.has(name)),
        empties,
        hidden: useLayoutStore.getState().currentLayout.hidden,
      });
    },
    [chartData, catalog, view, series]
  );

  const visit = useCallback(
    (time: number, sensor?: string) => {
      const target = sliceNear(time, sensor);
      if (target) setImageryAddress(target);
    },
    [sliceNear, setImageryAddress]
  );

  const snapTo = useMemo<SnapTo | undefined>(() => {
    if (snapMarks === 'points') {
      const times = chartData.datasets.flatMap((dataset) =>
        dataset.hidden ? [] : dataset.data.map((sample) => sample.x)
      );
      return (time) => {
        if (times.length === 0) return null;
        const nearest = times.reduce((a, b) => (Math.abs(b - time) < Math.abs(a - time) ? b : a));
        return { start: isoDay(nearest), end: isoDay(nearest) };
      };
    }
    if (snapMarks !== 'imagery' || catalog.sources.size === 0) return undefined;
    return (time) => {
      const address = sliceNear(time);
      const slice =
        address && catalog.collections.get(address.collectionId)?.slices[address.sliceIndex];
      if (!slice?.start_date || !slice.end_date) return null;
      return { start: slice.start_date.slice(0, 10), end: slice.end_date.slice(0, 10) };
    };
  }, [snapMarks, catalog, sliceNear, chartData]);

  const handleChartClick = useCallback(
    (event: ChartEvent, elements: ActiveElement[], chart: ChartJS<'line'>) => {
      // With a lane selected, Shift+click answers it instead of showing imagery.
      const shift = event.native instanceof MouseEvent && event.native.shiftKey;
      if ((marking && shift) || !chartData.bounds || event.x == null) return;
      const hit = elements[0];
      const clickedTime = hit
        ? chartData.datasets[hit.datasetIndex].data[hit.index].x
        : chart.scales.x.getValueForPixel(event.x);
      if (clickedTime == null || !Number.isFinite(clickedTime)) return;
      visit(clickedTime, hit ? series[hit.datasetIndex % series.length].data_source : undefined);
    },
    [chartData, series, marking, visit]
  );

  const handleResetZoom = useCallback(() => chartRef.current?.resetZoom(), []);

  const handleZoomOrPanComplete = useCallback(({ chart }: { chart: ChartJS }) => {
    setIsZoomed(chart.isZoomedOrPanned());
  }, []);

  // Memoized so its identity stays stable across re-renders that don't
  // actually change anything it reads - react-driven chart.js updates run a
  // full reprocessing pass whenever the options object changes.
  const chartOptions = useMemo<ChartOptions<'line'>>(() => {
    return {
      responsive: true,
      maintainAspectRatio: false,
      onClick: handleChartClick,
      onHover: (event) => {
        const target = event.native?.target as HTMLElement | undefined;
        if (target)
          target.style.cursor =
            chartData.bounds && catalog.sources.size > 0 ? 'pointer' : 'default';
      },
      animation: { duration: 400, easing: 'easeInOutQuart' },
      plugins: {
        legend: { display: false },
        referenceLines: { values: axes[0].referenceLines, axisId: axes[0].id },
        tooltip: {
          callbacks: {
            title: (items) => {
              const x = items[0]?.parsed.x;
              return x == null ? '' : formatDateLabel(x, 'day');
            },
          },
        },
        zoom: {
          limits: { x: { ...chartData.bounds, minRange: 60_000 } },
          pan: {
            enabled: true,
            mode: 'x',
            // With a lane selected, a Shift+drag draws on it instead of panning.
            onPanStart: ({ event }) => !(marking && (event.srcEvent as MouseEvent).shiftKey),
            onPanComplete: handleZoomOrPanComplete,
          },
          zoom: {
            wheel: { enabled: true, modifierKey: 'ctrl', speed: 0.15 },
            mode: 'x',
            onZoomComplete: handleZoomOrPanComplete,
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          ...chartData.bounds,
          afterBuildTicks(scale) {
            if (!chartData.bounds) scale.ticks = [];
            else if (scale.max - scale.min > 45 * DAY) {
              const months = monthTicks(scale.min, scale.max);
              const step = Math.ceil(months.length / 7);
              scale.ticks = months.filter((_, i) => i % step === 0).map((value) => ({ value }));
            }
          },
          ticks: {
            maxRotation: 45,
            minRotation: 45,
            font: { size: 8 },
            maxTicksLimit: 7,
            callback(value) {
              const span = this.max - this.min;
              return formatDateLabel(
                Number(value),
                span > 45 * DAY ? 'month' : span > 7 * DAY ? 'day' : 'time'
              );
            },
          },
          grid: { display: false },
        },
        ...Object.fromEntries(
          axes.map((axis) => [
            axis.id,
            {
              position: axis.position,
              min: axis.min,
              max: axis.max,
              ticks: { font: { size: 8 }, maxTicksLimit: 5, color: axisColor(axis.id) },
              title:
                axes.length > 1
                  ? {
                      display: true,
                      text: axis.indexKeys.join(', '),
                      font: { size: 9 },
                      color: axisColor(axis.id),
                    }
                  : undefined,
              // The left axis keeps neutral gridlines; a second axis draws its
              // own in a faint tint of its colour, so each set of lines reads
              // against the scale it belongs to.
              grid: {
                color: axis.position === 'left' ? '#e5e5e5' : `${axisColor(axis.id)}40`,
              },
              border: { dash: axis.position === 'left' ? [] : [3, 3] },
            },
          ])
        ),
      },
      elements: {
        point: { radius: 0 },
        line: { borderWidth: 1.5 },
      },
    };
  }, [handleChartClick, catalog, chartData, handleZoomOrPanComplete, axes, axisColor, marking]);

  // Create the chart.js instance once; destroy it on unmount.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const chart = new ChartJS(canvas, {
      type: 'line',
      data: { datasets: [] },
      options: { scales: { x: { type: 'linear' } } },
      plugins: [
        {
          id: 'frame',
          afterUpdate: (updated) =>
            setFrame((current) => {
              const next = frameOf(updated);
              return sameFrame(current, next) ? current : next;
            }),
        },
      ],
    });
    chartRef.current = chart;
    return () => {
      chart.destroy();
      chartRef.current = null;
    };
  }, []);

  // Push every subsequent data/options change into the live instance.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.data = { datasets: chartData.datasets };
    chart.options = chartOptions;
    chart.update();
  }, [chartData, chartOptions]);

  useEffect(() => {
    const chart = chartRef.current;
    if (chart) setSliceMarker(chart, sliceMarker);
  }, [sliceMarker]);

  return (
    <div className="flex-1 flex flex-col min-h-0 relative">
      <div className="flex justify-between items-start mb-1 flex-shrink-0 gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          {points.map(({ point }, group) =>
            series.map((ts, index) => {
              const dsIndex = group * series.length + index;
              const isProbe = point.probeIndex !== null;
              const color = isProbe
                ? probeColor(point.probeIndex ?? 0)
                : COLORS[index % COLORS.length];
              const isHidden = hiddenDatasets.has(dsIndex);
              const name = `${ts.name}${point.label}`;
              return (
                <button
                  key={`${point.key}-${ts.id}`}
                  className="flex items-center gap-1 cursor-pointer hover:opacity-80"
                  onClick={() => toggleDataset(dsIndex)}
                  title={
                    isHidden
                      ? t('timeseries.showSeries', { name })
                      : t('timeseries.hideSeries', { name })
                  }
                >
                  {isProbe ? (
                    <div
                      className="w-2 h-0.5 border-t-2 transition-opacity"
                      style={{ borderColor: color, opacity: isHidden ? 0.3 : 1 }}
                    />
                  ) : (
                    <div
                      className="w-2 h-2 rounded-sm transition-opacity"
                      style={{ backgroundColor: color, opacity: isHidden ? 0.3 : 1 }}
                    />
                  )}
                  <span
                    className={`text-[9px] font-bold transition-opacity ${
                      isHidden
                        ? 'line-through text-neutral-400'
                        : isProbe
                          ? 'text-neutral-500'
                          : 'text-neutral-700'
                    }`}
                  >
                    {name}
                  </span>
                </button>
              );
            })
          )}
          {isZoomed && (
            <button
              className="text-[9px] text-brand-600 hover:text-brand-700 font-medium ml-1 cursor-pointer"
              onClick={handleResetZoom}
              title={t('timeseries.resetZoom')}
            >
              {t('timeseries.resetZoom')}
            </button>
          )}
        </div>
      </div>

      <TimeLanes
        frame={frame}
        lanes={lanes}
        asMenu={lanesAsMenu}
        activeId={markLane}
        onActivate={setMarkLane}
        values={answers.values}
        onChange={answers.setValues}
        snapTo={snapTo}
      >
        <canvas ref={canvasRef} />
      </TimeLanes>
    </div>
  );
}
