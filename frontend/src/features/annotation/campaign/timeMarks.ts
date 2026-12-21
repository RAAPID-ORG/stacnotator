/**
 * Dates and periods marked along a time series. A mark is not a record of its
 * own: it is the answer to a form field that holds dates - a `date`, a
 * `daterange`, or one entry of a `timeline` - shown beside the chart, one lane
 * per field, and set by clicking or dragging there.
 */
import type { TimelineEntry, TimelinePeriod } from '~/api/client';
import { isTimelineValue } from '~/shared/utils/formValues';
import { isDateRangeValue, setFieldValue, type FormField, type FormValues } from './annotation';
import { sliceDateRange } from './imagery';

export const DAY_MS = 86_400_000;

export type MarkField = Extract<FormField, { type: 'date' | 'daterange' | 'timeline' }>;

/** What a mark answers: a date field, or one option of a timeline. */
export interface MarkKind {
  field: MarkField;
  option: number | null;
  name: string;
  color: string;
  /** Marked as one day; otherwise as a period of more than one. */
  single: boolean;
}

/** One field's row beside the chart. */
export interface Lane {
  field: MarkField;
  /** One kind for a date field, one per option for a timeline. */
  kinds: MarkKind[];
  /** The periods the campaign fixed, each taking one answer; null when the
   *  annotator places the marks. */
  periods: TimelinePeriod[] | null;
}

export interface DaySpan {
  start: string;
  end: string;
}

export interface TimeMark extends DaySpan {
  kind: MarkKind;
  /** Position among a timeline's entries; null for a date or daterange field. */
  entry: number | null;
}

/** A date field has one answer, so its lane takes the brand colour; a
 *  timeline's options take these, kept apart from the series colours and the
 *  amber of the imagery date on show. */
const FIELD_COLOR = '#326247';
const OPTION_COLORS = ['#4f46e5', '#c026d3', '#0284c7', '#65a30d', '#e11d48', '#0d9488', '#78716c'];

export const isoDay = (time: number): string => new Date(time).toISOString().slice(0, 10);
export const dayTime = (day: string): number => Date.parse(day);
export const nearestDay = (time: number): number => Math.round(time / DAY_MS) * DAY_MS;
export const sameSpan = (a: DaySpan, b: DaySpan): boolean => a.start === b.start && a.end === b.end;
export const spanDates = (span: DaySpan): string =>
  sliceDateRange({ start_date: span.start, end_date: span.end });

function isMarkField(field: FormField): field is MarkField {
  return field.type === 'date' || field.type === 'daterange' || field.type === 'timeline';
}

/** Every field the form answers along time, in form order. */
export function markLanes(fields: FormField[]): Lane[] {
  return fields.filter(isMarkField).map((field): Lane => {
    if (field.type !== 'timeline') {
      const single = field.type === 'date';
      const kind = { field, option: null, name: field.title, color: FIELD_COLOR, single };
      return { field, kinds: [kind], periods: null };
    }
    const kinds = field.options.map(({ id, name, single_date }, index) => ({
      field,
      option: id,
      name,
      color: OPTION_COLORS[index % OPTION_COLORS.length],
      // A fixed period is always a period, whatever its answer.
      single: !field.periods && !!single_date,
    }));
    return { field, kinds, periods: field.periods ?? null };
  });
}

export const isOneDay = (span: DaySpan): boolean => span.start === span.end;

/** What these days can be marked as: a fixed period takes any of the lane's
 *  kinds, one day only those marked as a date, more days only the periods. */
export function kindsFor(lane: Lane, span: DaySpan): MarkKind[] {
  if (lane.periods) return lane.kinds;
  return lane.kinds.filter((kind) => kind.single === isOneDay(span));
}

/** The lane after (or before) the active one. Stepping off either end leaves
 *  none active, so one key walks the lanes and also lets go of them. */
export function stepLane(lanes: Lane[], activeId: number | null, by: 1 | -1): number | null {
  const stops = [null, ...lanes.map((lane) => lane.field.id)];
  const at = Math.max(stops.indexOf(activeId), 0);
  return stops[(at + by + stops.length) % stops.length];
}

/** Whole calendar years read as their years; anything else as its dates. */
export function periodLabel(period: TimelinePeriod): string {
  if (period.name) return period.name;
  const wholeYears = period.start.endsWith('-01-01') && period.end.endsWith('-12-31');
  if (!wholeYears) return spanDates(period);
  const [from, to] = [period.start.slice(0, 4), period.end.slice(0, 4)];
  return from === to ? from : `${from}-${to}`;
}

function timelineEntries(values: FormValues, fieldId: number): TimelineEntry[] {
  const value = values[String(fieldId)];
  return isTimelineValue(value) ? value : [];
}

/** The marks a lane's field holds in these answers. */
export function laneMarks(lane: Lane, values: FormValues): TimeMark[] {
  const { field } = lane;
  const value = values[String(field.id)];
  if (field.type === 'date') {
    return typeof value === 'string'
      ? [{ kind: lane.kinds[0], entry: null, start: value, end: value }]
      : [];
  }
  if (field.type === 'daterange') {
    return isDateRangeValue(value) ? [{ kind: lane.kinds[0], entry: null, ...value }] : [];
  }
  return timelineEntries(values, field.id).flatMap((entry, index) => {
    const kind = lane.kinds.find((k) => k.option === entry.option);
    return kind ? [{ kind, entry: index, start: entry.start, end: entry.end }] : [];
  });
}

/** A row for each mark, in date order, so marks that share days are stacked
 *  rather than drawn over one another. A period may start on the day the one
 *  before it ended. */
export function markRows(marks: DaySpan[]): number[] {
  const last: DaySpan[] = [];
  const isPeriod = (span: DaySpan) => span.start < span.end;
  const follows = (mark: DaySpan, before: DaySpan) =>
    before.end < mark.start || (before.end === mark.start && isPeriod(before) && isPeriod(mark));
  return marks.map((mark) => {
    const free = last.findIndex((before) => follows(mark, before));
    const row = free < 0 ? last.length : free;
    last[row] = mark;
    return row;
  });
}

const byDate = (a: TimelineEntry, b: TimelineEntry) =>
  a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.option - b.option;

/** Answer `kind` with these days, whichever order they were dragged in. A date
 *  field keeps `to`, where the pointer was let go; a timeline gains an entry. */
export function addMark(values: FormValues, kind: MarkKind, from: string, to: string): FormValues {
  const { field } = kind;
  const [start, end] = from <= to ? [from, to] : [to, from];
  if (field.type === 'date') return setFieldValue(values, field.id, to);
  if (field.type === 'daterange') return setFieldValue(values, field.id, { start, end });
  if (kind.option === null) return values;
  const entry = { start, end, option: kind.option };
  const entries = timelineEntries(values, field.id);
  if (entries.some((e) => byDate(e, entry) === 0)) return values;
  return setFieldValue(values, field.id, [...entries, entry].sort(byDate));
}

export function removeMark(values: FormValues, mark: TimeMark): FormValues {
  const { field } = mark.kind;
  if (mark.entry === null) return setFieldValue(values, field.id, null);
  const entries = timelineEntries(values, field.id);
  return setFieldValue(
    values,
    field.id,
    entries.filter((_, index) => index !== mark.entry)
  );
}

/** The same mark over other days, or under another option. */
export function changeMark(
  values: FormValues,
  mark: TimeMark,
  to: { kind?: MarkKind; start?: string; end?: string }
): FormValues {
  return addMark(
    removeMark(values, mark),
    to.kind ?? mark.kind,
    to.start ?? mark.start,
    to.end ?? mark.end
  );
}

/** Give a fixed period its one answer, replacing the one it had. */
export function answerPeriod(values: FormValues, kind: MarkKind, period: DaySpan): FormValues {
  const { field } = kind;
  const others = timelineEntries(values, field.id).filter((entry) => !sameSpan(entry, period));
  return addMark(setFieldValue(values, field.id, others), kind, period.start, period.end);
}
