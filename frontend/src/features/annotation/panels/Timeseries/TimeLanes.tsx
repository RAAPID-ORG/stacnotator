import {
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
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
  laneMarks,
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
import { useHotkeys } from '../../hotkeys';
import { timeAtX, xAtTime, type ChartFrame } from './chartData';

/** The imagery dates nearest a moment, for marks that snap to them. */
export type SnapTo = (time: number) => DaySpan | null;

/** A span to point out on the plot: the one under the pointer or being placed. */
export interface Guide extends DaySpan {
  color: string;
}

/** A mark being placed in a lane, or one of its edges being moved. `anchor` is
 *  where the drag began, `fixed` the edge that stays put when there is one. */
interface Drag {
  /** Where the time axis starts on screen. */
  origin: number;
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
  left: number;
  bottom: number;
}

function dragSpan(drag: Drag, snapTo: SnapTo | undefined): DaySpan {
  const dayAt = (time: number, edge: 'start' | 'end') =>
    snapTo?.(time)?.[edge] ?? isoDay(nearestDay(time));
  if (drag.lane.field.type === 'date') {
    const day = dayAt(drag.current, 'start');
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
  /** The lane a click or drag on the plot answers, by field id. */
  activeId: number | null;
  onActivate: (fieldId: number | null) => void;
  values: FormValues;
  /** Null while the answers can only be read. */
  onChange: ((values: FormValues) => void) | null;
  snapTo?: SnapTo;
  /** Show the imagery of this moment. */
  onVisit: (time: number) => void;
}

/**
 * The form's dated questions, answered where the time series is read: one lane
 * per field under the plot, on its time axis. A click marks a date and a drag
 * a period; a timeline asks which option the mark is, and a timeline with
 * fixed periods shows them as cells that each take one.
 *
 * Marks are placed in a lane, or - once a lane is made the active one - on the
 * plot itself, where the curve is. While a lane is active the plot's drag
 * belongs to it and panning takes Shift; with none active the chart is left
 * exactly as it was.
 */
export function TimeLanes({
  children,
  frame,
  lanes,
  activeId,
  onActivate,
  values,
  onChange,
  snapTo,
  onVisit,
}: TimeLanesProps) {
  const { t } = useTranslation('panels');
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [hovered, setHovered] = useState<Guide | null>(null);

  const active = (onChange && lanes.find((lane) => lane.field.id === activeId)) || null;
  const x = (day: string) => (frame ? xAtTime(frame, dayTime(day)) : 0);
  const box = (span: DaySpan) => ({
    left: x(span.start),
    width: Math.max(x(span.end) - x(span.start), 0),
  });

  const begin = (
    e: ReactPointerEvent<HTMLElement>,
    origin: number,
    start: Omit<Drag, 'origin' | 'anchor' | 'current'>
  ) => {
    if (!frame || !onChange || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const time = timeAtX(frame, e.clientX - origin);
    setChoice(null);
    setDrag({ ...start, origin, anchor: time, current: time });
  };

  const move = (e: ReactPointerEvent<HTMLElement>) => {
    if (frame && drag) setDrag({ ...drag, current: timeAtX(frame, e.clientX - drag.origin) });
  };

  /** Ask which option a span of `lane` is, in a menu opening over the plot. */
  const choose = (lane: Lane, span: DaySpan, mark: TimeMark | null) => {
    const root = rootRef.current;
    const track = root?.querySelector(`[data-time-lane-id="${lane.field.id}"]`);
    if (!root || !track) return;
    const [outer, inner] = [root.getBoundingClientRect(), track.getBoundingClientRect()];
    setChoice({
      lane,
      span,
      mark,
      left: inner.left - outer.left + Math.max(x(span.start), 0),
      bottom: outer.bottom - inner.top + 2,
    });
  };

  const finish = () => {
    if (!drag || !onChange) return;
    const { lane, mark } = drag;
    const span = dragSpan(drag, snapTo);
    setDrag(null);
    if (mark) onChange(changeMark(values, mark, span));
    else if (lane.kinds.length === 1)
      onChange(addMark(values, lane.kinds[0], span.start, span.end));
    else choose(lane, span, null);
    onVisit(drag.current);
  };

  const pick = (kind: MarkKind) => {
    if (!choice || !onChange) return;
    const { lane, span, mark } = choice;
    if (lane.periods) onChange(answerPeriod(values, kind, span));
    else if (mark) onChange(changeMark(values, mark, { kind }));
    else onChange(addMark(values, kind, span.start, span.end));
    setChoice(null);
  };

  /** On the plot, the active lane takes the press; Shift leaves it to the chart's pan. */
  const pressPlot = (e: ReactPointerEvent<HTMLElement>) => {
    if (!frame || !active || active.periods || e.shiftKey) return;
    const origin = e.currentTarget.getBoundingClientRect().left + frame.left;
    begin(e, origin, { lane: active, mark: null, fixed: null });
  };

  /** Fixed periods are not drawn: a click on the plot answers the one under it. */
  const clickPlot = (e: ReactMouseEvent<HTMLElement>) => {
    if (!frame || !active?.periods || e.shiftKey) return;
    const origin = e.currentTarget.getBoundingClientRect().left + frame.left;
    const day = isoDay(timeAtX(frame, e.clientX - origin));
    const period = active.periods.find((p) => p.start <= day && day <= p.end);
    if (!period) return;
    const answer = laneMarks(active, values).find((mark) => sameSpan(mark, period));
    choose(active, period, answer ?? null);
  };

  const guide: Guide | null = drag
    ? { ...dragSpan(drag, snapTo), color: drag.lane.kinds[0].color }
    : choice
      ? { ...choice.span, color: choice.mark?.kind.color ?? '#737373' }
      : hovered;

  return (
    <div
      ref={rootRef}
      data-time-lanes
      className="relative flex min-h-0 flex-1 flex-col select-none"
    >
      <div
        data-time-plot
        className={`relative min-h-16 w-full flex-1 ${active ? 'touch-none' : ''}`}
        onPointerDown={pressPlot}
        onClick={clickPlot}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={() => setDrag(null)}
      >
        {children}
        {frame && (
          <div
            className="pointer-events-none absolute overflow-hidden"
            style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height }}
          >
            {guide && (
              <span
                className="absolute inset-y-0 border-x"
                style={{
                  ...box(guide),
                  minWidth: 1,
                  borderColor: guide.color,
                  backgroundColor: `${guide.color}1a`,
                }}
              />
            )}
            {active && !drag && !choice && (
              <span className="absolute bottom-0.5 left-1/2 max-w-full -translate-x-1/2 truncate rounded bg-white/85 px-1 text-[9px] text-neutral-500">
                {t(
                  active.periods
                    ? 'timeLanes.hintPeriods'
                    : active.field.type === 'date'
                      ? 'timeLanes.hintDate'
                      : 'timeLanes.hintPeriod'
                )}
              </span>
            )}
          </div>
        )}
      </div>

      {frame && lanes.length > 0 && (
        <div className="flex max-h-36 flex-shrink-0 flex-col gap-0.5 overflow-y-auto [scrollbar-width:thin]">
          {lanes.map((lane) => {
            const { field } = lane;
            const marks = laneMarks(lane, values);
            const dragging = drag?.lane === lane ? drag : null;
            const placing = dragging && dragSpan(dragging, snapTo);
            const pending =
              choice?.lane === lane && !choice.mark && !lane.periods ? choice.span : null;
            const ghost = placing ?? pending;
            const single = field.type !== 'timeline';
            const status = placing
              ? spanDates(placing)
              : lane.periods
                ? t('timeLanes.answered', { done: marks.length, total: lane.periods.length })
                : single && marks[0]
                  ? spanDates(marks[0])
                  : !onChange
                    ? t('timeLanes.readOnly')
                    : marks.length === 0
                      ? t(field.type === 'date' ? 'timeLanes.clickDate' : 'timeLanes.dragPeriod')
                      : '';
            const isActive = active === lane;
            const point = (span: DaySpan, color: string) => ({
              onPointerEnter: () => setHovered({ ...span, color }),
              onPointerLeave: () => setHovered(null),
            });
            const origin = (e: ReactPointerEvent<HTMLElement>) =>
              e.currentTarget
                .closest<HTMLElement>('[data-time-lane-track]')
                ?.getBoundingClientRect().left ?? 0;

            return (
              <div
                key={field.id}
                data-time-lane={field.title}
                style={{ paddingLeft: frame.left, width: frame.left + frame.width }}
              >
                <div className="flex h-3.5 items-center gap-1 text-[9px] leading-none">
                  <button
                    type="button"
                    aria-pressed={isActive}
                    disabled={!onChange}
                    title={t('timeLanes.activate', { name: field.title })}
                    className={`flex min-w-0 items-center gap-1 font-medium uppercase tracking-wider enabled:cursor-pointer ${
                      isActive
                        ? 'text-brand-700'
                        : 'text-neutral-500 enabled:hover:text-neutral-800'
                    }`}
                    onClick={() => onActivate(isActive ? null : field.id)}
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
                    {status}
                  </span>
                  {single && marks[0] && onChange && (
                    <button
                      type="button"
                      aria-label={t('timeLanes.clear', { name: field.title })}
                      title={t('timeLanes.clear', { name: field.title })}
                      className="rounded text-neutral-400 hover:bg-neutral-100 hover:text-red-600 cursor-pointer"
                      onClick={() => onChange(removeMark(values, marks[0]))}
                    >
                      <IconClose className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>

                <div
                  data-time-lane-track
                  data-time-lane-id={field.id}
                  className={`relative h-3.5 overflow-hidden rounded-sm touch-none ${
                    isActive ? 'bg-brand-50 ring-1 ring-inset ring-brand-500/50' : 'bg-neutral-100'
                  } ${onChange && !lane.periods ? 'cursor-crosshair' : ''}`}
                  onPointerDown={(e) =>
                    !lane.periods && begin(e, origin(e), { lane, mark: null, fixed: null })
                  }
                  onPointerMove={move}
                  onPointerUp={finish}
                  onPointerCancel={() => setDrag(null)}
                >
                  {lane.periods?.map((period) => {
                    const mark = marks.find((m) => sameSpan(m, period)) ?? null;
                    const label = periodLabel(period);
                    return (
                      <button
                        key={period.start}
                        type="button"
                        data-time-period={label}
                        disabled={!onChange}
                        title={`${label}: ${mark?.kind.name ?? t('timeLanes.unanswered')}`}
                        className={`absolute inset-y-0 flex items-center gap-1 overflow-hidden rounded-sm border px-1 text-[9px] leading-none whitespace-nowrap enabled:cursor-pointer ${
                          mark
                            ? 'border-transparent font-semibold text-white'
                            : 'border-dashed border-neutral-300 bg-white text-neutral-500 enabled:hover:border-neutral-400'
                        }`}
                        style={{ ...box(period), backgroundColor: mark?.kind.color }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => choose(lane, period, mark)}
                        {...point(period, mark?.kind.color ?? '#737373')}
                      >
                        <span className={mark ? 'font-normal opacity-80' : ''}>{label}</span>
                        {mark?.kind.name}
                      </button>
                    );
                  })}

                  {!lane.periods &&
                    marks
                      .filter((mark) => mark !== dragging?.mark)
                      .map((mark) => {
                        const isDate = mark.start === mark.end;
                        const { color, name } = mark.kind;
                        const edge = (side: 'start' | 'end') =>
                          onChange && (
                            <span
                              data-time-mark-edge={side}
                              className="absolute inset-y-0 w-1.5 cursor-ew-resize"
                              style={{ [side === 'start' ? 'left' : 'right']: 0 }}
                              onPointerDown={(e) =>
                                begin(e, origin(e), {
                                  lane,
                                  mark,
                                  fixed: side === 'start' ? mark.end : mark.start,
                                })
                              }
                            />
                          );
                        return (
                          <div
                            key={`${mark.start}:${mark.end}:${mark.kind.option}`}
                            data-time-mark={name}
                            title={`${name}: ${spanDates(mark)}`}
                            className={`absolute inset-y-0 flex items-center text-[9px] font-semibold leading-none whitespace-nowrap ${
                              isDate
                                ? 'border-l-2 pl-1'
                                : 'overflow-hidden rounded-sm px-1.5 text-white'
                            } ${!single && onChange ? 'cursor-pointer' : ''}`}
                            style={
                              isDate
                                ? { left: x(mark.start), borderColor: color, color }
                                : { ...box(mark), backgroundColor: color }
                            }
                            onPointerDown={(e) => !single && e.stopPropagation()}
                            onClick={() => !single && onChange && choose(lane, mark, mark)}
                            {...point(mark, color)}
                          >
                            {!single && name}
                            {!isDate && edge('start')}
                            {!isDate && edge('end')}
                          </div>
                        );
                      })}

                  {ghost && (
                    <span
                      className="pointer-events-none absolute inset-y-0 rounded-sm border border-dashed"
                      style={{
                        ...box(ghost),
                        minWidth: 2,
                        borderColor: lane.kinds[0].color,
                        backgroundColor: `${lane.kinds[0].color}33`,
                      }}
                    />
                  )}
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
  // Shadows the page's Escape, which would otherwise also close the draft.
  useHotkeys([{ key: 'escape', run: onClose }], [onClose]);
  const period = choice.lane.periods?.find((p) => sameSpan(p, choice.span));

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={choice.lane.field.title}
      className="absolute z-20 max-h-48 min-w-36 overflow-y-auto rounded-lg border border-neutral-200 bg-white py-1 shadow-lg"
      style={{ left: choice.left, bottom: choice.bottom }}
    >
      <div className="px-2.5 pb-1 text-[10px] tabular-nums text-neutral-500">
        {period ? periodLabel(period) : spanDates(choice.span)}
      </div>
      {choice.lane.kinds.map((kind) => {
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
    </div>
  );
}
