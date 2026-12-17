import { useTranslation } from 'react-i18next';
import type { DateRangeValue } from '~/api/client';
import { DateField } from '~/shared/ui/forms';
import { answeredFields } from '~/shared/utils/formValues';
import { scrollableParent } from '~/shared/utils/scroll';
import { chipGridStyle } from './chipGrid';
import type { FormField } from '../campaign/annotation';
import {
  applyCategoryOption,
  isDateRangeValue,
  numberError,
  setFieldValue,
  type FormValues,
} from '../campaign/annotation';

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
    field.type === 'multicategory'
      ? Array.isArray(raw) && raw.includes(optionId)
      : raw === optionId;

  const handleClick = (optionId: number) => onChange(applyCategoryOption(values, field, optionId));

  return (
    <div className="grid gap-1" style={chipGridStyle()}>
      {field.options
        .filter((o) => o.hidden && isSelected(o.id))
        .map((option) => (
          <span key={option.id} className="text-xs text-neutral-500">
            ✓ {option.name}
          </span>
        ))}
      {field.options
        .filter((o) => !o.hidden)
        .map((option, index) => {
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
  if (fields.length === 0) return null;

  return (
    <>
      {fields
        .filter((field) => !field.hidden)
        .map((field, index) => (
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
          </div>
        ))}
      {answeredFields(
        fields.filter((field) => field.hidden),
        values
      ).map(({ field, text }) => (
        <div key={field.id} className="p-3 text-xs text-neutral-500 break-words">
          <div className={sectionHeaderClass()}>{field.title}</div>
          {text}
        </div>
      ))}
    </>
  );
}
