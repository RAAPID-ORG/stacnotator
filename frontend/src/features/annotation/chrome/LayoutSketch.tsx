import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CampaignOutFull } from '~/api/client';
import {
  GRID_COLS,
  bottomOf,
  STARTING_MAIN,
  STARTING_WINDOW_ROWS,
  layoutForView,
  startingLayout,
  toGridLayout,
  type LayoutItem,
  type StartingLayout,
} from '../canvas/grid';
import { TIMESERIES_KEY_PREFIX } from '../campaign/timeseries';

type Season = 'spring' | 'summer' | 'autumn' | 'winter';

/** One place through the year, so a row of date windows reads as the same
 *  fields on different dates. */
const SEASONS: Record<Season, { ground: string; fields: string[]; water: string }> = {
  spring: {
    ground: '#a7c587',
    fields: ['#8dbd69', '#c6da9c', '#78a858', '#b3c98a'],
    water: '#7db1d5',
  },
  summer: {
    ground: '#7ea85d',
    fields: ['#5e9346', '#a7bf69', '#d5c778', '#6e9d4e'],
    water: '#68a2ce',
  },
  autumn: {
    ground: '#b3995f',
    fields: ['#c8a159', '#9b7a44', '#d7be7b', '#89894d'],
    water: '#6e9abc',
  },
  winter: {
    ground: '#c7cdc7',
    fields: ['#e1e5e1', '#b7bfb5', '#d4dad3', '#a8b2a6'],
    water: '#8ea8bc',
  },
};
const YEAR: Season[] = ['spring', 'summer', 'autumn', 'winter'];

const FIELDS = [
  'M0 0 L46 0 L40 30 L0 34 Z',
  'M46 0 L120 0 L120 22 L72 26 L40 30 Z',
  'M0 34 L40 30 L44 80 L0 80 Z',
  'M72 26 L120 22 L120 54 L78 58 Z',
  'M40 30 L72 26 L78 58 L44 62 Z',
  'M44 62 L78 58 L120 54 L120 80 L44 80 Z',
];

function MapScene({ season, crosshair = false }: { season: Season; crosshair?: boolean }) {
  const palette = SEASONS[season];
  return (
    <svg
      viewBox="0 0 120 80"
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-0 h-full w-full"
    >
      <rect width="120" height="80" fill={palette.ground} />
      {FIELDS.map((d, index) => (
        <path
          key={d}
          d={d}
          fill={palette.fields[index % palette.fields.length]}
          stroke="#ffffff"
          strokeOpacity="0.35"
          strokeWidth="0.8"
        />
      ))}
      <path
        d="M-4 66 C 22 56, 34 70, 58 52 S 96 40, 124 46"
        fill="none"
        stroke={palette.water}
        strokeWidth="4"
        strokeLinecap="round"
      />
      <path d="M86 -2 L80 82" stroke="#efe8d6" strokeWidth="1.6" />
      {crosshair && (
        <g stroke="#dc2626" strokeWidth="0.9" strokeLinecap="round">
          <circle cx="60" cy="40" r="2.5" fill="none" />
          <path d="M60 34.5 V37 M60 43 V45.5 M54.5 40 H57 M63 40 H65.5" />
        </g>
      )}
    </svg>
  );
}

function Chip({ children, top = false }: { children: ReactNode; top?: boolean }) {
  return (
    <span
      className={`absolute left-1 ${top ? 'top-1' : 'bottom-1'} max-w-[calc(100%-0.5rem)] truncate rounded bg-white/90 px-1 text-[9px] font-medium leading-[14px] text-neutral-700 shadow-sm`}
    >
      {children}
    </span>
  );
}

function ControlsBody({ label }: { label: string }) {
  return (
    <div className="absolute inset-0 flex flex-col gap-1 bg-white p-1">
      {['bg-rose-300', 'bg-sky-300', 'bg-amber-300'].map((dot) => (
        <div key={dot} className="flex h-2.5 items-center gap-0.5 rounded-sm bg-neutral-100 px-0.5">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
          <span className="h-0.5 flex-1 rounded bg-neutral-300" />
        </div>
      ))}
      <span className="flex flex-1 items-center justify-center text-[9px] text-neutral-500 [writing-mode:vertical-rl]">
        {label}
      </span>
      <div className="h-2.5 rounded-sm bg-brand-600" />
    </div>
  );
}

/** A year of monthly index values: a crop greening up, peaking and harvested.
 *  The second chart is another field, a month later and a weaker season. */
const MONTHLY = [
  [0.18, 0.2, 0.26, 0.42, 0.63, 0.78, 0.82, 0.74, 0.5, 0.3, 0.22, 0.19],
  [0.22, 0.21, 0.23, 0.3, 0.45, 0.6, 0.68, 0.66, 0.55, 0.36, 0.26, 0.23],
];
const CHART = { w: 120, h: 80, pad: 10 };

/** Two typical index charts, shown whatever series the campaign has yet: the
 *  sketch is about where charts go, and most campaigns add them after setup. */
const EXAMPLE_CHARTS = ['NDVI', 'NDWI'].map((title) => ({
  key: `${TIMESERIES_KEY_PREFIX}example-${title}`,
  title,
}));

function ChartBody({ title, wave }: { title: string; wave: number }) {
  const values = MONTHLY[wave % MONTHLY.length];
  const step = (CHART.w - 2 * CHART.pad) / (values.length - 1);
  const points = values.map((v, month) => [
    CHART.pad + month * step,
    CHART.h - CHART.pad - v * (CHART.h - 2 * CHART.pad - 8),
  ]);
  const color = wave % 2 === 0 ? '#3f8a52' : '#3b82c4';
  return (
    <div className="absolute inset-0 bg-white">
      <svg viewBox={`0 0 ${CHART.w} ${CHART.h}`} className="absolute inset-0 h-full w-full">
        <line
          x1={CHART.pad}
          x2={CHART.w - CHART.pad}
          y1={CHART.h - CHART.pad}
          y2={CHART.h - CHART.pad}
          stroke="#d4d4d4"
        />
        {[0.25, 0.5, 0.75].map((v) => {
          const y = CHART.h - CHART.pad - v * (CHART.h - 2 * CHART.pad - 8);
          return (
            <line key={v} x1={CHART.pad} x2={CHART.w - CHART.pad} y1={y} y2={y} stroke="#f0f0f0" />
          );
        })}
        <polyline
          points={points.map((p) => p.join(',')).join(' ')}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinejoin="round"
        />
        {points.map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="2" fill={color} />
        ))}
      </svg>
      <Chip top>{title}</Chip>
    </div>
  );
}

/** Window labels are short in a sketch: "Jan 2024" reads as "Jan". */
function withoutYear(name: string): string {
  const short = name
    .replace(/\b(19|20)\d{2}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return short || name;
}

const SLICES = 8;
const CURRENT_SLICE = 3;

/** The slice navigation along the main map's foot: step arrows around a row of slices. */
function SliceTimeline() {
  return (
    <div className="absolute inset-x-[12%] bottom-1 flex h-2.5 items-center gap-[2px] rounded-sm bg-white/90 px-1 shadow-sm">
      <span className="h-0 w-0 border-y-[3px] border-r-[4px] border-y-transparent border-r-neutral-500" />
      {Array.from({ length: SLICES }, (_, index) => (
        <span
          key={index}
          className={`h-1 flex-1 rounded-[1px] ${index === CURRENT_SLICE ? 'bg-brand-600' : 'bg-neutral-300'}`}
        />
      ))}
      <span className="h-0 w-0 border-y-[3px] border-l-[4px] border-y-transparent border-l-neutral-500" />
    </div>
  );
}

type Box = { item: LayoutItem; body: ReactNode };

/** The starting layout as this campaign will get it, each panel drawn as what it
 *  shows, and how many rows the taller of the two starting layouts takes, so
 *  both sketches share one scale. */
function useBoxes(
  campaign: CampaignOutFull,
  layout: StartingLayout
): { boxes: Box[]; rows: number } {
  const { t } = useTranslation('annotation');
  return useMemo(() => {
    const collections = campaign.imagery_sources.flatMap((s) => s.collections);
    const start = (choice: StartingLayout) =>
      startingLayout(
        layoutForView(campaign, null),
        choice,
        collections.map((c) => c.id),
        EXAMPLE_CHARTS.map((c) => c.key)
      );
    const rows = Math.max(
      STARTING_MAIN.h + STARTING_WINDOW_ROWS,
      bottomOf(toGridLayout(start('windows')))
    );
    const names = new Map(collections.map((c) => [String(c.id), c.name]));
    const chartTitles = new Map(EXAMPLE_CHARTS.map((c) => [c.key, c.title]));
    let windowIndex = 0;
    let chartIndex = 0;
    const boxes = toGridLayout(start(layout)).flatMap((item): Box[] => {
      if (item.i === 'main') {
        const body = (
          <>
            <MapScene season="summer" crosshair />
            <Chip top>{t('gates.noViews.sketch.main')}</Chip>
            <SliceTimeline />
          </>
        );
        return [{ item, body }];
      }
      if (item.i === 'minimap') {
        const body = (
          <>
            <MapScene season="winter" />
            <span className="absolute left-1/2 top-1/2 h-1/4 w-1/3 -translate-x-1/2 -translate-y-1/2 rounded-[1px] border border-brand-700" />
            <Chip>{t('gates.noViews.sketch.minimap')}</Chip>
          </>
        );
        return [{ item, body }];
      }
      if (item.i === 'controls') {
        return [{ item, body: <ControlsBody label={t('gates.noViews.sketch.controls')} /> }];
      }
      const chartTitle = chartTitles.get(item.i);
      if (chartTitle !== undefined) {
        return [{ item, body: <ChartBody title={chartTitle} wave={chartIndex++} /> }];
      }
      const name = names.get(item.i);
      if (name === undefined) return [];
      const season = YEAR[windowIndex++ % YEAR.length];
      const body = (
        <>
          <MapScene season={season} />
          <Chip>{withoutYear(name)}</Chip>
        </>
      );
      return [{ item, body }];
    });
    return { boxes, rows };
  }, [campaign, layout, t]);
}

export function LayoutSketch({
  campaign,
  layout,
}: {
  campaign: CampaignOutFull;
  layout: StartingLayout;
}) {
  const { boxes, rows } = useBoxes(campaign, layout);
  return (
    <div
      aria-hidden
      className="relative aspect-[16/9] w-full overflow-hidden rounded-md border border-neutral-200 bg-neutral-100"
    >
      {boxes.map(({ item, body }) => (
        <div
          key={item.i}
          className="absolute overflow-hidden rounded-[3px] border border-neutral-300/70 shadow-sm"
          style={{
            left: `calc(${(item.x / GRID_COLS) * 100}% + 2px)`,
            top: `calc(${(item.y / rows) * 100}% + 2px)`,
            width: `calc(${(item.w / GRID_COLS) * 100}% - 4px)`,
            height: `calc(${(item.h / rows) * 100}% - 4px)`,
          }}
        >
          {body}
        </div>
      ))}
    </div>
  );
}
