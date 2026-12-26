import { useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { projectsPath } from '~/app/routes';
import { FadeIn } from '~/shared/ui/motion';
import { RecentCampaigns } from '../RecentCampaigns';

const FEATURES = [
  'imagery',
  'labelling',
  'timeSeries',
  'teams',
  'review',
  'layers',
  'embeddings',
  'sdk',
  'visualizers',
  'agents',
] as const;

export const HomePage = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const setBreadcrumbs = useLayoutStore((state) => state.setBreadcrumbs);

  useEffect(() => {
    setBreadcrumbs([]);
  }, [setBreadcrumbs]);

  return (
    <div className="flex-1 overflow-auto">
      <FadeIn className="mx-auto max-w-4xl px-8 py-16">
        <div className="mb-10">
          <h1 className="text-2xl font-semibold text-neutral-900 tracking-tight">STACNotator</h1>
          <p className="mt-3 text-[15px] text-neutral-600 leading-relaxed max-w-2xl">
            {t('home.intro')}
          </p>
        </div>

        <div className="mb-12 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <button
            onClick={() => navigate(projectsPath())}
            type="button"
            className="text-brand-700 hover:text-brand-900 underline underline-offset-4 decoration-brand-300 hover:decoration-brand-700 transition-colors cursor-pointer"
          >
            {t('home.browseProjects')}
          </button>
          <a
            href="https://github.com/RAAPID-ORG/stacnotator"
            target="_blank"
            rel="noreferrer"
            className="text-neutral-500 hover:text-neutral-800 underline underline-offset-4 decoration-neutral-300 hover:decoration-neutral-700 transition-colors"
          >
            {t('home.sourceOnGithub')}
          </a>
        </div>

        <RecentCampaigns />

        <section className="mb-12">
          <h2 className="text-[11px] font-medium text-neutral-500 uppercase tracking-wider mb-4">
            {t('home.features')}
          </h2>
          <OverviewVideo />
          <dl className="space-y-5">
            {FEATURES.map((feature) => (
              <Feature
                key={feature}
                title={t(`home.featureList.${feature}.title`)}
                body={t(`home.featureList.${feature}.body`)}
              />
            ))}
          </dl>
        </section>

        <div className="mt-16 pt-6 border-t border-neutral-200 text-[12px] text-neutral-500 leading-relaxed max-w-2xl">
          <Trans
            t={t}
            i18nKey="home.earlyAccess"
            components={{
              link: (
                <a
                  href="https://github.com/RAAPID-ORG/stacnotator"
                  target="_blank"
                  rel="noreferrer"
                  className="text-neutral-700 hover:text-neutral-900 underline underline-offset-2"
                />
              ),
            }}
          />
        </div>
      </FadeIn>
    </div>
  );
};

const OverviewVideo = () => {
  const { t } = useTranslation();

  return (
    <figure className="mb-10 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-2xl">
      <figcaption className="border-b border-neutral-200 px-4 py-3 text-sm font-medium text-neutral-900">
        {t('home.videoTitle')}
      </figcaption>
      <video
        controls
        playsInline
        preload="none"
        poster="/media/stacnotator-features-poster.jpg"
        aria-label={t('home.videoLabel')}
        className="block w-full aspect-[1920/1084]"
      >
        <source src="/media/stacnotator-features.mp4" type="video/mp4" />
      </video>
    </figure>
  );
};

const Feature = ({ title, body }: { title: string; body: string }) => (
  <div>
    <dt className="text-sm font-medium text-neutral-900 mb-0.5">{title}</dt>
    <dd className="text-[13px] text-neutral-600 leading-relaxed">{body}</dd>
  </div>
);
