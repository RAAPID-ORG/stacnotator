import { useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { FormFieldOption, TimelinePeriod } from '~/api/client';
import {
  MAX_FIELDS,
  MAX_OPTIONS,
  MAX_PERIODS,
  nextPeriod,
  type FormField,
} from '~/features/campaigns/utils/formFields';
import { DateField, Input, Select, Switch } from '~/shared/ui/forms';

/** The form's questions come in two kinds, set up apart: those answered in the
 *  controls, and those answered with dates, which also get a lane on the time
 *  series. A field keeps to its kind; its type changes within it. */
const PLAIN_TYPES = ['category', 'multicategory', 'number', 'text'] as const;
const DATED_TYPES = ['timeline', 'date', 'daterange'] as const;

type FieldType = (typeof PLAIN_TYPES)[number] | (typeof DATED_TYPES)[number];
type FieldTypes = readonly FieldType[];

const typesOf = (type: FieldType): FieldTypes =>
  DATED_TYPES.some((dated) => dated === type) ? DATED_TYPES : PLAIN_TYPES;

type FieldBase = Pick<FormField, 'id' | 'title' | 'description' | 'required'>;

function makeField(type: FieldType, base: FieldBase): FormField {
  switch (type) {
    case 'category':
    case 'multicategory':
      return { ...base, type, options: [{ id: 1, name: '' }] };
    case 'timeline':
      return { ...base, type, options: [{ id: 1, name: '' }], periods: null };
    case 'number':
      return {
        ...base,
        type,
        number_type: 'float',
        min: null,
        max: null,
        step: null,
        slider: false,
      };
    case 'text':
      return { ...base, type, multiline: false };
    case 'date':
    case 'daterange':
      return { ...base, type };
  }
}

function withBase(field: FormField, patch: Partial<FieldBase>): FormField {
  return { ...field, ...patch };
}

function nextDefinitionId(items: { id: number }[]): number {
  return items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
}

interface FormFieldsEditorProps {
  value: FormField[];
  onChange: (fields: FormField[]) => void;
  answeredFieldIds?: number[];
  saved?: FormField[];
}

export const FormFieldsEditor = ({
  value,
  onChange,
  answeredFieldIds = [],
  saved = [],
}: FormFieldsEditorProps) => {
  const { t } = useTranslation('campaigns');
  const titleRefs = useRef<Map<number, HTMLInputElement>>(new Map());

  const addField = useCallback(
    (type: FieldType) => {
      const id = nextDefinitionId([...saved, ...value]);
      const field = makeField(type, { id, title: '', required: false });
      onChange([...value, field]);

      requestAnimationFrame(() => {
        titleRefs.current.get(id)?.focus();
      });
    },
    [value, saved, onChange]
  );

  const replaceField = (next: FormField) => {
    onChange(value.map((f) => (f.id === next.id ? next : f)));
  };

  const removeField = (id: number) => {
    onChange(value.filter((f) => f.id !== id));
  };

  const group = (types: FieldTypes, addLabel: string) => (
    <div className="space-y-3">
      {value
        .filter((field) => typesOf(field.type) === types)
        .map((field) => (
          <FieldRow
            key={field.id}
            field={field}
            saved={saved.find((f) => f.id === field.id)}
            answered={answeredFieldIds.includes(field.id)}
            onChange={replaceField}
            onRemove={() => removeField(field.id)}
            titleInputRef={(el) => {
              if (el) titleRefs.current.set(field.id, el);
              else titleRefs.current.delete(field.id);
            }}
          />
        ))}
      <button
        onClick={() => addField(types[0])}
        disabled={value.length >= MAX_FIELDS}
        className="text-sm text-brand-700 hover:text-brand-900 underline underline-offset-4 decoration-brand-300 hover:decoration-brand-700 transition-colors cursor-pointer disabled:text-neutral-400 disabled:no-underline disabled:cursor-not-allowed"
        type="button"
      >
        {addLabel}
      </button>
    </div>
  );

  return (
    <div className="space-y-5">
      {group(PLAIN_TYPES, t('formFields.addField'))}
      <section data-dated-fields className="space-y-3 border-t border-neutral-200 pt-4">
        <div>
          <h3 className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
            {t('formFields.dated.title')}
          </h3>
          <p className="section-description">{t('formFields.dated.description')}</p>
        </div>
        {group(DATED_TYPES, t('formFields.dated.add'))}
      </section>
      {value.length >= MAX_FIELDS && (
        <p className="text-xs text-neutral-400 italic">
          {t('formFields.maxFields', { max: MAX_FIELDS })}
        </p>
      )}
    </div>
  );
};

const FieldRow = ({
  field,
  saved,
  answered,
  onChange,
  onRemove,
  titleInputRef,
}: {
  field: FormField;
  saved?: FormField;
  answered: boolean;
  onChange: (next: FormField) => void;
  onRemove: () => void;
  titleInputRef: (el: HTMLInputElement | null) => void;
}) => {
  const { t } = useTranslation('campaigns');
  const types = typesOf(field.type);
  const changeType = (type: FieldType) => {
    if (field.type === type) return;
    onChange(
      makeField(type, {
        id: field.id,
        title: field.title,
        description: field.description,
        required: field.required ?? false,
      })
    );
  };

  return (
    <div className="border border-neutral-200 rounded-md p-3">
      <div className="flex gap-2 items-start">
        <span className="text-xs text-neutral-500 w-6 pt-2">{field.id}</span>

        <div className="flex-1 space-y-2">
          <div className="flex gap-2">
            <div className="flex-1">
              <Input
                type="text"
                value={field.title}
                placeholder={t('formFields.questionTitle')}
                ref={titleInputRef}
                onChange={(e) => onChange(withBase(field, { title: e.target.value }))}
                maxLength={200}
              />
            </div>
            <div className="w-40">
              <Select
                value={field.type}
                disabled={answered}
                onChange={(e) => {
                  const next = types.find((type) => type === e.target.value);
                  if (next) changeType(next);
                }}
              >
                {types.map((type) => (
                  <option key={type} value={type}>
                    {t(`formFields.types.${type}`)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <Input
            type="text"
            value={field.description ?? ''}
            placeholder={t('formFields.descriptionPlaceholder')}
            onChange={(e) => onChange(withBase(field, { description: e.target.value || null }))}
            maxLength={2000}
          />

          <Switch
            checked={field.required ?? false}
            onChange={(checked) => onChange(withBase(field, { required: checked }))}
            label={t('formFields.required')}
          />

          {field.type === 'timeline' && (
            <p className="text-xs text-neutral-500">{t('formFields.timelineHelp')}</p>
          )}
          {'options' in field && (
            <CategoryOptionsConfig
              field={field}
              saved={saved && 'options' in saved ? saved.options : []}
              answered={answered}
              onChange={onChange}
            />
          )}
          {field.type === 'timeline' && (
            <TimelinePeriodsConfig
              field={field}
              saved={saved?.type === 'timeline' ? (saved.periods ?? []) : []}
              answered={answered}
              onChange={onChange}
            />
          )}
          {field.type === 'number' && <NumberConfig field={field} onChange={onChange} />}
          {field.type === 'text' && <TextConfig field={field} onChange={onChange} />}
        </div>

        <button
          onClick={onRemove}
          disabled={answered}
          className="text-sm text-neutral-400 hover:text-red-600 transition-colors px-1"
          type="button"
          aria-label={t('formFields.removeField')}
        >
          ✕
        </button>
      </div>
    </div>
  );
};

const CategoryOptionsConfig = ({
  field,
  saved,
  answered,
  onChange,
}: {
  field: Extract<FormField, { options: FormFieldOption[] }>;
  saved: FormFieldOption[];
  answered: boolean;
  onChange: (next: FormField) => void;
}) => {
  const { t } = useTranslation('campaigns');
  const setOptions = (options: FormFieldOption[]) => onChange({ ...field, options });

  const addOption = () => {
    setOptions([
      ...field.options,
      { id: nextDefinitionId([...saved, ...field.options]), name: '' },
    ]);
  };

  return (
    <div className="pl-4 space-y-1.5 border-l-2 border-neutral-100">
      {field.options.map((option) => (
        <div key={option.id} className="flex gap-2 items-center">
          <span className="text-xs text-neutral-400 w-6">{option.id}</span>
          <div className="flex-1">
            <Input
              type="text"
              size="sm"
              value={option.name}
              placeholder={t('formFields.optionName')}
              onChange={(e) =>
                setOptions(
                  field.options.map((o) =>
                    o.id === option.id ? { ...o, name: e.target.value } : o
                  )
                )
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addOption();
                }
              }}
              maxLength={200}
            />
          </div>
          {field.type === 'timeline' && !field.periods && (
            <div className="w-28 shrink-0">
              <Select
                size="sm"
                aria-label={t('formFields.optionShape', { name: option.name })}
                disabled={answered && saved.some((o) => o.id === option.id)}
                value={
                  field.options.find((o) => o.id === option.id)?.single_date ? 'date' : 'period'
                }
                onChange={(e) =>
                  onChange({
                    ...field,
                    options: field.options.map((o) =>
                      o.id === option.id ? { ...o, single_date: e.target.value === 'date' } : o
                    ),
                  })
                }
              >
                <option value="period">{t('formFields.optionPeriod')}</option>
                <option value="date">{t('formFields.optionDate')}</option>
              </Select>
            </div>
          )}
          <button
            onClick={() => setOptions(field.options.filter((o) => o.id !== option.id))}
            disabled={answered && saved.some((o) => o.id === option.id)}
            className="text-sm text-neutral-400 hover:text-red-600 transition-colors px-1"
            type="button"
            aria-label={t('formFields.removeOption')}
          >
            ✕
          </button>
        </div>
      ))}

      <div className="space-y-1">
        <button
          onClick={addOption}
          disabled={field.options.length >= MAX_OPTIONS}
          className="text-xs text-brand-700 hover:text-brand-900 underline underline-offset-4 decoration-brand-300 hover:decoration-brand-700 transition-colors cursor-pointer disabled:text-neutral-400 disabled:no-underline disabled:cursor-not-allowed"
          type="button"
        >
          {t('formFields.addOption')}
        </button>
        {field.options.length >= MAX_OPTIONS && (
          <p className="text-xs text-neutral-400 italic">
            {t('formFields.maxOptions', { max: MAX_OPTIONS })}
          </p>
        )}
      </div>
    </div>
  );
};

const samePeriod = (a: TimelinePeriod, b: TimelinePeriod) => a.start === b.start && a.end === b.end;

/** Whether the annotator places a timeline's marks or answers once for each of
 *  the periods listed here. Answers are stored against a period's dates, so
 *  once a field is answered its saved periods stay as they are. */
const TimelinePeriodsConfig = ({
  field,
  saved,
  answered,
  onChange,
}: {
  field: Extract<FormField, { type: 'timeline' }>;
  saved: TimelinePeriod[];
  answered: boolean;
  onChange: (next: FormField) => void;
}) => {
  const { t } = useTranslation('campaigns');
  const periods = field.periods ?? null;
  const setPeriods = (next: TimelinePeriod[] | null) => onChange({ ...field, periods: next });
  const patch = (index: number, change: Partial<TimelinePeriod>) =>
    setPeriods((periods ?? []).map((p, i) => (i === index ? { ...p, ...change } : p)));

  return (
    <div className="space-y-2">
      <Switch
        checked={periods !== null}
        disabled={answered}
        onChange={(checked) => setPeriods(checked ? [nextPeriod(undefined)] : null)}
        label={t('formFields.fixedPeriods')}
      />
      {periods && (
        <div className="pl-4 space-y-1.5 border-l-2 border-neutral-100">
          <p className="text-xs text-neutral-500">{t('formFields.fixedPeriodsHelp')}</p>
          {periods.map((period, index) => {
            const locked = answered && saved.some((p) => samePeriod(p, period));
            return (
              <div key={index} className="flex gap-2 items-center">
                <DateField
                  size="sm"
                  value={period.start}
                  disabled={locked}
                  aria-label={t('formFields.periodStart')}
                  onChange={(e) => patch(index, { start: e.target.value })}
                />
                <DateField
                  size="sm"
                  value={period.end}
                  disabled={locked}
                  aria-label={t('formFields.periodEnd')}
                  onChange={(e) => patch(index, { end: e.target.value })}
                />
                <div className="flex-1">
                  <Input
                    type="text"
                    size="sm"
                    value={period.name ?? ''}
                    placeholder={t('formFields.periodName')}
                    onChange={(e) => patch(index, { name: e.target.value || null })}
                    maxLength={60}
                  />
                </div>
                <button
                  onClick={() => setPeriods(periods.filter((_, i) => i !== index))}
                  disabled={locked || periods.length === 1}
                  className="text-sm text-neutral-400 hover:text-red-600 transition-colors px-1"
                  type="button"
                  aria-label={t('formFields.removePeriod')}
                >
                  ✕
                </button>
              </div>
            );
          })}
          <button
            onClick={() => setPeriods([...periods, nextPeriod(periods[periods.length - 1])])}
            disabled={periods.length >= MAX_PERIODS}
            className="text-xs text-brand-700 hover:text-brand-900 underline underline-offset-4 decoration-brand-300 hover:decoration-brand-700 transition-colors cursor-pointer disabled:text-neutral-400 disabled:no-underline disabled:cursor-not-allowed"
            type="button"
          >
            {t('formFields.addPeriod')}
          </button>
        </div>
      )}
    </div>
  );
};

const NumberConfig = ({
  field,
  onChange,
}: {
  field: Extract<FormField, { type: 'number' }>;
  onChange: (next: FormField) => void;
}) => {
  const { t } = useTranslation('campaigns');
  const boundsSet = field.min != null && field.max != null;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-4 gap-2">
        <Select
          value={field.number_type ?? 'float'}
          onChange={(e) => {
            const next = e.target.value;
            if (next === 'int' || next === 'float') {
              onChange({ ...field, number_type: next });
            }
          }}
          size="sm"
        >
          <option value="float">{t('formFields.float')}</option>
          <option value="int">{t('formFields.integer')}</option>
        </Select>
        <Input
          type="number"
          size="sm"
          placeholder={t('formFields.min')}
          value={field.min ?? ''}
          onChange={(e) => {
            const min = e.target.value === '' ? null : Number(e.target.value);
            const slider = (field.slider ?? false) && min != null && field.max != null;
            onChange({ ...field, min, slider });
          }}
        />
        <Input
          type="number"
          size="sm"
          placeholder={t('formFields.max')}
          value={field.max ?? ''}
          onChange={(e) => {
            const max = e.target.value === '' ? null : Number(e.target.value);
            const slider = (field.slider ?? false) && field.min != null && max != null;
            onChange({ ...field, max, slider });
          }}
        />
        <Input
          type="number"
          size="sm"
          placeholder={t('formFields.step')}
          value={field.step ?? ''}
          onChange={(e) => {
            const step = e.target.value === '' ? null : Number(e.target.value);
            onChange({ ...field, step });
          }}
        />
      </div>
      <Switch
        checked={field.slider ?? false}
        onChange={(checked) => onChange({ ...field, slider: checked })}
        disabled={!boundsSet}
        label={t('formFields.slider')}
      />
    </div>
  );
};

const TextConfig = ({
  field,
  onChange,
}: {
  field: Extract<FormField, { type: 'text' }>;
  onChange: (next: FormField) => void;
}) => {
  const { t } = useTranslation('campaigns');
  return (
    <Switch
      checked={field.multiline ?? false}
      onChange={(checked) => onChange({ ...field, multiline: checked })}
      label={t('formFields.multiline')}
    />
  );
};
