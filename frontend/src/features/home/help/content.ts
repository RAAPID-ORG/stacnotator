import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { guideContent } from '~/shared/i18n/resources';

export const FAQ = [
  {
    group: 'assignments',
    items: ['assigneeVsReviewer', 'customAssignments', 'notInProject', 'secondRound'],
  },
  { group: 'imagery', items: ['newSourceMissing', 'blackOrWhite', 'notLoading', 'tooManySlices'] },
  {
    group: 'labelling',
    items: ['labelPerDate', 'multipleLabels', 'nearLocation', 'extraFindings'],
  },
  { group: 'agreement', items: ['disagreement'] },
] as const;

export type FaqItemId = (typeof FAQ)[number]['items'][number];

export interface FaqEntry {
  question: string;
  answer: string[];
  steps?: string[];
  note?: string;
}

export type GuideId = 'campaign' | 'imagery';

export interface GuideSectionConfig {
  id: string;
  figures?: string[];
  faq?: FaqItemId[];
  guide?: GuideId;
}

export interface GuideConfig {
  id: GuideId;
  sections: GuideSectionConfig[];
  scenarios: string[];
}

export const GUIDES: GuideConfig[] = [
  {
    id: 'campaign',
    sections: [
      { id: 'plan' },
      { id: 'create', figures: ['campaign-name'] },
      { id: 'area', figures: ['campaign-area'] },
      { id: 'classes', figures: ['campaign-classes'] },
      {
        id: 'forms',
        figures: ['form-fields-editor', 'form-fields-annotate'],
        faq: ['labelPerDate', 'multipleLabels'],
      },
      { id: 'imagery', figures: ['imagery-step'], guide: 'imagery' },
      { id: 'access', figures: ['campaign-access'], faq: ['extraFindings'] },
      { id: 'tasks', figures: ['tasks-add', 'tasks-sampling'] },
      { id: 'output', figures: ['campaign-task-output'], faq: ['nearLocation'] },
      {
        id: 'assign',
        figures: ['tasks-assign', 'tasks-reviews'],
        faq: ['assigneeVsReviewer', 'customAssignments', 'notInProject', 'secondRound'],
      },
      { id: 'guide', figures: ['campaign-guide-editor'] },
      { id: 'annotate', figures: ['annotate'] },
      { id: 'progress', figures: ['tasks-progress', 'tasks-statistics'], faq: ['disagreement'] },
    ],
    scenarios: ['cropTypes', 'fieldBoundaries', 'rareObjects', 'doubleLabelling'],
  },
  {
    id: 'imagery',
    sections: [
      { id: 'concepts' },
      {
        id: 'browsing',
        figures: [
          'annotate-map-controls',
          'annotate-layer-menu',
          'annotate-viz-editor',
          'annotate-imagery',
        ],
      },
      { id: 'choose', figures: ['source-chooser'] },
      { id: 'dates', figures: ['source-dates'] },
      { id: 'visualization', figures: ['source-visualization', 'visualization-advanced'] },
      { id: 'cover', figures: ['cover-slice'] },
      { id: 'basemaps', figures: ['imagery-tab'] },
      { id: 'registration', figures: ['edit-source'] },
      { id: 'layout', figures: ['edit-layout'] },
      { id: 'timeseries', figures: ['timeseries'] },
      {
        id: 'troubleshooting',
        faq: ['newSourceMissing', 'blackOrWhite', 'notLoading', 'tooManySlices'],
      },
    ],
    scenarios: ['cropCalendar', 'cloudyTropics', 'smallFeatures', 'multiYear', 'ownData'],
  },
];

export interface GuideSection {
  title: string;
  body: string[];
  steps?: string[];
  tips?: string[];
  onAnnotate?: string;
}

export interface GuideScenario {
  title: string;
  goal: string;
  steps: string[];
  result: string;
}

export interface Guide {
  title: string;
  summary: string;
  sections: Record<string, GuideSection>;
  scenarios: Record<string, GuideScenario>;
}

export interface Figure {
  alt: string;
  caption: string;
  callouts: string[];
}

export const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export const toSearchText = (...parts: (string | string[] | undefined)[]) =>
  normalize(
    parts
      .flat()
      .filter((part) => part !== undefined)
      .join(' ')
      .replace(/\s+/g, ' ')
  );

const guideLanguage = (language: string | undefined) => (language?.startsWith('es') ? 'es' : 'en');

export const useGuideContent = () => {
  const { i18n } = useTranslation();
  const language = guideLanguage(i18n.resolvedLanguage);
  return useMemo(() => {
    const content = guideContent[language];
    return {
      guides: { campaign: content.campaign, imagery: content.imagery } as Record<GuideId, Guide>,
      figures: content.figures as Record<string, Figure>,
      figureSrc: (id: string) => `/help/${language}/${id}.webp`,
    };
  }, [language]);
};
