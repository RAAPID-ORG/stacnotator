import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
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
  top: number;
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
  /** Null until the chart has laid itself out; the lanes share its time axis. */
  frame: ChartFrame | null;
  lanes: Lane[];
  values: FormValues;
  /** Null while the answers can only be read. */
  onChange: ((values: FormValues) => void) | null;
  snapTo?: SnapTo;
  /** Show the imagery of this moment. */
  onVisit: (time: number) => void;
  onGuide: (guide: Guide | null) => void;
}

/**
 * The form's dated questions, answered where the time series is read: one lane
 * per field over the plot's own time axis. A click in a lane marks a date and
 * a drag a period; a timeline asks which option the mark is, and a timeline
 * with fixed periods shows them as cells that each take one.
 *
 * The lanes sit beside the plot instead of over it, so marking never competes
 * with the chart's own click, pan and zoom.
 */
export function TimeLanes({
  frame,
  lanes,
  values,
  onChange,
  snapTo,
  onVisit,
  onGuide,
}: TimeLanesProps) {
  const { t } = useTranslation('panels');
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);

  if (!frame || lanes.length === 0) return null;

  const timeOf = (e: ReactPointerEvent<HTMLElement>, track: HTMLElement) =>
    timeAtX(frame, e.clientX - track.getBoundingClientRect().left);

  const begin = (e: ReactPointerEvent<HTMLElement>, start: Omit<Drag, 'anchor' | 'current'>) => {
    const track = e.currentTarget.closest<HTMLElement>('[data-time-lane-track]');
    if (!track || !onChange || e.button !== 0) return;
    e.stopPropagation();
    track.setPointerCapture(e.pointerId);
    const time = timeOf(e, track);
    setChoice(null);
    setDrag({ ...start, anchor: time, current: time });
  };

  const choose = (lane: Lane, span: DaySpan, mark: TimeMark | null, track: HTMLElement) => {
    const root = rootRef.current?.getBoundingClientRect();
    const box = track.getBoundingClientRect();
    if (!root) return;
    const left = box.left - root.left + Math.max(xAtTime(frame, dayTime(span.start)), 0);
    setChoice({ lane, span, mark, left, top: box.bottom - root.top + 2 });
    onGuide({ ...span, color: mark?.kind.color ?? '#737373' });
  };

  const finish = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag || !onChange) return;
    const { lane, mark } = drag;
    const span = dragSpan(drag, snapTo);
    setDrag(null);
    onGuide(null);
    if (mark) onChange(changeMark(values, mark, span));
    else if (lane.kinds.length === 1)
      onChange(addMark(values, lane.kinds[0], span.start, span.end));
    else choose(lane, span, null, e.currentTarget);
    onVisit(drag.current);
  };

  const pick = (kind: MarkKind) => {
    if (!choice || !onChange) return;
    const { lane, span, mark } = choice;
    if (lane.periods) onChange(answerPeriod(values, kind, span));
    else if (mark) onChange(changeMark(values, mark, { kind }));
    else onChange(addMark(values, kind, span.start, span.end));
    closeChoice();
  };

  const closeChoice = () => {
    setChoice(null);
    onGuide(null);
  };

  return (
    <div ref={rootRef} data-time-lanes className="relative flex-shrink-0 mb-1 select-none">
      <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto [scrollbar-width:thin]">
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
          const x = (day: string) => xAtTime(frame, dayTime(day));
          const box = (span: DaySpan) => ({
            left: x(span.start),
            width: Math.max(x(span.end) - x(span.start), 0),
          });
          const point = (span: DaySpan, color: string) => ({
            onPointerEnter: () => !drag && !choice && onGuide({ ...span, color }),
            onPointerLeave: () => !drag && !choice && onGuide(null),
          });

          return (
            <div
              key={field.id}
              data-time-lane={field.title}
              style={{ paddingLeft: frame.left, width: frame.left + frame.width }}
            >
              <div className="flex h-3.5 items-center gap-1 text-[9px] leading-none">
                <span className="truncate font-medium uppercase tracking-wider text-neutral-500">
                  {field.title}
                </span>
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
                className={`relative h-3.5 overflow-hidden rounded-sm bg-neutral-100 touch-none ${
                  onChange && !lane.periods ? 'cursor-crosshair' : ''
                }`}
                onPointerDown={(e) => !lane.periods && begin(e, { lane, mark: null, fixed: null })}
                onPointerMove={(e) => {
                  if (!dragging) return;
                  const next = { ...dragging, current: timeOf(e, e.currentTarget) };
                  setDrag(next);
                  onGuide({ ...dragSpan(next, snapTo), color: lane.kinds[0].color });
                }}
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
                      onClick={(e) => {
                        const track = e.currentTarget.parentElement;
                        if (track) choose(lane, period, mark, track);
                      }}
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
                              begin(e, {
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
                          onClick={(e) => {
                            const track = e.currentTarget.parentElement;
                            if (!single && onChange && track) choose(lane, mark, mark, track);
                          }}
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

      {choice && (
        <OptionMenu choice={choice} onPick={pick} onClose={closeChoice}>
          {choice.mark && onChange && (
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center border-t border-neutral-100 px-2.5 py-1 text-left text-[11px] text-red-600 hover:bg-neutral-50 cursor-pointer"
              onClick={() => {
                if (choice.mark) onChange(removeMark(values, choice.mark));
                closeChoice();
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
      style={{ left: choice.left, top: choice.top }}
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
