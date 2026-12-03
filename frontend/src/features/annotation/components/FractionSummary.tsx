import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { capitalizeFirst } from '~/shared/utils/utility';
import { fractionColor } from '../campaign/fractions';
import { useCampaign } from '../stores/campaign';
import { useFractionStore } from '../stores/fraction';

/**
 * A saved mix as one stacked bar, each label in its fraction colour with its
 * share. Shown under the labels and in the timeseries window, so the probes'
 * lines and the shares they produced are read together. Nothing while no mix
 * is saved.
 */
export function FractionSummary({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation('panels');
  const labels = useCampaign().settings.labels;
  const saved = useFractionStore((s) => (s.mixed ? s.saved : null));
  const labelIds = useFractionStore((s) => s.labelIds);

  const parts = useMemo(() => {
    if (!saved) return [];
    const names = new Map(labels.map((l) => [l.id, l.name]));
    return saved.shares.map((share) => ({
      ...share,
      name: capitalizeFirst(names.get(share.labelId) ?? ''),
      color: fractionColor(Math.max(0, labelIds.indexOf(share.labelId))),
    }));
  }, [saved, labels, labelIds]);

  if (!saved) return null;
  return (
    <div data-testid="fraction-summary" className={compact ? 'mb-1' : ''}>
      <div className="flex h-2 w-full overflow-hidden rounded-sm bg-neutral-100">
        {parts.map((p) => (
          <div
            key={p.labelId}
            style={{ width: `${p.fraction * 100}%`, backgroundColor: p.color }}
            title={`${p.name}: ${Math.round(p.fraction * 100)}%`}
          />
        ))}
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-neutral-600">
        {parts.map((p) => (
          <span key={p.labelId} className="flex items-center gap-1 tabular-nums">
            <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: p.color }} />
            <span className="font-semibold">{p.name}</span> {Math.round(p.fraction * 100)}%
          </span>
        ))}
        {!compact && saved.sharedDates !== null && (
          <span className="text-neutral-400">
            {t('fractions.sharedDates', { count: saved.sharedDates })}
          </span>
        )}
      </div>
    </div>
  );
}
