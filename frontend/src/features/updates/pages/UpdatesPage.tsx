import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { helpPath } from '~/app/routes';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { FadeIn } from '~/shared/ui/motion';
import { UpdateCard } from '../components/UpdateCard';
import { UPDATES } from '../entries';
import { useUpdatesStore } from '../updates.store';

export const UpdatesPage = () => {
  const { t } = useTranslation('updates');
  const setBreadcrumbs = useLayoutStore((state) => state.setBreadcrumbs);
  const markSeen = useUpdatesStore((s) => s.markSeen);

  useEffect(() => {
    setBreadcrumbs([
      { label: t('help.title', { ns: 'common' }), path: helpPath() },
      { label: t('page.title') },
    ]);
  }, [setBreadcrumbs, t]);

  useEffect(markSeen, [markSeen]);

  return (
    <div className="flex-1 overflow-auto">
      <FadeIn className="mx-auto max-w-2xl px-8 py-16">
        <h1 className="text-2xl font-semibold text-neutral-900 tracking-tight">
          {t('page.title')}
        </h1>
        <p className="mt-1 text-sm text-neutral-500">{t('page.subtitle')}</p>
        <div className="mt-8 space-y-6">
          {UPDATES.map((entry) => (
            <div key={entry.key} className="surface p-5">
              <UpdateCard entry={entry} />
            </div>
          ))}
        </div>
      </FadeIn>
    </div>
  );
};
