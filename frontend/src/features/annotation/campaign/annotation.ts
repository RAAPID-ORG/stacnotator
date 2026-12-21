import {
  extraKey,
  isDateRangeValue,
  isTimelineValue,
  type FieldExtra,
} from '~/shared/utils/formValues';
import type {
  AnnotationCreate,
  AnnotationOut,
  CampaignOutFull,
  CampaignSettingsOut,
  LabelBase,
  PolicyAudience,
  SliceComment,
} from '~/api/client';
import { labelColor } from '~/features/campaigns/utils/labelColors';
import { isAudienceMember, type PolicyContext } from '~/features/campaigns/utils/labellingPolicy';

export type FormField = NonNullable<CampaignSettingsOut['form_fields']>[number];
export type FormValues = NonNullable<AnnotationOut['form_values']>;
export type FormValue = FormValues[string];

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export type GeometryType = 'point' | 'polygon' | 'line';

export interface ExtendedLabel extends LabelBase {
  geometry_type: GeometryType;
  color: string;
}

export function extendedLabels(
  campaign: Pick<CampaignOutFull, 'settings'> | null | undefined
): ExtendedLabel[] {
  return (campaign?.settings.labels ?? []).map((label, index) => ({
    ...label,
    geometry_type: label.geometry_type,
    color: labelColor(index),
  }));
}

const LABEL_GEOMETRY: Partial<Record<GeoJSON.Geometry['type'], GeometryType>> = {
  Point: 'point',
  MultiPoint: 'point',
  LineString: 'line',
  MultiLineString: 'line',
  Polygon: 'polygon',
  MultiPolygon: 'polygon',
};

/** Labels an annotation may be reassigned to on edit: the drawn geometry
 *  cannot change type, so only labels of its type qualify. Read from the shape
 *  itself, since a task answer can carry a label of another type. */
export function labelsForGeometry(labels: ExtendedLabel[], geometry: GeoJSON.Geometry) {
  const type = LABEL_GEOMETRY[geometry.type];
  return type ? labels.filter((l) => l.geometry_type === type) : labels;
}

// ---------------------------------------------------------------------------
// Access policy
// ---------------------------------------------------------------------------

/** Whether the viewer may change or remove this annotation. Its author always
 *  may; who else is the campaign's `modify_others` audience, which defaults to
 *  campaign admins. Mirrors the backend rule, so the map only offers what a
 *  save would accept. */
export function canModifyAnnotation(
  annotation: Pick<AnnotationOut, 'created_by_user_id'>,
  ctx: PolicyContext,
  modifyOthers: PolicyAudience | undefined
): boolean {
  if (annotation.created_by_user_id === ctx.userId) return true;
  return isAudienceMember(modifyOthers, ctx);
}

// ---------------------------------------------------------------------------
// Form values
// ---------------------------------------------------------------------------

function isEmptyValue(value: FormValue | null): boolean {
  if (value == null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

export function setFieldValue(
  values: FormValues,
  fieldId: number,
  value: FormValue | null
): FormValues {
  const next = { ...values };
  delete next[String(fieldId)];
  if (value !== null && !isEmptyValue(value)) next[String(fieldId)] = value;
  return next;
}

/** Set, or with null or blank text clear, a field's comment or confidence. */
export function setFieldExtra(
  values: FormValues,
  fieldId: number,
  extra: FieldExtra,
  value: string | number | null
): FormValues {
  const next = { ...values };
  delete next[extraKey(fieldId, extra)];
  if (value !== null && value !== '') next[extraKey(fieldId, extra)] = value;
  return next;
}

/** A multicategory answer, as opposed to the other list a form holds: a timeline's entries. */
export function isOptionIds(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'number');
}

export function toggleMultiOption(values: FormValues, field: FormField, optionId: number) {
  const current = values[String(field.id)];
  const selected = isOptionIds(current) ? current : [];
  const next = selected.includes(optionId)
    ? selected.filter((id) => id !== optionId)
    : [...selected, optionId].sort((a, b) => a - b);
  return setFieldValue(values, field.id, next);
}

/** Category fields toggle the chosen option off; multicategory adds/removes. */
export function applyCategoryOption(values: FormValues, field: FormField, optionId: number) {
  if (field.type === 'multicategory') return toggleMultiOption(values, field, optionId);
  const current = values[String(field.id)];
  return setFieldValue(values, field.id, current === optionId ? null : optionId);
}

/** A timeline with fixed periods is answered once every period is. */
function isAnswered(field: FormField, value: FormValue | null): boolean {
  if (field.type === 'timeline' && field.periods) {
    return isTimelineValue(value) && value.length === field.periods.length;
  }
  return !isEmptyValue(value);
}

export function missingRequiredFields(fields: FormField[], values: FormValues): FormField[] {
  return fields.filter((f) => f.required && !isAnswered(f, values[String(f.id)] ?? null));
}

export { isDateRangeValue };

function valueEqual(a: FormValue, b: FormValue): boolean {
  if (isTimelineValue(a) && isTimelineValue(b)) {
    return (
      a.length === b.length &&
      a.every((entry, i) => valueEqual(entry, b[i]) && entry.option === b[i].option)
    );
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    // multicategory ids are kept sorted, so position compares.
    return (
      Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
    );
  }
  if (isDateRangeValue(a) || isDateRangeValue(b)) {
    return isDateRangeValue(a) && isDateRangeValue(b) && a.start === b.start && a.end === b.end;
  }
  return a === b;
}

export function formValuesEqual(a: FormValues, b: FormValues): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && valueEqual(a[key], b[key]));
}

export interface FormValidation {
  ok: boolean;
  /** Titles of unanswered required fields, in field order. */
  missing: string[];
  invalidNumber?: string;
}

export function numberError(field: Extract<FormField, { type: 'number' }>, value: number) {
  if (field.number_type === 'int' && !Number.isInteger(value)) return 'wholeNumber';
  if (field.min != null && value < field.min) return 'atLeast';
  if (field.max != null && value > field.max) return 'atMost';
  return null;
}

export function validateForm(fields: FormField[], values: FormValues): FormValidation {
  const missing = missingRequiredFields(fields, values).map((field) => field.title);
  for (const field of fields) {
    const value = values[String(field.id)];
    if (field.type === 'number' && typeof value === 'number' && numberError(field, value)) {
      return { ok: false, missing, invalidNumber: field.title };
    }
  }
  return { ok: missing.length === 0, missing };
}

// ---------------------------------------------------------------------------
// Keyboard navigation across the form
// ---------------------------------------------------------------------------

/** The primary label selector. Digits still pick labels while it is active. */
export const LABEL_FIELD_INDEX = -1;

/** Where the comment sits in the Tab cycle: one past the last custom field. */
export const commentFieldIndex = (fieldCount: number): number => fieldCount;

/** `null` and LABEL_FIELD_INDEX both route digits to labels, so entering the
 *  cycle forward skips to the first custom field. A comment box, when there
 *  is one, is the last stop before the cycle returns to the labels. */
export function cycleFieldIndex(
  current: number | null,
  fieldCount: number,
  direction: 1 | -1,
  hasComment = false
): number | null {
  const stops = fieldCount + (hasComment ? 1 : 0);
  if (stops === 0) return null;
  if (direction === 1) {
    if (current === null || current === LABEL_FIELD_INDEX) return 0;
    return current === stops - 1 ? LABEL_FIELD_INDEX : current + 1;
  }
  if (current === null) return stops - 1;
  if (current === 0) return LABEL_FIELD_INDEX;
  if (current === LABEL_FIELD_INDEX) return stops - 1;
  return current - 1;
}

export function isLabelGroupActive(activeIndex: number | null, fieldCount: number): boolean {
  return fieldCount > 0 && (activeIndex === null || activeIndex === LABEL_FIELD_INDEX);
}

function digitTargetsOption(
  field: FormField
): field is Extract<FormField, { type: 'category' | 'multicategory' }> {
  return field.type === 'category' || field.type === 'multicategory';
}

export interface FormKeyContext {
  fields: FormField[];
  activeIndex: number | null;
  values: FormValues;
  setValues: (next: FormValues) => void;
  setActiveIndex: (index: number | null) => void;
  /** Tab also stops at the comment box, after the last custom field. */
  hasComment?: boolean;
}

/** `handled` lets callers fall through to their own bindings for the same
 *  keys; `focusFieldId` names the input to focus so a digit starts a typed
 *  value rather than selecting an option. */
export interface FormKeyResult {
  handled: boolean;
  focusFieldId: number | null;
}

export function handleFormFieldKey(e: KeyboardEvent, ctx: FormKeyContext): FormKeyResult {
  const { fields, activeIndex } = ctx;
  const active = activeIndex !== null && activeIndex >= 0 ? fields[activeIndex] : undefined;

  if (active && /^[0-9]$/.test(e.key)) {
    e.preventDefault();
    if (!digitTargetsOption(active)) return { handled: true, focusFieldId: active.id };
    const option = active.options[parseInt(e.key, 10) - 1];
    if (option) ctx.setValues(applyCategoryOption(ctx.values, active, option.id));
    return { handled: true, focusFieldId: null };
  }

  if (active && e.key === 'Enter' && !digitTargetsOption(active)) {
    e.preventDefault();
    return { handled: true, focusFieldId: active.id };
  }

  if (e.key === 'Tab' && (fields.length > 0 || ctx.hasComment)) {
    e.preventDefault();
    ctx.setActiveIndex(
      cycleFieldIndex(activeIndex, fields.length, e.shiftKey ? -1 : 1, ctx.hasComment)
    );
    return { handled: true, focusFieldId: null };
  }

  if (e.key === 'Escape' && activeIndex !== null) {
    e.preventDefault();
    ctx.setActiveIndex(null);
    return { handled: true, focusFieldId: null };
  }

  return { handled: false, focusFieldId: null };
}

// ---------------------------------------------------------------------------
// Submit readiness
// ---------------------------------------------------------------------------

export interface SubmitReadiness {
  selectedLabelId: number | null;
  isAuthoritative?: boolean;
  hasExistingLabel: boolean;
  mayLabel: boolean;
  isSubmitting: boolean;
}

/** Submitting nothing means "take my label off this task", which only exists
 *  when there is one to take off. */
export function isRemovingLabel(
  state: Pick<SubmitReadiness, 'selectedLabelId' | 'hasExistingLabel'>
): boolean {
  return state.hasExistingLabel && state.selectedLabelId === null;
}

/** Behind both the Submit button and the Enter key, so a keystroke can never
 *  record what the button refuses. Skipping is a separate action with the
 *  same permission check. */
export function maySubmitTask(state: SubmitReadiness): boolean {
  if (state.isSubmitting || !state.mayLabel) return false;
  return state.selectedLabelId !== null || (!state.isAuthoritative && isRemovingLabel(state));
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export function extentOf(geometry: GeoJSON.Geometry): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (value: unknown): void => {
    if (Array.isArray(value) && typeof value[0] === 'number') {
      const [x, y] = value as [number, number];
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      return;
    }
    if (Array.isArray(value)) value.forEach(visit);
  };
  if (geometry.type === 'GeometryCollection') {
    geometry.geometries.forEach((g) => visit(g.type === 'GeometryCollection' ? [] : g.coordinates));
  } else {
    visit(geometry.coordinates);
  }
  return [minX, minY, maxX, maxY];
}

/** Bounding-box centre - deterministic and good enough for "recenter here". */
export function geometryCentroid(geometry: GeoJSON.Geometry): [number, number] {
  const [minX, minY, maxX, maxY] = extentOf(geometry);
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

/** Top-right corner of a geometry's bounding box, where controls that act on
 *  it are anchored. */
export function geometryTopRight(geometry: GeoJSON.Geometry): [number, number] {
  const [, , maxX, maxY] = extentOf(geometry);
  return [maxX, maxY];
}

const METERS_PER_DEGREE_LAT = 111_320;

/** Square of `sizeMeters` a side around a lon/lat, WGS84. The flat-earth
 *  conversion is well within a pixel at the sample sizes campaigns configure. */
export function squareAround([lon, lat]: [number, number], sizeMeters: number): GeoJSON.Polygon {
  const dLat = sizeMeters / 2 / METERS_PER_DEGREE_LAT;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  return {
    type: 'Polygon',
    coordinates: [
      [
        [lon - dLon, lat - dLat],
        [lon + dLon, lat - dLat],
        [lon + dLon, lat + dLat],
        [lon - dLon, lat + dLat],
        [lon - dLon, lat - dLat],
      ],
    ],
  };
}

/** Stable per-feature key so a feature spanning several vector tiles is only
 *  counted once when box-selecting. MVT ids are stable across tiles but only
 *  unique within a layer, hence the namespace; sources without ids fall back
 *  to a rounded extent. */
export function featureDedupeKey(
  layerId: unknown,
  id: string | number | undefined,
  geometry: GeoJSON.Geometry
): string {
  if (id !== undefined) return `${layerId}:id:${id}`;
  const extent = extentOf(geometry).map((n) => Math.round(n));
  return `${layerId}:geom:${geometry.type}:${extent.join(',')}`;
}

const pairs = (coords: number[][]) => coords.map(([x, y]) => `${x} ${y}`).join(', ');

const rings = (polygon: number[][][]) => polygon.map((ring) => `(${pairs(ring)})`).join(', ');

/** Covers the shapes the draw tools produce, plus the multipolygons that reach
 *  the app by ingest and come back out of an edit unchanged in type. */
export function geometryToWkt(geometry: GeoJSON.Geometry): string {
  switch (geometry.type) {
    case 'Point':
      return `POINT (${geometry.coordinates[0]} ${geometry.coordinates[1]})`;
    case 'LineString':
      return `LINESTRING (${pairs(geometry.coordinates)})`;
    case 'Polygon':
      return `POLYGON (${rings(geometry.coordinates)})`;
    case 'MultiPolygon':
      return `MULTIPOLYGON (${geometry.coordinates.map((poly) => `(${rings(poly)})`).join(', ')})`;
    default:
      throw new Error(`geometryToWkt: unsupported geometry type ${geometry.type}`);
  }
}

const parsePair = (pair: string): [number, number] => {
  const [x, y] = pair.trim().split(/\s+/).map(Number);
  return [x, y];
};

/** The rings of one polygon body: `outer), (hole` as WKT writes them. */
const parseRings = (body: string): [number, number][][] =>
  body.split(/\)\s*,\s*\(/).map((ring) =>
    ring
      .trim()
      .replace(/^\(|\)$/g, '')
      .split(',')
      .map(parsePair)
  );

/** Task and annotation geometries arrive from the backend as WKT. Ingest
 *  accepts multipolygons, so reading has to as well - a campaign holding one
 *  must not fail to open. */
export function wktToGeometry(wkt: string): GeoJSON.Geometry {
  const trimmed = wkt.trim();

  const point = /^POINT\s*\(([^)]+)\)$/i.exec(trimmed);
  if (point) return { type: 'Point', coordinates: parsePair(point[1]) };

  const line = /^LINESTRING\s*\(([^)]+)\)$/i.exec(trimmed);
  if (line) return { type: 'LineString', coordinates: line[1].split(',').map(parsePair) };

  const polygon = /^POLYGON\s*\(\((.+)\)\)$/i.exec(trimmed);
  if (polygon) return { type: 'Polygon', coordinates: parseRings(polygon[1]) };

  const multiPolygon = /^MULTIPOLYGON\s*\(\(\((.+)\)\)\)$/i.exec(trimmed);
  if (multiPolygon) {
    return {
      type: 'MultiPolygon',
      coordinates: multiPolygon[1].split(/\)\s*\)\s*,\s*\(\s*\(/).map(parseRings),
    };
  }

  throw new Error(`wktToGeometry: unsupported WKT "${wkt}"`);
}

/** What a new annotation carries besides its shape and label: the draft's details. */
export interface AnnotationDetails {
  formValues: FormValues;
  comment?: string;
  confidence?: number | null;
  flagged?: boolean;
  flagComment?: string;
  sliceComments?: SliceComment[];
  imagerySliceId?: number | null;
}

/** The body that stores one drawn or picked shape. */
export function newAnnotationBody(
  geometry: GeoJSON.Geometry,
  labelId: number,
  details: AnnotationDetails,
  link: Pick<AnnotationCreate, 'origin_task_id' | 'output_of_task_id'>
): AnnotationCreate {
  const {
    formValues,
    comment,
    confidence,
    flagged = false,
    flagComment,
    sliceComments,
    imagerySliceId,
  } = details;
  return {
    label_id: labelId,
    geometry_wkt: geometryToWkt(geometry),
    comment: comment || null,
    confidence: confidence ?? null,
    // An empty answer set is "no answers given", not "all answers cleared".
    form_values: Object.keys(formValues).length ? formValues : null,
    flagged_for_review: flagged,
    flag_comment: flagged ? flagComment || null : null,
    slice_comments: sliceComments,
    imagery_slice_id: imagerySliceId ?? null,
    ...link,
  };
}
