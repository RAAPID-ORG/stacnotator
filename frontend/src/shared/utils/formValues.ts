import type { AnnotationOut, CampaignSettingsOut, TimelineEntry } from '~/api/client';

export type FormField = NonNullable<CampaignSettingsOut['form_fields']>[number];
export type FormValues = NonNullable<AnnotationOut['form_values']>;
export type FormValue = FormValues[string];

/** A daterange answer, the one value shape that is not a scalar or id list. */
export function isDateRangeValue(value: unknown): value is { start: string; end: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { start?: unknown }).start === 'string' &&
    typeof (value as { end?: unknown }).end === 'string'
  );
}

/** A timeline answer: the dates and periods marked, each with its option. */
export function isTimelineValue(value: unknown): value is TimelineEntry[] {
  return Array.isArray(value) && value.every((entry) => isDateRangeValue(entry));
}

/** One date for a single day, "start/end" for a period - as the export writes it. */
export const formatDateSpan = (start: string, end: string): string =>
  start === end ? start : `${start}/${end}`;

/**
 * One stored answer as text. Mirrors the backend's export formatting
 * (annotation/export.py format_form_value) so a review table, a CSV and a
 * GeoJSON all name an option the same way. Null means unanswered.
 *
 * Unlike the backend this never raises on a shape mismatch: a table showing a
 * stale answer is better than one that refuses to render at all.
 */
export function formatFormValue(
  field: FormField,
  value: FormValue | null | undefined
): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (field.type === 'timeline') {
    if (!isTimelineValue(value) || value.length === 0) return null;
    const names = new Map(field.options.map((option) => [option.id, option.name]));
    return value
      .map(
        (entry) =>
          `${formatDateSpan(entry.start, entry.end)}: ${names.get(entry.option) ?? entry.option}`
      )
      .join('; ');
  }

  if (field.type === 'category' || field.type === 'multicategory') {
    const names = new Map(field.options.map((option) => [option.id, option.name]));
    const ids = Array.isArray(value) ? value : [value];
    if (ids.length === 0) return null;
    return ids.map((id) => names.get(Number(id)) ?? String(id)).join('; ');
  }

  if (isDateRangeValue(value)) return `${value.start}/${value.end}`;
  return String(value);
}

/** What an annotator may add beside a field's answer, where the campaign asks
 *  for it. Stored in the form values under the field's id and this name. */
export type FieldExtra = 'comment' | 'confidence';

export const FIELD_CONFIDENCES = [1, 2, 3, 4, 5];

export const extraKey = (fieldId: number, extra: FieldExtra): string => `${fieldId}:${extra}`;

export function fieldComment(values: FormValues, fieldId: number): string {
  const comment = values[extraKey(fieldId, 'comment')];
  return typeof comment === 'string' ? comment : '';
}

export function fieldConfidence(values: FormValues, fieldId: number): number | null {
  const confidence = values[extraKey(fieldId, 'confidence')];
  return typeof confidence === 'number' ? confidence : null;
}

export interface AnsweredField {
  field: FormField;
  /** Null where only a comment or a confidence was given. */
  text: string | null;
  comment: string;
  confidence: number | null;
}

/** Every field of a campaign with an answer, a comment or a confidence, in
 *  the order the form defines them. */
export function answeredFields(
  fields: FormField[],
  values: FormValues | null | undefined
): AnsweredField[] {
  if (!values) return [];
  return fields.flatMap((field) => {
    const text = formatFormValue(field, values[String(field.id)]);
    const comment = fieldComment(values, field.id);
    const confidence = fieldConfidence(values, field.id);
    return text === null && !comment && confidence === null
      ? []
      : [{ field, text, comment, confidence }];
  });
}

/** Whether any field of the form is among an answer's answered field ids, the
 *  server-side counterpart of `answeredFields` for rows that carry no values. */
export function hasAnsweredFields(fields: FormField[], answeredFieldIds: string[]): boolean {
  return fields.some((field) => answeredFieldIds.includes(String(field.id)));
}
