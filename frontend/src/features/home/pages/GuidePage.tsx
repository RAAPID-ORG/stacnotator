import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { helpGuidePath, helpPath } from '~/app/routes';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { IconChevronLeft, IconChevronRight } from '~/shared/ui/Icons';
import { FadeIn } from '~/shared/ui/motion';
import {
  GUIDES,
  useGuideContent,
  type FaqEntry,
  type GuideSection,
  type GuideSectionConfig,
} from '../help/content';

const SCENARIOS_ID = 'scenarios';

const Callout = ({ n }: { n: number }) => (
  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#c2410c] text-[11px] font-semibold text-white">
    {n}
  </span>
);

const FigureBlock = ({ id }: { id: string }) => {
  const { t } = useTranslation('help');
  const { figures, figureSrc } = useGuideContent();
  const figure = figures[id];
  const src = figureSrc(id);
  return (
    <figure className="overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
      <a href={src} target="_blank" rel="noreferrer" title={t('openFullSize')}>
        <img
          src={src}
          alt={figure.alt}
          loading="lazy"
          className="block w-full border-b border-neutral-200 bg-neutral-50"
        />
      </a>
      <figcaption className="space-y-3 px-5 py-4 text-sm text-neutral-700">
        <p>{figure.caption}</p>
        {figure.callouts.length > 0 && (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
              {t('inScreenshot')}
            </p>
            <ol className="mt-2 space-y-1.5">
              {figure.callouts.map((callout, i) => (
                <li key={callout} className="flex gap-2">
                  <Callout n={i + 1} />
                  <span>{callout}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </figcaption>
    </figure>
  );
};

const Section = ({ section, config }: { section: GuideSection; config: GuideSectionConfig }) => {
  const { t } = useTranslation('help');
  const { guides } = useGuideContent();
  return (
    <section id={config.id} className="scroll-mt-6 border-t border-neutral-200 pt-10">
      <h2 className="text-lg font-semibold text-neutral-900">{section.title}</h2>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-neutral-700">
        {section.body.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        {section.steps && (
          <ol className="list-decimal space-y-2 pl-5">
            {section.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}
      </div>
      {section.onAnnotate && (
        <div className="mt-4 rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-800">
          <p className="font-medium text-neutral-900">{t('onAnnotate')}</p>
          <p className="mt-1">{section.onAnnotate}</p>
        </div>
      )}
      {section.tips && (
        <div className="mt-4 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-neutral-800">
          <p className="font-medium text-brand-800">{t('tips')}</p>
          <ul className="mt-1.5 list-disc space-y-1.5 pl-5">
            {section.tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </div>
      )}
      {config.figures && (
        <div className="mt-6 space-y-6">
          {config.figures.map((id) => (
            <FigureBlock key={id} id={id} />
          ))}
        </div>
      )}
      {(config.guide || config.faq) && (
        <div className="mt-5 space-y-2 text-sm">
          {config.guide && (
            <Link
              to={helpGuidePath(config.guide)}
              className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
            >
              {t('relatedGuide', { title: guides[config.guide].title })}
              <IconChevronRight className="h-3.5 w-3.5" />
            </Link>
          )}
          {config.faq && (
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                {t('relatedQuestions')}
              </p>
              <ul className="mt-1.5 space-y-1">
                {config.faq.map((id) => (
                  <li key={id}>
                    <Link to={`${helpPath()}#faq-${id}`} className="text-brand-700 hover:underline">
                      {(t(`items.${id}`, { returnObjects: true }) as FaqEntry).question}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export const GuidePage = () => {
  const { t } = useTranslation('help');
  const { t: tCommon } = useTranslation();
  const { guideId } = useParams();
  const { hash } = useLocation();
  const setBreadcrumbs = useLayoutStore((state) => state.setBreadcrumbs);
  const { guides } = useGuideContent();
  const config = GUIDES.find(({ id }) => id === guideId);
  const guide = config ? guides[config.id] : null;
  const title = guide?.title;

  useEffect(() => {
    setBreadcrumbs([
      { label: tCommon('help.title'), path: helpPath() },
      ...(title ? [{ label: title }] : []),
    ]);
  }, [setBreadcrumbs, tCommon, title]);

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hash) {
      scrollRef.current?.scrollTo({ top: 0 });
      return;
    }
    requestAnimationFrame(() =>
      document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView()
    );
  }, [hash, guideId]);

  if (!config || !guide) {
    return (
      <div className="flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl px-8 py-16 text-sm text-neutral-600">
          <p>{t('notFound')}</p>
          <Link to={helpPath()} className="mt-3 inline-block text-brand-700 hover:underline">
            {t('backToHelp')}
          </Link>
        </div>
      </div>
    );
  }

  const toc = [
    ...config.sections.map(({ id }) => ({ id, title: guide.sections[id].title })),
    { id: SCENARIOS_ID, title: t('scenariosTitle') },
  ];

  return (
    <div ref={scrollRef} className="flex-1 overflow-auto" data-testid="help-guide">
      <FadeIn className="mx-auto flex max-w-6xl gap-12 px-8 py-16">
        <article className="min-w-0 max-w-3xl flex-1">
          <Link
            to={helpPath()}
            className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800"
          >
            <IconChevronLeft className="h-3.5 w-3.5" />
            {t('backToHelp')}
          </Link>
          <h1 className="page-title mt-4">{guide.title}</h1>
          <p className="page-subtitle">{guide.summary}</p>

          <div className="mt-10 space-y-10">
            {config.sections.map((section) => (
              <Section key={section.id} section={guide.sections[section.id]} config={section} />
            ))}

            <section id={SCENARIOS_ID} className="scroll-mt-6 border-t border-neutral-200 pt-10">
              <h2 className="text-lg font-semibold text-neutral-900">{t('scenariosTitle')}</h2>
              <p className="mt-2 text-sm text-neutral-600">{t('scenariosIntro')}</p>
              <div className="mt-5 space-y-4">
                {config.scenarios.map((id) => {
                  const scenario = guide.scenarios[id];
                  return (
                    <div
                      key={id}
                      id={`scenario-${id}`}
                      className="scroll-mt-6 rounded-xl border border-neutral-200 bg-white p-5 text-sm shadow-sm"
                    >
                      <h3 className="font-semibold text-neutral-900">{scenario.title}</h3>
                      <p className="mt-2 text-neutral-700">
                        <span className="font-medium text-neutral-900">{t('goal')}: </span>
                        {scenario.goal}
                      </p>
                      <ol className="mt-3 list-decimal space-y-2 pl-5 text-neutral-700">
                        {scenario.steps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                      <p className="mt-3 text-neutral-700">
                        <span className="font-medium text-neutral-900">{t('result')}: </span>
                        {scenario.result}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </article>

        <nav className="sticky top-0 hidden w-56 shrink-0 self-start pt-24 lg:block">
          <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
            {t('onThisPage')}
          </p>
          <ul className="mt-3 space-y-1.5 border-l border-neutral-200 text-sm">
            {toc.map(({ id, title }) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className="-ml-px block border-l border-transparent pl-3 text-neutral-600 hover:border-neutral-400 hover:text-neutral-900"
                >
                  {title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </FadeIn>
    </div>
  );
};
