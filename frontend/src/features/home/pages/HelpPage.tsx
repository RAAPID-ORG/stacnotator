import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { updatesPath } from '~/app/routes';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { IconBook, IconChevronRight, IconMegaphone } from '~/shared/ui/Icons';
import { FadeIn } from '~/shared/ui/motion';

export const HelpPage = () => {
  const { t } = useTranslation();
  const setBreadcrumbs = useLayoutStore((state) => state.setBreadcrumbs);

  useEffect(() => {
    setBreadcrumbs([{ label: t('help.title') }]);
  }, [setBreadcrumbs, t]);

  return (
    <div className="flex-1 overflow-auto">
      <FadeIn className="mx-auto max-w-4xl px-8 py-16">
        <h1 className="text-2xl font-semibold text-neutral-900 tracking-tight">
          {t('help.title')}
        </h1>
        <Link
          to={updatesPath()}
          className="mt-8 flex items-center gap-4 rounded-xl border border-neutral-200 bg-white px-5 py-4 shadow-sm transition-colors hover:border-brand-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600/30"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700 [&>svg]:h-5 [&>svg]:w-5">
            <IconMegaphone />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-neutral-900">{t('help.whatsNew')}</span>
            <span className="block text-sm text-neutral-500">{t('help.whatsNewHint')}</span>
          </span>
          <IconChevronRight className="h-4 w-4 shrink-0 text-neutral-400" />
        </Link>
        <div className="mt-4 rounded-xl border border-neutral-200 bg-white px-6 py-12 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-700 [&>svg]:h-6 [&>svg]:w-6">
            <IconBook />
          </div>
          <p className="text-sm font-medium text-neutral-900">{t('help.comingSoon')}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-neutral-500 leading-relaxed">
            {t('help.workInProgress')}
          </p>
        </div>
      </FadeIn>
    </div>
  );
};
