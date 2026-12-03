import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import type { LabelBase } from '~/api/client';
import { capitalizeFirst } from '~/shared/utils/utility';
import { Spinner } from '~/shared/ui/Spinner';
import { chipGridStyle, CHIP_MIN_WIDTH } from '../../components/chipGrid';
import { FractionSummary } from '../../components/FractionSummary';
import { fractionColor } from '../../campaign/fractions';
import { useFractionStore } from '../../stores/fraction';

/**
 * The label grid while the pixel is a mix: any number of labels may be chosen,
 * each takes a colour, and each needs a probe on the map, placed by clicking
 * there while its chip is the active one. Saving the probes computes the
 * shares; editing unlocks them again.
 */
export function FractionLabels({ labels, disabled }: { labels: LabelBase[]; disabled?: boolean }) {
  const { t } = useTranslation('panels');
  const { labelIds, activeLabelId, probes, saved, computing, error } = useFractionStore(
    useShallow((s) => ({
      labelIds: s.labelIds,
      activeLabelId: s.activeLabelId,
      probes: s.probes,
      saved: s.saved,
      computing: s.computing,
      error: s.error,
    }))
  );
  const store = useFractionStore.getState;
  const locked = disabled || computing || saved !== null;
  const missingProbe = labelIds.some((id) => !probes[id]);
  const share = (labelId: number) => saved?.shares.find((s) => s.labelId === labelId)?.fraction;

  return (
    <div className="flex flex-col gap-1.5" data-testid="fraction-labels">
      <div className="grid gap-1" style={chipGridStyle(CHIP_MIN_WIDTH)}>
        {labels.map((label) => {
          const index = labelIds.indexOf(label.id);
          const chosen = index >= 0;
          const color = chosen ? fractionColor(index) : undefined;
          const active = chosen && label.id === activeLabelId && !saved;
          const fraction = share(label.id);
          return (
            <div key={label.id} className="flex min-w-0 items-center gap-0.5">
              <button
                type="button"
                data-label-id={label.id}
                data-fraction-chosen={chosen || undefined}
                disabled={locked}
                onClick={() => store().chooseLabel(label.id)}
                title={chosen ? t('fractions.activateTitle') : t('fractions.chooseTitle')}
                className={`grow min-w-0 self-stretch flex items-center justify-between gap-2 rounded border px-2.5 py-1 text-left text-[11px] font-medium transition-colors ${
                  chosen
                    ? 'bg-white text-neutral-900 font-semibold'
                    : 'bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100'
                } ${active ? 'ring-2 ring-offset-1' : ''} ${
                  locked ? 'cursor-not-allowed' : 'cursor-pointer'
                } ${disabled ? 'opacity-50' : ''}`}
                style={
                  chosen
                    ? ({ borderColor: color, '--tw-ring-color': color } as React.CSSProperties)
                    : undefined
                }
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-3 w-3 flex-shrink-0 rounded-full border"
                    style={
                      chosen
                        ? { backgroundColor: color, borderColor: color }
                        : { borderColor: '#a3a3a3' }
                    }
                  />
                  <span className="min-w-0 break-words leading-tight">
                    {capitalizeFirst(label.name)}
                  </span>
                </span>
                <span className="flex flex-shrink-0 items-center text-[10px] tabular-nums text-neutral-500">
                  {fraction !== undefined
                    ? `${Math.round(fraction * 100)}%`
                    : chosen
                      ? probes[label.id]
                        ? t('fractions.probePlaced')
                        : t('fractions.probeMissing')
                      : null}
                </span>
              </button>
              {chosen && !locked && (
                <button
                  type="button"
                  onClick={() => store().dropLabel(label.id)}
                  aria-label={t('fractions.drop', { label: label.name })}
                  title={t('fractions.drop', { label: label.name })}
                  className="h-5 w-5 flex-shrink-0 rounded text-[11px] text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 cursor-pointer"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
      </div>

      <p className="text-[10px] text-neutral-500" data-testid="fraction-status">
        {saved
          ? t('fractions.savedHelp')
          : labelIds.length < 2
            ? t('fractions.chooseHelp')
            : missingProbe
              ? t('fractions.placeHelp')
              : t('fractions.readyHelp')}
      </p>

      {error && (
        <p role="alert" className="text-[10px] text-red-600">
          {'key' in error ? t(`fractions.errors.${error.key}`) : error.message}
        </p>
      )}

      {labelIds.length >= 2 && (
        <div className="flex items-center gap-2">
          {saved ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => store().editProbes()}
              data-testid="fraction-edit"
              className="rounded border border-neutral-300 px-2 py-0.5 text-[11px] text-neutral-700 hover:bg-neutral-100 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('fractions.edit')}
            </button>
          ) : (
            <button
              type="button"
              disabled={disabled || computing || missingProbe}
              onClick={() => void store().saveProbes()}
              data-testid="fraction-save"
              className="flex items-center gap-1 rounded bg-brand-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-brand-700 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              {computing && <Spinner size="xs" />}
              {t('fractions.save')}
            </button>
          )}
        </div>
      )}

      <FractionSummary />
    </div>
  );
}
