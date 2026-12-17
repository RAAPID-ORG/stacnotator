import { useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { LabelBase } from '~/api/client';
import { Input, Select } from '~/shared/ui/forms';
import { nextDefinitionId } from '../utils/formFields';

const GEOMETRY_TYPES = [
  { value: 'point', icon: '●' },
  { value: 'polygon', icon: '▰' },
  { value: 'line', icon: '━' },
] as const;

interface LabelsEditorProps {
  value: LabelBase[];
  onChange: (labels: LabelBase[]) => void;
  readOnly?: boolean;
  /** When true (Explore), show geometry type selector per label */
  showGeometryType?: boolean;
  saved?: LabelBase[];
}

export const LabelsEditor = ({
  value,
  onChange,
  readOnly = false,
  showGeometryType = false,
  saved = [],
}: LabelsEditorProps) => {
  const { t } = useTranslation('campaigns');
  const inputRefs = useRef<Map<number, HTMLInputElement>>(new Map());

  const addLabel = useCallback(() => {
    const nextId = nextDefinitionId([...saved, ...value]);
    const newLabel: LabelBase = { id: nextId, name: '' };
    if (showGeometryType) {
      newLabel.geometry_type = 'polygon';
    }
    onChange([...value, newLabel]);

    // Focus the new input after React re-renders
    requestAnimationFrame(() => {
      inputRefs.current.get(nextId)?.focus();
    });
  }, [value, saved, onChange, showGeometryType]);

  const updateLabel = (id: number, name: string) => {
    onChange(value.map((l) => (l.id === id ? { ...l, name } : l)));
  };

  const updateGeometryType = (id: number, geometry_type: 'point' | 'polygon' | 'line') => {
    onChange(value.map((l) => (l.id === id ? { ...l, geometry_type } : l)));
  };

  const removeLabel = (id: number) => {
    onChange(value.filter((l) => l.id !== id));
  };

  return (
    <div className="space-y-2">
      {value.map((label) => (
        <div key={label.id} className="flex gap-2 items-center">
          <span className="text-xs text-neutral-500 w-8">{label.id}</span>

          <div className="flex-1">
            <Input
              type="text"
              value={label.name}
              placeholder={t('labelsEditor.classPlaceholder')}
              ref={(el) => {
                if (el) inputRefs.current.set(label.id, el);
                else inputRefs.current.delete(label.id);
              }}
              onChange={(e) => updateLabel(label.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addLabel();
                }
              }}
              disabled={readOnly}
            />
          </div>

          {showGeometryType && (
            <div className="w-36">
              <Select
                value={label.geometry_type || 'polygon'}
                onChange={(e) =>
                  updateGeometryType(label.id, e.target.value as 'point' | 'polygon' | 'line')
                }
                disabled={readOnly}
              >
                {GEOMETRY_TYPES.map((gt) => (
                  <option key={gt.value} value={gt.value}>
                    {gt.icon} {t(`labelsEditor.geometry.${gt.value}`)}
                  </option>
                ))}
              </Select>
            </div>
          )}

          {!readOnly && (
            <button
              onClick={() => removeLabel(label.id)}
              className="text-sm text-neutral-400 hover:text-red-600 transition-colors px-1"
              type="button"
              aria-label={t('labelsEditor.removeLabel')}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      {saved.some((label) => label.archived) && (
        <details className="text-sm text-neutral-600">
          <summary className="cursor-pointer">{t('labelsEditor.archived')}</summary>
          {saved
            .filter((label) => label.archived)
            .map((label) => (
              <div key={label.id} className="flex gap-2 py-1">
                <span className="w-8">{label.id}</span>
                <span>{label.name}</span>
                {label.geometry_type && (
                  <span>({t(`labelsEditor.geometry.${label.geometry_type}`)})</span>
                )}
              </div>
            ))}
        </details>
      )}

      {!readOnly && (
        <button
          onClick={addLabel}
          className="text-sm text-brand-700 hover:text-brand-900 underline underline-offset-4 decoration-brand-300 hover:decoration-brand-700 transition-colors cursor-pointer"
          type="button"
        >
          {t('labelsEditor.addClass')}
        </button>
      )}
    </div>
  );
};
