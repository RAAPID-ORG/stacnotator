import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDismissOnOutside } from '~/shared/hooks/useDismissOnOutside';
import { useTranslation } from 'react-i18next';
import type { DateRangeValue, TimelinePeriod } from '~/api/client';
import { DateField } from '~/shared/ui/forms';
import { IconChevronDown, IconClose, IconPlus } from '~/shared/ui/Icons';
import {
  addMark,
  answerPeriod,
  laneMarks,
  markLanes,
  periodLabel,
  removeMark,
  sameSpan,
  spanDates,
  type Lane,
  type TimeMark,
} from '../campaign/timeMarks';
import { useCampaignStore } from '../stores/campaign';
import { usePrefsStore } from '../stores/prefs';
import { scrollableParent } from '~/shared/utils/scroll';
import { chipGridStyle } from './chipGrid';
import type { FormField } from '../campaign/annotation';
import {
  applyCategoryOption,
  isDateRangeValue,
  isOptionIds,
  numberError,
  setFieldExtra,
  setFieldValue,
  type FormValues,
} from '../campaign/annotation';
import { FIELD_CONFIDENCES, fieldComment, fieldConfidence } from '~/shared/utils/formValues';

/** Keeps keyboard navigation legible inside scrollable panels. The focus call
 *  suppresses its own browser scroll so it cannot undo the centred reveal. */
export function revealAndFocus(
  container: HTMLElement | null,
  focusTarget: HTMLElement | null = container
): void {
  if (!container) return;
  reveal(container);
  (focusTarget ?? container).focus({ preventScroll: true });
}

/** Reveal a control group without turning it into a typing target: centred
 *  in the panel's own scroll area as far as that can scroll. Only that area
 *  moves - scrollIntoView would also scroll the canvas the panel sits in to
 *  centre a group at the end of the list. */
export function reveal(container: HTMLElement | null): void {
  const scroller = scrollableParent(container);
  if (!container || !scroller) return;
  const area = scroller.getBoundingClientRect();
  const target = container.getBoundingClientRect();
  scroller.scrollTo?.({
    top: scroller.scrollTop + target.top - area.top - (area.height - target.height) / 2,
    behavior: 'smooth',
  });
}

export interface FormFieldsProps {
  fields: FormField[];
  values: FormValues;
  onChange: (next: FormValues) => void;
  activeFieldIndex: number | null;
  disabled?: boolean;
}

/** Marks the group that digit keys and Enter are aimed at - the label picker or
 *  one custom field. Shared so every group in the panel reads the same. */
export const activeGroupClass = 'ring-1 ring-inset ring-brand-500/50 rounded bg-brand-50/35';

export const sectionHeaderClass = (active = false) =>
  `text-[11px] font-medium uppercase tracking-wider ${
    active ? 'text-brand-700' : 'text-neutral-500'
  }`;

// Laid out and sized like the label chips, so every choice in the panel reads the same.
const optionButtonClass = (selected: boolean, disabled: boolean) =>
  `min-w-0 text-left px-2.5 py-1 text-[11px] font-medium rounded transition-colors flex gap-2 justify-between items-center ${
    selected
      ? 'bg-brand-50 text-brand-700 border-brand-600 border font-semibold'
      : 'bg-neutral-50 hover:bg-neutral-100 hover:border-neutral-400 text-neutral-700 border-neutral-200 border'
  } ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`;

const textInputClass =
  'w-full px-2.5 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/15 disabled:bg-neutral-50 disabled:opacity-60 placeholder:text-neutral-400 transition-colors';

const textareaClass = `${textInputClass} resize-none`;

function readDateRange(values: FormValues, fieldId: number): DateRangeValue {
  const raw = values[String(fieldId)];
  return isDateRangeValue(raw) ? raw : { start: '', end: '' };
}

function applyDateRangeSide(
  values: FormValues,
  field: FormField,
  side: 'start' | 'end',
  newValue: string
): FormValues {
  const current = readDateRange(values, field.id);

  if (newValue === '') {
    return setFieldValue(values, field.id, null);
  }

  let start = side === 'start' ? newValue : current.start;
  let end = side === 'end' ? newValue : current.end;
  if (start === '') start = newValue;
  if (end === '') end = newValue;

  // Backend rejects inverted ranges - clamp the other side to match
  // whichever end the user just moved past it.
  if (side === 'start' && start > end) end = start;
  if (side === 'end' && end < start) start = end;

  return setFieldValue(values, field.id, { start, end });
}

function FieldHeader({ field, active }: { field: FormField; active: boolean }) {
  return (
    <div className={`flex items-center gap-1 ${sectionHeaderClass(active)}`}>
      <span>{field.title}</span>
      {field.required && <span className="text-red-500">*</span>}
      {field.description && (
        <span className="cursor-help text-neutral-400 normal-case" title={field.description}>
          ?
        </span>
      )}
    </div>
  );
}

function CategoryField({
  field,
  values,
  onChange,
  disabled,
}: {
  field: Extract<FormField, { type: 'category' | 'multicategory' }>;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}) {
  const raw = values[String(field.id)];
  const isSelected = (optionId: number) =>
    field.type === 'multicategory' ? isOptionIds(raw) && raw.includes(optionId) : raw === optionId;

  const handleClick = (optionId: number) => onChange(applyCategoryOption(values, field, optionId));

  return (
    <div className="grid gap-1" style={chipGridStyle()}>
      {field.options.map((option, index) => {
        const selected = isSelected(option.id);
        return (
          <button
            key={option.id}
            type="button"
            disabled={disabled}
            className={optionButtonClass(selected, disabled)}
            onClick={() => handleClick(option.id)}
          >
            <span className="min-w-0 break-words leading-tight">
              {selected ? '✓ ' : ''}
              {option.name}
            </span>
            <span className="text-neutral-400 text-[10px] ml-1 shrink-0 tabular-nums">
              {index + 1}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function NumberField({
  field,
  values,
  onChange,
  disabled,
}: {
  field: Extract<FormField, { type: 'number' }>;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}) {
  const raw = values[String(field.id)];
  const numericValue = typeof raw === 'number' ? raw : undefined;
  const step = field.step ?? (field.number_type === 'int' ? 1 : undefined);
  const { t } = useTranslation('annotation');

  const handleChange = (rawValue: string) => {
    const parsed = rawValue === '' ? NaN : Number(rawValue);
    onChange(setFieldValue(values, field.id, Number.isNaN(parsed) ? null : parsed));
  };

  if (field.slider && field.min != null && field.max != null) {
    const sliderValue = numericValue ?? field.min;
    return (
      <div className="flex items-center gap-2">
        <input
          type="range"
          min={field.min}
          max={field.max}
          step={step}
          value={sliderValue}
          onChange={(e) => handleChange(e.target.value)}
          onClick={(e) => {
            if (numericValue === undefined) handleChange(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if (numericValue === undefined && e.key === 'Home') handleChange(e.currentTarget.min);
          }}
          disabled={disabled}
          className="w-full h-2 bg-neutral-200 rounded-full appearance-none cursor-pointer accent-brand-500 disabled:opacity-50 disabled:cursor-not-allowed"
        />
        <span className="text-xs text-brand-700 font-semibold tabular-nums w-10 text-right">
          {sliderValue}
        </span>
      </div>
    );
  }

  const error = numericValue === undefined ? null : numberError(field, numericValue);
  return (
    <div>
      <input
        type="number"
        value={numericValue ?? ''}
        min={field.min ?? undefined}
        max={field.max ?? undefined}
        step={step}
        onChange={(e) => handleChange(e.target.value)}
        disabled={disabled}
        aria-invalid={error !== null}
        className={textInputClass}
      />
      {error && (
        <p className="mt-1 text-xs text-red-600">
          {t(`formFields.${error}`, { value: error === 'atLeast' ? field.min : field.max })}
        </p>
      )}
    </div>
  );
}

function TextField({
  field,
  values,
  onChange,
  disabled,
}: {
  field: Extract<FormField, { type: 'text' }>;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}) {
  const raw = values[String(field.id)];
  const stringValue = typeof raw === 'string' ? raw : '';

  const handleChange = (value: string) => {
    onChange(setFieldValue(values, field.id, value === '' ? null : value));
  };

  if (field.multiline) {
    return (
      <textarea
        value={stringValue}
        onChange={(e) => handleChange(e.target.value)}
        disabled={disabled}
        rows={3}
        maxLength={5000}
        className={textareaClass}
      />
    );
  }

  return (
    <input
      type="text"
      value={stringValue}
      onChange={(e) => handleChange(e.target.value)}
      disabled={disabled}
      maxLength={500}
      className={textInputClass}
    />
  );
}

// The generated schema gives 'date' and 'daterange' the same DateFormField
// shape (only the runtime type tag differs), so Extract can't split them
// into two member types - branch on field.type inside a single component.
function DateFamilyField({
  field,
  values,
  onChange,
  disabled,
}: {
  field: Extract<FormField, { type: 'date' | 'daterange' }>;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('annotation');
  if (field.type === 'daterange') {
    const { start, end } = readDateRange(values, field.id);
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <label className="text-[10px] text-neutral-500 w-8">{t('formFields.from')}</label>
          <DateField
            size="sm"
            value={start}
            onChange={(e) => onChange(applyDateRangeSide(values, field, 'start', e.target.value))}
            disabled={disabled}
          />
        </div>
        <div className="flex items-center gap-1.5">
          <label className="text-[10px] text-neutral-500 w-8">{t('formFields.to')}</label>
          <DateField
            size="sm"
            value={end}
            onChange={(e) => onChange(applyDateRangeSide(values, field, 'end', e.target.value))}
            disabled={disabled}
          />
        </div>
      </div>
    );
  }

  const raw = values[String(field.id)];
  const stringValue = typeof raw === 'string' ? raw : '';

  return (
    <DateField
      size="sm"
      value={stringValue}
      onChange={(e) =>
        onChange(setFieldValue(values, field.id, e.target.value === '' ? null : e.target.value))
      }
      disabled={disabled}
    />
  );
}

const selectClass =
  'h-8 min-w-0 px-1.5 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-md disabled:opacity-60';

/** A timeline's answers at a glance. They are given in the field's lane over
 *  the time series; opened, this is the same thing by hand, for an exact date
 *  or a campaign without a chart - where it starts open. */
function TimelineField({
  field,
  values,
  onChange,
  disabled,
}: {
  field: Extract<FormField, { type: 'timeline' }>;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('annotation');
  const onChart = useCampaignStore((s) => (s.campaign?.time_series.length ?? 0) > 0);
  const [open, setOpen] = useState(!onChart);
  const lane = useMemo(() => markLanes([field])[0], [field]);
  const marks = laneMarks(lane, values);

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center justify-between gap-2 rounded border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-left text-[11px] font-medium text-neutral-700 hover:bg-neutral-100 hover:border-neutral-400 transition-colors cursor-pointer"
      >
        <span data-timeline-summary>
          {lane.periods
            ? t('formFields.timelineAnswered', { done: marks.length, total: lane.periods.length })
            : marks.length === 0
              ? t('formFields.timelineNone')
              : t('formFields.timelineMarked', { count: marks.length })}
        </span>
        <IconChevronDown
          className={`h-3.5 w-3.5 text-neutral-400 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {!open && onChart && (
        <p className="text-[10px] text-neutral-500">{t('formFields.timelineHint')}</p>
      )}
      {open &&
        (lane.periods ? (
          <TimelinePeriods
            lane={lane}
            periods={lane.periods}
            marks={marks}
            values={values}
            onChange={onChange}
            disabled={disabled}
          />
        ) : (
          <TimelineEntries
            lane={lane}
            marks={marks}
            values={values}
            onChange={onChange}
            disabled={disabled}
          />
        ))}
    </div>
  );
}

interface TimelineBodyProps {
  lane: Lane;
  marks: TimeMark[];
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}

function TimelinePeriods({
  lane,
  periods,
  marks,
  values,
  onChange,
  disabled,
}: TimelineBodyProps & { periods: TimelinePeriod[] }) {
  const { t } = useTranslation('annotation');
  return (
    <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1">
      {periods.map((period) => {
        const mark = marks.find((m) => sameSpan(m, period));
        const label = periodLabel(period);
        return (
          <label key={period.start} className="contents">
            <span className="text-[11px] tabular-nums text-neutral-600">{label}</span>
            <select
              value={mark?.kind.option ?? ''}
              disabled={disabled}
              aria-label={label}
              className={selectClass}
              onChange={(e) => {
                const kind = lane.kinds.find((k) => String(k.option) === e.target.value);
                if (kind) onChange(answerPeriod(values, kind, period));
                else if (mark) onChange(removeMark(values, mark));
              }}
            >
              <option value="">{t('formFields.timelineUnanswered')}</option>
              {lane.kinds.map((kind) => (
                <option key={kind.option} value={kind.option ?? ''}>
                  {kind.name}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </div>
  );
}

function TimelineEntries({ lane, marks, values, onChange, disabled }: TimelineBodyProps) {
  const { t } = useTranslation('annotation');
  const [option, setOption] = useState(lane.kinds[0].option);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const adding = lane.kinds.find((kind) => kind.option === option);

  const add = () => {
    if (!adding || !start) return;
    onChange(addMark(values, adding, start, end || start));
    setStart('');
    setEnd('');
  };

  return (
    <>
      <ul className="flex flex-col gap-1">
        {marks.map((mark) => (
          <li
            key={`${mark.start}-${mark.end}-${mark.kind.option}`}
            data-timeline-entry
            className="flex items-center gap-1.5 text-[11px] text-neutral-700"
          >
            <span
              className="w-2 h-2 rounded-sm shrink-0"
              style={{ backgroundColor: mark.kind.color }}
            />
            <span className="font-medium truncate">{mark.kind.name}</span>
            <span className="text-neutral-500 tabular-nums whitespace-nowrap">
              {spanDates(mark)}
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(removeMark(values, mark))}
              aria-label={t('formFields.timelineRemove', { name: mark.kind.name })}
              title={t('formFields.timelineRemove', { name: mark.kind.name })}
              className="ml-auto p-0.5 rounded text-neutral-400 hover:text-red-600 hover:bg-neutral-100 cursor-pointer disabled:cursor-not-allowed"
            >
              <IconClose className="w-3 h-3" />
            </button>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-[1fr_1fr_auto] gap-1">
        <select
          value={option ?? ''}
          onChange={(e) => setOption(Number(e.target.value))}
          disabled={disabled}
          aria-label={lane.field.title}
          className={`col-span-3 ${selectClass}`}
        >
          {lane.kinds.map((kind) => (
            <option key={kind.option} value={kind.option ?? ''}>
              {kind.name}
            </option>
          ))}
        </select>
        <DateField
          size="sm"
          className="min-w-0"
          value={start}
          aria-label={t('formFields.from')}
          onChange={(e) => setStart(e.target.value)}
          disabled={disabled}
        />
        <DateField
          size="sm"
          className="min-w-0"
          value={end}
          aria-label={t('formFields.to')}
          onChange={(e) => setEnd(e.target.value)}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={add}
          disabled={disabled || !start}
          aria-label={t('formFields.timelineAdd')}
          title={t('formFields.timelineAdd')}
          className="h-8 w-8 flex items-center justify-center rounded-md border border-neutral-300 text-neutral-600 hover:bg-neutral-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <IconPlus className="w-3.5 h-3.5" />
        </button>
      </div>
    </>
  );
}

const COMMENT_POPOVER = { width: 256, height: 84 };

/** A field's comment where there is no room to open it in place: a one-line
 *  button that opens the box over the page, beside itself. */
function FloatingComment({
  label,
  comment,
  disabled,
  onChange,
}: {
  label: string;
  comment: string;
  disabled: boolean;
  onChange: (comment: string) => void;
}) {
  const { t } = useTranslation('annotation');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  useDismissOnOutside([buttonRef, boxRef], () => setPosition(null), position !== null);

  const toggle = () => {
    const button = buttonRef.current;
    if (position || !button) return setPosition(null);
    const rect = button.getBoundingClientRect();
    const page = button.ownerDocument.defaultView ?? window;
    const below = rect.bottom + 4 + COMMENT_POPOVER.height <= page.innerHeight;
    setPosition({
      top: below ? rect.bottom + 4 : rect.top - 4 - COMMENT_POPOVER.height,
      left: Math.max(Math.min(rect.left, page.innerWidth - COMMENT_POPOVER.width - 4), 4),
    });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-expanded={position !== null}
        title={comment || undefined}
        className={`min-w-0 max-w-48 truncate text-[10px] underline-offset-2 enabled:cursor-pointer enabled:hover:underline ${
          comment ? 'text-neutral-800' : 'text-neutral-500 enabled:hover:text-neutral-800'
        }`}
        onClick={toggle}
      >
        {comment || t('formFields.addComment')}
      </button>
      {position &&
        createPortal(
          <textarea
            ref={boxRef}
            autoFocus
            value={comment}
            rows={3}
            maxLength={2000}
            aria-label={label}
            placeholder={t('formFields.comment')}
            className={`${textareaClass} fixed z-[10000] shadow-lg`}
            style={{ ...position, ...COMMENT_POPOVER }}
            onChange={(e) => onChange(e.target.value)}
          />,
          buttonRef.current?.ownerDocument.body ?? document.body
        )}
    </>
  );
}

/** The comment and confidence a field asks for beside its answer. The
 *  confidence is one click. The comment opens on a click into the same box as
 *  the annotation's own comment, and folds to one line when left; `floating`
 *  opens it over the page instead, for a place too small to grow. */
export function FieldExtras({
  field,
  values,
  onChange,
  disabled,
  floating = false,
}: {
  field: FormField;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
  floating?: boolean;
}) {
  const { t } = useTranslation('annotation');
  const comment = fieldComment(values, field.id);
  const confidence = fieldConfidence(values, field.id);
  const [commenting, setCommenting] = useState(false);
  const setComment = (text: string) => onChange(setFieldExtra(values, field.id, 'comment', text));
  const commentLabel = t('formFields.commentOn', { name: field.title });

  return (
    <div data-field-extras className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {field.ask_confidence && (
        <div
          role="radiogroup"
          aria-label={t('formFields.confidenceOf', { name: field.title })}
          className="flex items-center gap-1 text-[10px] text-neutral-500"
        >
          {t('formFields.confidence')}
          <span className="flex overflow-hidden rounded border border-neutral-300">
            {FIELD_CONFIDENCES.map((level) => (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={confidence === level}
                disabled={disabled}
                className={`h-4.5 w-4.5 border-l border-neutral-300 text-[10px] tabular-nums first:border-l-0 enabled:cursor-pointer disabled:opacity-60 ${
                  confidence === level
                    ? 'bg-brand-600 font-semibold text-white'
                    : 'bg-white text-neutral-600 enabled:hover:bg-neutral-100'
                }`}
                onClick={() =>
                  onChange(
                    setFieldExtra(
                      values,
                      field.id,
                      'confidence',
                      confidence === level ? null : level
                    )
                  )
                }
              >
                {level}
              </button>
            ))}
          </span>
        </div>
      )}
      {field.ask_comment && floating && (
        <FloatingComment
          label={commentLabel}
          comment={comment}
          disabled={disabled}
          onChange={setComment}
        />
      )}
      {field.ask_comment &&
        !floating &&
        (comment || commenting ? (
          <textarea
            autoFocus={commenting && !comment}
            value={comment}
            rows={commenting ? 3 : 1}
            maxLength={2000}
            disabled={disabled}
            aria-label={commentLabel}
            placeholder={t('formFields.comment')}
            className={`${textareaClass} basis-full ${commenting ? '' : 'overflow-hidden py-1 whitespace-nowrap'}`}
            onChange={(e) => setComment(e.target.value)}
            onFocus={() => setCommenting(true)}
            onBlur={() => setCommenting(false)}
          />
        ) : (
          <button
            type="button"
            disabled={disabled}
            className="text-[10px] text-neutral-500 underline-offset-2 enabled:cursor-pointer enabled:hover:text-neutral-800 enabled:hover:underline"
            onClick={() => setCommenting(true)}
          >
            {t('formFields.addComment')}
          </button>
        ))}
    </div>
  );
}

function FieldInput({
  field,
  values,
  onChange,
  disabled,
}: {
  field: FormField;
  values: FormValues;
  onChange: (next: FormValues) => void;
  disabled: boolean;
}) {
  switch (field.type) {
    case 'category':
    case 'multicategory':
      return (
        <CategoryField field={field} values={values} onChange={onChange} disabled={disabled} />
      );
    case 'number':
      return <NumberField field={field} values={values} onChange={onChange} disabled={disabled} />;
    case 'text':
      return <TextField field={field} values={values} onChange={onChange} disabled={disabled} />;
    case 'date':
    case 'daterange':
      return (
        <DateFamilyField field={field} values={values} onChange={onChange} disabled={disabled} />
      );
    case 'timeline':
      return (
        <TimelineField field={field} values={values} onChange={onChange} disabled={disabled} />
      );
  }
}

/** Reveal a keyboard-selected field inside its scrollable panel, then place
 * focus on its input. Option fields have no input, so their container receives
 * focus instead; this also releases a caret left in the previous text field. */
export function focusFormFieldInput(fieldId: number): void {
  const field = document.querySelector<HTMLElement>(`[data-form-field-id="${fieldId}"]`);
  if (!field) return;
  const input = field.querySelector<HTMLElement>('input, textarea');
  revealAndFocus(field, input);
}

export function FormFields({
  fields,
  values,
  onChange,
  activeFieldIndex,
  disabled = false,
}: FormFieldsProps) {
  // Dated questions have lanes on the time series, so a campaign with one can
  // leave them out of the form.
  const hideDated = usePrefsStore((s) => s.hideDatedFields);
  const onChart = useCampaignStore((s) => (s.campaign?.time_series.length ?? 0) > 0);
  const lanes = hideDated && onChart ? markLanes(fields) : [];
  if (fields.length === 0) return null;

  return (
    <>
      {fields.map((field, index) => {
        const asksExtras = field.ask_comment || field.ask_confidence;
        // A hidden dated field takes its comment and confidence in its lane too.
        if (lanes.some((lane) => lane.field === field)) return null;
        return (
          <div
            key={field.id}
            data-form-field-id={field.id}
            tabIndex={-1}
            className={`flex flex-col gap-1.5 p-3 border-r border-b border-neutral-100 flex-1 basis-40 min-w-0 focus:outline-none ${
              activeFieldIndex === index ? activeGroupClass : ''
            }`}
          >
            <FieldHeader field={field} active={activeFieldIndex === index} />
            <FieldInput field={field} values={values} onChange={onChange} disabled={disabled} />
            {asksExtras && (
              <FieldExtras field={field} values={values} onChange={onChange} disabled={disabled} />
            )}
          </div>
        );
      })}
    </>
  );
}
