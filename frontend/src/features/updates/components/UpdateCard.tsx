import { useTranslation } from 'react-i18next';
import type { UpdateEntry } from '../entries';

const formatDay = (date: string, language: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(language, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

export const UpdateCard = ({ entry }: { entry: UpdateEntry }) => {
  const { t, i18n } = useTranslation('updates');
  const title = t(`entries.${entry.key}.title`);

  return (
    <article data-update={entry.key} className="space-y-3">
      {entry.image && (
        <img
          src={entry.image}
          alt={title}
          className="w-full rounded-lg border border-neutral-200 bg-neutral-50"
        />
      )}
      <div>
        <time dateTime={entry.date} className="text-[11px] text-neutral-500 tabular-nums">
          {formatDay(entry.date, i18n.language)}
        </time>
        <h3 className="mt-0.5 text-sm font-semibold text-neutral-900">{title}</h3>
        <p className="mt-1 text-sm text-neutral-600 leading-relaxed whitespace-pre-line">
          {t(`entries.${entry.key}.body`)}
        </p>
      </div>
    </article>
  );
};
