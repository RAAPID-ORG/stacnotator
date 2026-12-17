import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { updateAnnotation, type AnnotationOut } from '~/api/client';
import { Textarea } from '~/shared/ui/forms';
import type { FormValues } from '../../campaign/annotation';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { handleError } from '~/shared/utils/errorHandler';
import {
  extendedLabels,
  formValuesEqual,
  labelsForGeometry,
  validateForm,
  wktToGeometry,
} from '../../campaign/annotation';
import { useCampaign, useCanModifyAnnotation } from '../../stores/campaign';
import { usePrefsStore } from '../../stores/prefs';
import { useWorkStore } from '../../stores/work';
import { labelSwatch } from '../../campaign/labelStyle';
import { FormFields } from '../../components/FormFields';
import { LabelChips } from '../../components/LabelChips';
import { CHIP_MIN_WIDTH } from '../../components/chipGrid';

function DetailsForm({ annotation }: { annotation: AnnotationOut }) {
  const { t } = useTranslation(['panels', 'annotation']);
  const campaign = useCampaign();
  const [labelId, setLabelId] = useState<number | null>(annotation.label_id);
  const [values, setValues] = useState<FormValues>(annotation.form_values ?? {});
  const [comment, setComment] = useState(annotation.comment ?? '');
  const [flagComment, setFlagComment] = useState(annotation.flag_comment ?? '');
  const [saving, setSaving] = useState(false);
  const showAlert = useLayoutStore((s) => s.showAlert);
  const readOnly = !useCanModifyAnnotation()(annotation);

  const labelStyles = usePrefsStore((s) => s.labelStyles);
  const labels = extendedLabels(campaign).map((label) => labelSwatch(label, labelStyles[label.id]));
  const selectable = labelsForGeometry(labels, wktToGeometry(annotation.geometry_wkt)).filter(
    (l) => !l.archived
  );
  const fields = campaign.settings.form_fields;
  const answersDirty = !formValuesEqual(values, annotation.form_values ?? {});
  const commentDirty = comment !== (annotation.comment ?? '');
  const dirty = answersDirty || commentDirty;

  /** Picking a label saves it, as the flag does: the map paints the shape by its
   *  label, so a pick waiting on a separate save looked done and was not. */
  const saveLabel = async (next: number) => {
    if (next === labelId) return;
    const previous = labelId;
    setLabelId(next);
    if (!(await save(next))) setLabelId(previous);
  };

  const save = async (labelId: number | null): Promise<boolean> => {
    if (labelId === null) return false;
    const answersChanged = labelId !== annotation.label_id || answersDirty;
    if (answersChanged) {
      const { ok, missing, invalidNumber } = validateForm(fields, values);
      if (invalidNumber !== undefined) {
        showAlert(t('annotation:formFields.invalidNumber', { field: invalidNumber }), 'error');
        return false;
      }
      if (!ok) {
        showAlert(t('editDetails.missingRequired', { fields: missing.join(', ') }), 'error');
        return false;
      }
    }
    const body = {
      ...(answersChanged ? { label_id: labelId, form_values: values } : {}),
      ...(commentDirty ? { comment } : {}),
    };
    setSaving(true);
    try {
      const result = await updateAnnotation({
        path: { campaign_id: campaign.id, annotation_id: annotation.id },
        body,
        throwOnError: true,
      });
      useWorkStore.getState().setEditAnnotation(result.data);
      // The label decides how the map paints it, so the overlay has to learn
      // about the new one; the geometry is the session's, untouched here.
      const geometry = useWorkStore.getState().edit?.geometry;
      if (geometry) {
        useWorkStore
          .getState()
          .recordWrites([{ id: annotation.id, labelId, geometry, origin: 'local' }]);
      }
      showAlert(t('editDetails.updated'), 'success');
      return true;
    } catch (error) {
      handleError(error, t('editDetails.updateFailed'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  // A label switch mid-reshape would leave map and form disagreeing; finish one first.
  const reshaping = useWorkStore((s) => s.edit?.pending != null);

  return (
    <div className="flex flex-col gap-1.5 pt-2 border-t border-neutral-200">
      <span className="text-[10px] font-semibold text-neutral-500 uppercase tracking-wide">
        {t('editDetails.selected', { id: annotation.id })}
      </span>

      {readOnly && (
        <span className="text-[11px] text-neutral-500" data-testid="annotation-read-only">
          {t('editDetails.readOnly')}
        </span>
      )}

      {labels
        .filter((l) => l.archived && l.id === labelId)
        .map((l) => (
          <span key={l.id} className="text-xs text-neutral-500">
            {l.name}
          </span>
        ))}
      {selectable.length > 0 && (
        <LabelChips
          minWidth={CHIP_MIN_WIDTH}
          labels={selectable}
          selectedId={labelId}
          onSelect={(label) => void saveLabel(label.id)}
          disabled={saving || readOnly || reshaping}
          showIndex={false}
        />
      )}
      {reshaping && selectable.length > 1 && (
        <span className="text-[11px] text-neutral-500">{t('editDetails.finishReshapeFirst')}</span>
      )}

      {fields.length > 0 && (
        <div className="flex flex-wrap border-t border-l border-neutral-100 rounded">
          <FormFields
            fields={fields}
            values={values}
            onChange={setValues}
            activeFieldIndex={null}
            disabled={saving || readOnly}
          />
        </div>
      )}

      <label className="flex flex-col gap-1 text-[11px] text-neutral-600">
        {t('editDetails.comment')}
        <Textarea
          size="sm"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          disabled={saving || readOnly}
          placeholder={t('task.commentPlaceholder')}
          rows={3}
          maxLength={5000}
        />
      </label>

      <label
        hidden={readOnly}
        className="flex items-center gap-1.5 cursor-pointer select-none"
        title={t('editDetails.flagTitle')}
      >
        <input
          type="checkbox"
          checked={annotation.flagged_for_review ?? false}
          onChange={(e) =>
            void useWorkStore
              .getState()
              .saveEditFlag(e.target.checked, e.target.checked ? flagComment || null : null)
          }
          className="w-3.5 h-3.5 rounded border-neutral-300 text-rose-600 focus:ring-rose-500"
        />
        <span
          className={`text-[11px] ${annotation.flagged_for_review ? 'text-rose-700 font-semibold' : 'text-neutral-600'}`}
        >
          {t('editDetails.flag')}
        </span>
      </label>

      {annotation.flagged_for_review && (
        <textarea
          value={flagComment}
          onChange={(e) => setFlagComment(e.target.value)}
          onBlur={() => {
            if ((annotation.flag_comment ?? '') !== flagComment) {
              void useWorkStore.getState().saveEditFlag(true, flagComment || null);
            }
          }}
          placeholder={t('editDetails.flagPlaceholder')}
          rows={2}
          maxLength={5000}
          className="w-full resize-none px-2.5 py-2 text-xs text-neutral-900 bg-white border border-neutral-300 rounded-md focus:outline-none focus:border-brand-500"
        />
      )}

      {!readOnly && (
        <button
          type="button"
          data-testid="edit-details-save"
          onClick={() => void save(labelId)}
          disabled={saving || !dirty || labelId === null}
          className="self-start px-3 py-1.5 rounded text-[11px] font-semibold bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
        >
          {t('editDetails.save')}
        </button>
      )}
    </div>
  );
}

export function EditDetails() {
  const selection = useWorkStore((s) => s.selection);
  const annotation = useWorkStore((s) => s.edit?.annotation ?? null);

  // A box selection of many has no single record to edit; the overlay's
  // delete is what acts on those.
  if (selection.length !== 1 || !annotation || annotation.id !== selection[0]) return null;

  return <DetailsForm key={annotation.id} annotation={annotation} />;
}
