import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useDismissOnOutside } from '~/shared/hooks/useDismissOnOutside';
import { IconCheck, IconClose } from '~/shared/ui/Icons';
import type { FormValues } from '../../campaign/annotation';
import {
  addMark,
  answerPeriod,
  changeMark,
  dayTime,
  isoDay,
  isOneDay,
  kindsFor,
  laneMarks,
  markRows,
  nearestDay,
  periodLabel,
  removeMark,
  sameSpan,
  spanDates,
  type DaySpan,
  type Lane,
  type MarkKind,
  type TimeMark,
} from '../../campaign/timeMarks';
import { timeAtX, xAtTime, type ChartFrame } from './chartData';

/** The imagery dates nearest a moment, for marks that snap to them. */
export type SnapTo = (time: number) => DaySpan | null;

/** A span to point out on the plot: the one under the pointer or being placed. */
export interface Guide extends DaySpan {
  color: string;
  /** Named at its top: the dates about to be marked, or the period pointed at. */
  label?: string;
  /** Drawn heavier: a fixed period the pointer is over. */
  strong?: boolean;
}

const laneHint = ({ kinds }: Lane) =>
  kinds.every((kind) => kind.single)
    ? 'timeLanes.hintDate'
    : kinds.some((kind) => kind.single)
      ? 'timeLanes.hintPeriod'
      : 'timeLanes.hintRange';

/** The height of one row of marks in a lane. */
const ROW = 14;
const UNANSWERED = '#737373';
/** How far the pointer may stray, in pixels, and still click rather than drag. */
const CLICK_SLACK = 3;
const MENU_WIDTH = 144;
const MENU_MARGIN = 8;
const MENU_MAX_HEIGHT = 320;
/** How near an existing mark's edge, in pixels, a new mark starts on its date. */
const JOIN_REACH = 5;

/** A mark being placed on the plot, or one of its edges being moved. `anchor`
 *  is where the drag began, `fixed` the edge that stays put when there is one. */
interface Drag {
  /** Where the time axis starts on screen. */
  origin: number;
  pressedAt: number;
  moved: boolean;
  lane: Lane;
  mark: TimeMark | null;
  anchor: number;
  fixed: string | null;
  current: number;
}

/** The choice of option for a span of a timeline: a mark already there, a
 *  fixed period, or one just dragged out and not yet saved. */
interface Choice {
  lane: Lane;
  span: DaySpan;
  mark: TimeMark | null;
  /** In the window the plot is in, which hosts the menu so no panel clips it. */
  left: number;
  top: number;
  maxHeight: number;
  host: HTMLElement;
}

function dragSpan(
  drag: Pick<Drag, 'lane' | 'anchor' | 'current' | 'fixed' | 'moved' | 'mark'>,
  snapTo: SnapTo | undefined
): DaySpan {
  const dayAt = (time: number, edge: 'start' | 'end') =>
    snapTo?.(time)?.[edge] ?? isoDay(nearestDay(time));
  // A click places one date where the lane takes dates, and otherwise the days
  // it snaps to; a drag spans a period where the lane takes periods.
  const { kinds } = drag.lane;
  const placesOneDate = drag.mark
    ? drag.mark.kind.single
    : drag.moved
      ? kinds.every((kind) => kind.single)
      : kinds.some((kind) => kind.single);
  if (placesOneDate) {
    const day = drag.fixed ?? dayAt(drag.current, 'start');
    return { start: day, end: day };
  }
  const forward = drag.current >= drag.anchor;
  const from = drag.fixed ?? dayAt(drag.anchor, forward ? 'start' : 'end');
  const to = dayAt(drag.current, forward ? 'end' : 'start');
  return from <= to ? { start: from, end: to } : { start: to, end: from };
}

export interface TimeLanesProps {
  /** The chart's canvas. */
  children: ReactNode;
  /** Null until the chart has laid itself out; the lanes share its time axis. */
  frame: ChartFrame | null;
  lanes: Lane[];
  /** Offer the lanes in a menu under the plot, in place of listing them. */
  asMenu: boolean;
  /** The lane a click or drag on the plot answers, by field id. */
  activeId: number | null;
  onActivate: (fieldId: number | null) => void;
  values: FormValues;
  /** Null while the answers can only be read. */
  onChange: ((values: FormValues) => void) | null;
  snapTo?: SnapTo;
}

/**
 * The form's dated questions, answered where the time series is read. Each
 * field has a lane under the plot, on its time axis, showing what it holds;
 * a narrow panel can list them in a menu instead. Selecting a lane shows its
 * marks over the plot, where a Shift+click marks a date and a Shift+drag a
 * period. A timeline asks which option a mark is, a Shift+click on a mark
 * changes or removes it, and one with fixed periods takes an option per period.
 *
 * Without Shift the chart is left as it always is: a click shows imagery and
 * a drag pans, whether or not a lane is selected.
 */
export function TimeLanes({
  children,
  frame,
  lanes,
  asMenu,
  activeId,
  onActivate,
  values,
  onChange,
  snapTo,
}: TimeLanesProps) {
  const { t } = useTranslation('panels');
  const [drag, setDrag] = useState<Drag | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [hovered, setHovered] = useState<Guide | null>(null);
  const shiftHeld = useShiftHeld();
  /** Where the pointer is on the time axis, in pixels, while it is over the plot. */
  const [pointer, setPointer] = useState<number | null>(null);

  const active = (onChange && lanes.find((lane) => lane.field.id === activeId)) || null;
  const activeMarks = active ? laneMarks(active, values) : [];
  const x = (day: string) => (frame ? xAtTime(frame, dayTime(day)) : 0);
  const box = (span: DaySpan) => ({
    left: x(span.start),
    width: Math.max(x(span.end) - x(span.start), 0),
  });
  const axisX = (e: { clientX: number; currentTarget: Element }) =>
    e.clientX - e.currentTarget.getBoundingClientRect().left - (frame?.left ?? 0);

  /** What a click at this point of the time axis edits: the narrowest mark of
   *  the selected timeline there, or its fixed period. */
  const editableAt = (at: number): DaySpan | null => {
    const within = (span: DaySpan) =>
      x(span.start) - CLICK_SLACK <= at && at <= x(span.end) + CLICK_SLACK;
    if (active?.periods) return active.periods.find(within) ?? null;
    if (active?.field.type !== 'timeline') return null;
    const hits = activeMarks.filter(within);
    const days = (span: DaySpan) => dayTime(span.end) - dayTime(span.start);
    return hits.sort((a, b) => days(a) - days(b))[0] ?? null;
  };

  /** The edge of a mark of the selected timeline next to this point, so the
   *  next mark can start exactly where the last one ended. */
  const edgeNear = (at: number): string | null => {
    if (active?.field.type !== 'timeline' || active.periods) return null;
    const edges = activeMarks.flatMap((mark) => [mark.start, mark.end]);
    const reach = (day: string) => Math.abs(x(day) - at);
    const nearest = edges.sort((a, b) => reach(a) - reach(b))[0];
    return nearest !== undefined && reach(nearest) <= JOIN_REACH ? nearest : null;
  };

  const begin = (
    e: ReactPointerEvent<HTMLElement>,
    mark: TimeMark | null,
    fixed: string | null
  ) => {
    const plot = e.currentTarget.closest('[data-time-plot]');
    if (!frame || !active || !plot || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const origin = plot.getBoundingClientRect().left + frame.left;
    const time = timeAtX(frame, e.clientX - origin);
    setChoice(null);
    setDrag({
      lane: active,
      mark,
      fixed,
      origin,
      pressedAt: e.clientX,
      moved: false,
      anchor: time,
      current: time,
    });
  };

  const move = (e: ReactPointerEvent<HTMLElement>) => {
    if (!frame) return;
    if (!drag) return setPointer(active ? axisX(e) : null);
    setDrag({
      ...drag,
      moved: drag.moved || Math.abs(e.clientX - drag.pressedAt) > CLICK_SLACK,
      current: timeAtX(frame, e.clientX - drag.origin),
    });
  };

  /** Ask which option a span of `lane` is, in a menu where the pointer is. */
  const choose = (
    e: { clientX: number; clientY: number; currentTarget: Element },
    lane: Lane,
    span: DaySpan,
    mark: TimeMark | null
  ) => {
    const host = e.currentTarget.ownerDocument;
    const view = host.defaultView ?? window;
    const maxHeight = Math.min(MENU_MAX_HEIGHT, view.innerHeight - 2 * MENU_MARGIN);
    // A row per option, the dates above them and Remove below.
    const height = Math.min((lane.kinds.length + 2) * 24 + 8, maxHeight);
    setChoice({
      lane,
      span,
      mark,
      host: host.body,
      maxHeight,
      left: Math.max(Math.min(e.clientX, view.innerWidth - MENU_WIDTH - MENU_MARGIN), MENU_MARGIN),
      top: Math.max(Math.min(e.clientY + 4, view.innerHeight - height - MENU_MARGIN), MENU_MARGIN),
    });
  };

  const finish = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag || !onChange) return;
    const { lane, mark } = drag;
    const span = dragSpan(drag, snapTo);
    const clicked = !mark && !drag.moved ? editableAt(axisX(e)) : null;
    setDrag(null);
    // A period is never left as one day, nor a date stretched into a period.
    const fits = kindsFor(lane, span);
    if (clicked) choose(e, lane, clicked, activeMarks.find((m) => sameSpan(m, clicked)) ?? null);
    else if (mark) {
      if (fits.includes(mark.kind)) onChange(changeMark(values, mark, span));
    } else if (fits.length === 1) onChange(addMark(values, fits[0], span.start, span.end));
    else if (fits.length > 1) choose(e, lane, span, null);
  };

  const pick = (kind: MarkKind) => {
    if (!choice || !onChange) return;
    const { lane, span, mark } = choice;
    if (mark?.kind === kind) onChange(removeMark(values, mark));
    else if (lane.periods) onChange(answerPeriod(values, kind, span));
    else if (mark) onChange(changeMark(values, mark, { kind }));
    else onChange(addMark(values, kind, span.start, span.end));
    setChoice(null);
  };

  /** With Shift the selected lane takes the press; without, the chart does. */
  const pressPlot = (e: ReactPointerEvent<HTMLElement>) => {
    if (active && !active.periods && e.shiftKey) begin(e, null, edgeNear(axisX(e)));
  };

  /** Fixed periods are not drawn: a Shift+click on the plot answers the one under it. */
  const clickPlot = (e: ReactMouseEvent<HTMLElement>) => {
    if (!active?.periods || !e.shiftKey) return;
    const period = editableAt(axisX(e));
    if (period) choose(e, active, period, activeMarks.find((m) => sameSpan(m, period)) ?? null);
  };

  /** A timeline's mark has no colour until its option is picked. */
  const placingColor = active?.kinds.length === 1 ? active.kinds[0].color : UNANSWERED;
  const aiming = shiftHeld || drag !== null;
  const underPointer = pointer === null || !aiming ? null : editableAt(pointer);
  /** What a click here would mark: the line that stands in for the cursor. */
  const joined = pointer === null || !aiming ? null : edgeNear(pointer);
  const pointerTime = frame && pointer !== null ? timeAtX(frame, pointer) : null;
  const aim = joined
    ? { start: joined, end: joined }
    : active && aiming && pointerTime !== null && !underPointer && !active.periods
      ? dragSpan(
          {
            lane: active,
            anchor: pointerTime,
            current: pointerTime,
            fixed: null,
            moved: false,
            mark: null,
          },
          snapTo
        )
      : null;
  const dated = (span: DaySpan): Guide => ({
    ...span,
    color: placingColor,
    label: spanDates(span),
  });
  const pointedPeriod = (): Guide | null => {
    const at = active?.periods && pointer !== null ? editableAt(pointer) : null;
    const period = active?.periods?.find((p) => at && sameSpan(p, at));
    if (!period) return null;
    const answer = activeMarks.find((m) => sameSpan(m, period))?.kind;
    const label = periodLabel(period);
    return {
      ...period,
      color: answer?.color ?? UNANSWERED,
      label: answer ? `${label}: ${answer.name}` : label,
      strong: true,
    };
  };
  const guide: Guide | null = drag
    ? dated(dragSpan(drag, snapTo))
    : choice
      ? { ...choice.span, color: choice.mark?.kind.color ?? UNANSWERED }
      : aim
        ? dated(aim)
        : (pointedPeriod() ?? hovered);

  const statusOf = (lane: Lane, marks: TimeMark[]) =>
    drag && lane === active
      ? spanDates(dragSpan(drag, snapTo))
      : lane.periods
        ? t('timeLanes.answered', { done: marks.length, total: lane.periods.length })
        : lane.field.type !== 'timeline' && marks[0]
          ? spanDates(marks[0])
          : !onChange
            ? t('timeLanes.readOnly')
            : marks.length === 0
              ? t('timeLanes.unanswered')
              : '';

  /** A date or date range holds one answer, cleared here; a timeline's marks
   *  are removed one by one on the plot. */
  const clearButton = (lane: Lane, marks: TimeMark[]) =>
    lane.field.type !== 'timeline' &&
    marks[0] &&
    onChange && (
      <button
        type="button"
        aria-label={t('timeLanes.clear', { name: lane.field.title })}
        title={t('timeLanes.clear', { name: lane.field.title })}
        className="rounded text-neutral-400 hover:bg-neutral-100 hover:text-red-600 cursor-pointer"
        onClick={(e) => {
          e.stopPropagation();
          onChange(removeMark(values, marks[0]));
        }}
      >
        <IconClose className="h-2.5 w-2.5" />
      </button>
    );

  return (
    <div data-time-lanes className="relative flex min-h-0 flex-1 flex-col select-none">
      <div
        data-time-plot
        className={`relative min-h-16 w-full flex-1 ${
          underPointer && !joined && !drag
            ? '[&>canvas]:cursor-pointer!'
            : active && aiming
              ? '[&>canvas]:cursor-default!'
              : ''
        }`}
        onPointerDown={pressPlot}
        onClick={clickPlot}
        onPointerMove={move}
        onPointerLeave={() => setPointer(null)}
        onPointerUp={finish}
        onPointerCancel={() => setDrag(null)}
      >
        {children}
        {frame && (
          <div
            className="pointer-events-none absolute overflow-hidden"
            style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height }}
          >
            {active?.periods?.map((period, index) => {
              const color = activeMarks.find((m) => sameSpan(m, period))?.kind.color;
              // Unanswered periods alternate in shade, so each reads as its own cell.
              const shade = index % 2 === 0 ? '0f' : '05';
              return (
                <span
                  key={period.start}
                  data-plot-period={periodLabel(period)}
                  className="absolute inset-y-0 border-x"
                  style={{
                    ...box(period),
                    borderColor: color ?? `${UNANSWERED}66`,
                    backgroundColor: color ? `${color}1f` : `${UNANSWERED}${shade}`,
                  }}
                />
              );
            })}

            {active &&
              !active.periods &&
              activeMarks.map((mark) => {
                if (drag?.mark && drag.mark.entry === mark.entry) return null;
                const { color, name } = mark.kind;
                // A flat bar across the top of each edge is the grip that moves
                // it. The rest of the edge is left free, so the next mark can
                // start right against it.
                const edge = (side: 'start' | 'end') => (
                  <span
                    data-plot-mark-edge={side}
                    title={t('timeLanes.moveEdge')}
                    className="pointer-events-auto absolute top-0 flex h-2.5 w-3.5 cursor-ew-resize justify-center"
                    style={{ [side === 'start' ? 'left' : 'right']: -7.5 }}
                    onPointerDown={(e) => begin(e, mark, side === 'start' ? mark.end : mark.start)}
                  >
                    <span
                      className="h-[3px] w-full rounded-b-sm"
                      style={{ backgroundColor: color }}
                    />
                  </span>
                );
                return (
                  <span
                    key={`${mark.start}:${mark.end}:${mark.kind.option}`}
                    data-plot-mark={name}
                    className="absolute inset-y-0 border-x"
                    style={{
                      ...box(mark),
                      minWidth: 1,
                      borderColor: color,
                      backgroundColor: `${color}14`,
                    }}
                  >
                    {mark.start !== mark.end && edge('start')}
                    {mark.start !== mark.end && edge('end')}
                  </span>
                );
              })}

            {guide && (
              <span
                data-plot-guide
                className={`absolute inset-y-0 ${guide.strong ? 'border-x-2' : 'border-x'}`}
                style={{
                  ...box(guide),
                  minWidth: 1,
                  borderColor: guide.color,
                  backgroundColor: `${guide.color}${guide.strong ? '33' : '1a'}`,
                }}
              >
                {guide.label && (
                  <span
                    className={`absolute top-0 rounded-b-sm px-1 py-px text-[9px] leading-none whitespace-nowrap tabular-nums text-white ${
                      x(guide.start) > frame.width / 2 ? 'right-0' : 'left-0'
                    }`}
                    style={{ backgroundColor: guide.color }}
                  >
                    {guide.label}
                  </span>
                )}
              </span>
            )}
            {active && !active.periods && activeMarks.length === 0 && !drag && !choice && (
              <span className="absolute bottom-0.5 left-1/2 max-w-full -translate-x-1/2 truncate rounded bg-white/85 px-1 text-[9px] text-neutral-500">
                {t(laneHint(active))}
              </span>
            )}
          </div>
        )}
      </div>

      {frame && lanes.length > 0 && asMenu && (
        <div
          className="flex h-5 flex-shrink-0 items-center gap-1.5 text-[9px] leading-none"
          style={{ paddingLeft: frame.left }}
        >
          <select
            aria-label={t('timeLanes.pickLane')}
            title={t('timeLanes.pickLane')}
            value={active?.field.id ?? ''}
            disabled={!onChange}
            className="h-4.5 max-w-[45%] rounded border border-neutral-300 bg-white px-0.5 text-[10px] text-neutral-800 disabled:opacity-60"
            onChange={(e) => onActivate(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">{t('timeLanes.noLane')}</option>
            {lanes.map(({ field }) => (
              <option key={field.id} value={field.id}>
                {field.required ? `${field.title} *` : field.title}
              </option>
            ))}
          </select>
          {active && (
            <>
              <span data-time-lane-status className="shrink-0 tabular-nums text-neutral-400">
                {statusOf(active, activeMarks)}
              </span>
              {clearButton(active, activeMarks)}
              {active.field.type === 'timeline' && (
                <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-neutral-600">
                  {active.kinds.map((kind) => (
                    <span key={kind.option} className="flex items-center gap-0.5">
                      <span
                        className="h-1.5 w-1.5 rounded-sm"
                        style={{ backgroundColor: kind.color }}
                      />
                      {kind.name}
                    </span>
                  ))}
                </span>
              )}
            </>
          )}
        </div>
      )}

      {frame && lanes.length > 0 && !asMenu && (
        <div className="flex max-h-36 min-h-7 flex-col gap-0.5 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
          {lanes.map((lane) => {
            const { field } = lane;
            const isActive = active === lane;
            const marks = laneMarks(lane, values);
            const rows = markRows(marks);
            const point = (span: DaySpan, color: string) => ({
              onPointerEnter: () => setHovered({ ...span, color }),
              onPointerLeave: () => setHovered(null),
            });

            return (
              <div
                key={field.id}
                data-time-lane={field.title}
                className={`shrink-0 ${onChange ? 'cursor-pointer' : ''}`}
                style={{ paddingLeft: frame.left, width: frame.left + frame.width }}
                onClick={() => onChange && onActivate(isActive ? null : field.id)}
              >
                <div className="flex h-3.5 items-center gap-1 text-[9px] leading-none">
                  <button
                    type="button"
                    aria-pressed={isActive}
                    disabled={!onChange}
                    title={t('timeLanes.activate', { name: field.title })}
                    className={`flex min-w-0 items-center gap-1 font-medium uppercase tracking-wider enabled:cursor-pointer ${
                      isActive ? 'text-brand-700' : 'text-neutral-500'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full border ${
                        isActive ? 'border-brand-600 bg-brand-600' : 'border-neutral-400'
                      }`}
                    />
                    <span className="truncate">{field.title}</span>
                  </button>
                  {field.required && <span className="text-red-500">*</span>}
                  <span data-time-lane-status className="truncate tabular-nums text-neutral-400">
                    {statusOf(lane, marks)}
                  </span>
                  {clearButton(lane, marks)}
                </div>

                <div
                  data-time-lane-track
                  className={`relative overflow-hidden rounded-sm ${
                    isActive ? 'bg-brand-50 ring-1 ring-inset ring-brand-500/50' : 'bg-neutral-100'
                  }`}
                  style={{ height: (Math.max(...rows, 0) + 1) * ROW }}
                >
                  {lane.periods?.map((period) => {
                    const mark = marks.find((m) => sameSpan(m, period));
                    const label = periodLabel(period);
                    return (
                      <span
                        key={period.start}
                        data-time-period={label}
                        title={`${label}: ${mark?.kind.name ?? t('timeLanes.unanswered')}`}
                        className={`absolute inset-y-0 flex items-center gap-1 overflow-hidden rounded-sm border px-1 text-[9px] leading-none whitespace-nowrap ${
                          mark
                            ? 'border-transparent font-semibold text-white'
                            : 'border-dashed border-neutral-300 bg-white text-neutral-500'
                        }`}
                        style={{ ...box(period), backgroundColor: mark?.kind.color }}
                        {...point(period, mark?.kind.color ?? UNANSWERED)}
                      >
                        <span className={mark ? 'font-normal opacity-80' : ''}>{label}</span>
                        {mark?.kind.name}
                      </span>
                    );
                  })}

                  {!lane.periods &&
                    marks.map((mark, index) => {
                      const isDate = mark.start === mark.end;
                      const { color, name } = mark.kind;
                      return (
                        <span
                          key={`${mark.start}:${mark.end}:${mark.kind.option}`}
                          data-time-mark={name}
                          title={`${name}: ${spanDates(mark)}`}
                          className={`absolute flex items-center text-[9px] font-semibold leading-none whitespace-nowrap ${
                            isDate
                              ? 'border-l-2 pl-1'
                              : 'overflow-hidden rounded-sm px-1.5 text-white'
                          }`}
                          style={{
                            top: rows[index] * ROW,
                            height: ROW,
                            ...(isDate
                              ? { left: x(mark.start), borderColor: color, color }
                              : { ...box(mark), backgroundColor: color }),
                          }}
                          {...point(mark, color)}
                        >
                          {field.type === 'timeline' && name}
                        </span>
                      );
                    })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {choice && (
        <OptionMenu choice={choice} onPick={pick} onClose={() => setChoice(null)}>
          {choice.mark && onChange && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center border-t border-neutral-100 px-2.5 py-1 text-left text-[11px] text-red-600 hover:bg-neutral-50 cursor-pointer"
              onClick={() => {
                if (choice.mark) onChange(removeMark(values, choice.mark));
                setChoice(null);
              }}
            >
              {t(choice.lane.periods ? 'timeLanes.clearAnswer' : 'timeLanes.remove')}
            </button>
          )}
        </OptionMenu>
      )}
    </div>
  );
}

/** Whether Shift is down, so the plot can show what a Shift+click would mark
 *  before the pointer moves again. */
function useShiftHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setHeld(e.shiftKey);
    const release = () => setHeld(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', release);
    };
  }, []);
  return held;
}

function OptionMenu({
  choice,
  onPick,
  onClose,
  children,
}: {
  choice: Choice;
  onPick: (kind: MarkKind) => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDismissOnOutside(ref, onClose, true);
  // Escape closes the menu only: caught before the page's keys, which would
  // also release the lane or close the draft.
  useEffect(() => {
    const claimEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', claimEscape, true);
    return () => document.removeEventListener('keydown', claimEscape, true);
  }, [onClose]);
  const period = choice.lane.periods?.find((p) => sameSpan(p, choice.span));

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={choice.lane.field.title}
      className="fixed z-[10000] min-w-36 overflow-y-auto rounded-lg border border-neutral-200 bg-white py-1 shadow-lg [scrollbar-width:thin]"
      style={{ left: choice.left, top: choice.top, maxHeight: choice.maxHeight }}
    >
      <div className="px-2.5 pb-1 text-[10px] tabular-nums text-neutral-500">
        {period ? periodLabel(period) : spanDates(choice.span)}
      </div>
      {kindsFor(choice.lane, choice.span).map((kind) => {
        const current = choice.mark?.kind === kind;
        return (
          <button
            key={kind.option}
            type="button"
            role="menuitemradio"
            aria-checked={current}
            className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-[11px] text-neutral-700 hover:bg-neutral-50 cursor-pointer"
            onClick={() => onPick(kind)}
          >
            <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: kind.color }} />
            <span className={`truncate ${current ? 'font-semibold' : ''}`}>{kind.name}</span>
            {current && <IconCheck className="ml-auto h-3 w-3 text-brand-600" />}
          </button>
        );
      })}
      {children}
    </div>,
    choice.host
  );
}
