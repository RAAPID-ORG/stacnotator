import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { helpGuidePath } from '~/app/routes';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { IconButton, Input } from '~/shared/ui/forms';
import {
  IconBook,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconImage,
  IconSearch,
} from '~/shared/ui/Icons';
import { FadeIn } from '~/shared/ui/motion';
import {
  FAQ,
  GUIDES,
  normalize,
  toSearchText,
  useGuideContent,
  type FaqEntry,
  type FaqItemId,
} from '../help/content';

const GUIDE_ICONS = { campaign: IconBook, imagery: IconImage } as const;

export const HelpPage = () => {
  const { t } = useTranslation('help');
  const { t: tCommon } = useTranslation();
  const { hash } = useLocation();
  const setBreadcrumbs = useLayoutStore((state) => state.setBreadcrumbs);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [openId, setOpenId] = useState<FaqItemId | null>(null);
  const { guides } = useGuideContent();

  useEffect(() => {
    setBreadcrumbs([{ label: tCommon('help.title') }]);
  }, [setBreadcrumbs, tCommon]);

  useEffect(() => {
    const id = hash.startsWith('#faq-') ? hash.slice(5) : '';
    if (!FAQ.some(({ items }) => (items as readonly string[]).includes(id))) return;
    setOpenId(id as FaqItemId);
    requestAnimationFrame(() =>
      document.getElementById(`faq-${id}`)?.scrollIntoView({ block: 'start' })
    );
  }, [hash]);

  const entries = useMemo(
    () =>
      new Map(
        FAQ.flatMap(({ items }) => items).map((id) => {
          const entry = t(`items.${id}`, { returnObjects: true }) as FaqEntry;
          const text = toSearchText(entry.question, entry.answer, entry.steps, entry.note);
          return [id, { entry, searchText: text }];
        })
      ),
    [t]
  );

  const sections = useMemo(
    () =>
      GUIDES.flatMap((guide) => {
        const content = guides[guide.id].sections;
        return guide.sections.map(({ id }) => {
          const section = content[id];
          return {
            guideId: guide.id,
            id,
            title: section.title,
            searchText: toSearchText(
              section.title,
              section.body,
              section.steps,
              section.tips,
              section.onAnnotate
            ),
          };
        });
      }),
    [guides]
  );

  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const searching = terms.length > 0;
  const matchesAll = (text: string) => terms.every((term) => text.includes(term));
  const sectionHits = searching ? sections.filter((s) => matchesAll(s.searchText)) : [];
  const groups = FAQ.map(({ group, items }) => ({
    group,
    items: searching ? items.filter((id) => matchesAll(entries.get(id)?.searchText ?? '')) : items,
  })).filter(({ items }) => items.length > 0);
  const nothingFound = searching && groups.length === 0 && sectionHits.length === 0;

  return (
    <div className="flex-1 overflow-auto">
      <FadeIn className="mx-auto max-w-4xl px-8 py-16">
        <h1 className="page-title">{tCommon('help.title')}</h1>
        <p className="page-subtitle">{t('subtitle')}</p>

        <div className="relative mt-6">
          <IconSearch className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
          <Input
            ref={searchRef}
            type="text"
            className="pl-8 pr-8"
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="faq-search"
          />
          {query && (
            <IconButton
              className="absolute right-2 top-1/2 -translate-y-1/2"
              aria-label={t('clearSearch')}
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
            >
              <IconClose className="w-3.5 h-3.5" />
            </IconButton>
          )}
        </div>

        <p role="status" className="mt-8 text-sm text-neutral-500 empty:hidden">
          {nothingFound ? t('noResults', { query: query.trim() }) : ''}
        </p>

        {!searching && (
          <section className="mt-10">
            <h2 className="section-heading">{t('guidesHeading')}</h2>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {GUIDES.map(({ id }) => {
                const Icon = GUIDE_ICONS[id];
                return (
                  <Link
                    key={id}
                    to={helpGuidePath(id)}
                    className="group flex flex-col rounded-xl border border-neutral-200 bg-white p-5 shadow-sm transition-colors hover:border-brand-300"
                    data-testid="help-guide-card"
                  >
                    <Icon className="h-5 w-5 text-brand-600" />
                    <span className="mt-3 text-sm font-semibold text-neutral-900">
                      {guides[id].title}
                    </span>
                    <span className="mt-1 flex-1 text-sm text-neutral-600">
                      {guides[id].summary}
                    </span>
                    <span className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-brand-700">
                      {t('readGuide')}
                      <IconChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {sectionHits.length > 0 && (
          <section className="mt-10">
            <h2 className="section-heading">{t('sectionResults')}</h2>
            <div className="mt-3 divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
              {sectionHits.map((hit) => (
                <Link
                  key={`${hit.guideId}-${hit.id}`}
                  to={`${helpGuidePath(hit.guideId)}#${hit.id}`}
                  className="flex items-center gap-3 px-5 py-3 text-sm hover:bg-neutral-50"
                  data-testid="help-section-hit"
                >
                  <span className="flex-1">
                    <span className="block font-medium text-neutral-900">{hit.title}</span>
                    <span className="block text-xs text-neutral-500">
                      {guides[hit.guideId].title}
                    </span>
                  </span>
                  <IconChevronRight className="h-3.5 w-3.5 text-neutral-400" />
                </Link>
              ))}
            </div>
          </section>
        )}

        {groups.length > 0 && !searching && (
          <h2 className="mt-12 text-lg font-semibold text-neutral-900">{t('faqHeading')}</h2>
        )}

        {groups.map(({ group, items }) => (
          <section key={group} className="mt-8">
            <h3 className="section-heading">{t(`groups.${group}`)}</h3>
            <div className="mt-3 divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
              {items.map((id) => {
                const entry = entries.get(id)?.entry;
                if (!entry) return null;
                const expanded = searching || openId === id;
                return (
                  <div key={id} id={`faq-${id}`} className="scroll-mt-6" data-testid="faq-item">
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-5 py-4 text-left text-sm font-medium text-neutral-900 hover:bg-neutral-50 disabled:cursor-default disabled:hover:bg-transparent"
                      aria-expanded={expanded}
                      aria-controls={`faq-${id}-answer`}
                      onClick={() => setOpenId(openId === id ? null : id)}
                      disabled={searching}
                    >
                      <span className="flex-1">{entry.question}</span>
                      {!searching && (
                        <IconChevronDown
                          className={`h-3.5 w-3.5 shrink-0 text-neutral-500 transition-transform ${
                            expanded ? 'rotate-180' : ''
                          }`}
                        />
                      )}
                    </button>
                    {expanded && (
                      <div
                        id={`faq-${id}-answer`}
                        className="space-y-3 px-5 pb-5 text-sm leading-relaxed text-neutral-700"
                      >
                        {entry.answer.map((paragraph) => (
                          <p key={paragraph}>{paragraph}</p>
                        ))}
                        {entry.steps && (
                          <ol className="list-decimal space-y-2 pl-5">
                            {entry.steps.map((step) => (
                              <li key={step}>{step}</li>
                            ))}
                          </ol>
                        )}
                        {entry.note && <p className="text-neutral-500">{entry.note}</p>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </FadeIn>
    </div>
  );
};
