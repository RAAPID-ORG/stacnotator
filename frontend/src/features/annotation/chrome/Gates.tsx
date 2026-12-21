import { useTranslation } from 'react-i18next';
import type { CampaignOutFull } from '~/api/client';
import { Delayed } from '~/shared/ui/Delayed';
import { LoadingSpinner } from '~/shared/ui/LoadingSpinner';
import type { StartingLayout } from '../canvas/grid';
import { LayoutSketch } from './LayoutSketch';

const shell = 'flex flex-1 items-center justify-center px-6';
const heading = 'text-base font-semibold text-neutral-900';
const body = 'text-sm leading-relaxed text-neutral-500';

const button =
  'rounded bg-brand-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-brand-700';
const secondaryButton =
  'rounded border border-neutral-200 px-3 py-1.5 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-50';

/** Most opens finish before the spinner would be noticed, and flashing it reads
 *  as one more step: it shows only for a slow load. */
export function LoadingGate({ text }: { text?: string }) {
  const { t } = useTranslation('annotation');
  return (
    <div className="flex flex-1 items-center justify-center" data-testid="loading-gate">
      <Delayed delayMs={400}>
        <div className="motion-fade-in">
          <LoadingSpinner size="lg" text={text ?? t('gates.loading')} />
        </div>
      </Delayed>
    </div>
  );
}

export function NotFoundGate() {
  const { t } = useTranslation('annotation');
  return (
    <div className={shell} data-testid="not-found-gate">
      <div className="text-center">
        <h2 className={`${heading} mb-1`}>{t('gates.notFound.title')}</h2>
        <p className={body}>{t('gates.notFound.body')}</p>
      </div>
    </div>
  );
}

export interface RegisteringGateProps {
  campaign: CampaignOutFull | null;
  isCampaignAdmin: boolean;
  onBypass: () => void;
  onNavigateSettings?: () => void;
}

/** Imagery/embeddings still being ingested. Admins may enter anyway to author
 *  the campaign's views and layout - edit mode renders no window maps, so the
 *  missing tiles are harmless. */
export function RegisteringGate({
  campaign,
  isCampaignAdmin,
  onBypass,
  onNavigateSettings,
}: RegisteringGateProps) {
  const { t } = useTranslation('annotation');
  return (
    <div className={shell} data-testid="registering-gate">
      <div className="max-w-md space-y-4 text-center">
        <LoadingSpinner size="lg" />
        <h2 className={heading}>{t('gates.registering.title')}</h2>
        <p className={body}>
          {campaign?.registration_status === 'registering' && t('gates.registering.mosaics')}
          {campaign?.embedding_status === 'registering' && t('gates.registering.embeddings')}
          {t('gates.registering.autoOpen')}
        </p>
        <div className="flex items-center justify-center gap-2">
          {onNavigateSettings && (
            <button type="button" className={button} onClick={onNavigateSettings}>
              {t('gates.goToSettings')}
            </button>
          )}
          {isCampaignAdmin && (
            <button type="button" className={secondaryButton} onClick={onBypass}>
              {t('gates.registering.bypass')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface NoViewsGateProps {
  campaign: CampaignOutFull;
  isCampaignAdmin: boolean;
  onCreateFirstView: (layout: StartingLayout) => void;
  onNavigateSettings?: () => void;
}

/** A campaign without views has no annotation layout yet - annotators wait,
 *  admins pick how the workspace starts and then fine-tune it in edit mode. */
export function NoViewsGate({
  campaign,
  isCampaignAdmin,
  onCreateFirstView,
  onNavigateSettings,
}: NoViewsGateProps) {
  const { t } = useTranslation('annotation');
  const hasSources = campaign.imagery_sources.length > 0;

  if (!isCampaignAdmin) {
    return (
      <div className={shell} data-testid="no-views-gate">
        <div className="max-w-md space-y-4 text-center">
          <h2 className={heading}>{t('gates.noViews.waitTitle')}</h2>
          <p className={body}>{t('gates.noViews.waitBody')}</p>
        </div>
      </div>
    );
  }

  if (!hasSources) {
    return (
      <div className={shell} data-testid="no-views-gate">
        <div className="max-w-md space-y-4 text-center">
          <h2 className={heading}>{t('gates.noViews.title')}</h2>
          <p className={body}>{t('gates.noViews.noSources')}</p>
          {onNavigateSettings && (
            <button type="button" className={button} onClick={onNavigateSettings}>
              {t('gates.goToSettings')}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`${shell} overflow-y-auto py-8`} data-testid="no-views-gate">
      <div className="w-full max-w-3xl space-y-5">
        <div className="space-y-2 text-center">
          <h2 className={heading}>{t('gates.noViews.title')}</h2>
          <p className={body}>{t('gates.noViews.body')}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {STARTING_LAYOUTS.map((layout) => (
            <StartingLayoutCard
              key={layout}
              campaign={campaign}
              layout={layout}
              onChoose={() => onCreateFirstView(layout)}
            />
          ))}
        </div>
        <p className="text-center text-xs text-neutral-500">{t('gates.noViews.adjustLater')}</p>
      </div>
    </div>
  );
}

const STARTING_LAYOUTS: StartingLayout[] = ['single', 'windows'];

function StartingLayoutCard({
  campaign,
  layout,
  onChoose,
}: {
  campaign: CampaignOutFull;
  layout: StartingLayout;
  onChoose: () => void;
}) {
  const { t } = useTranslation('annotation');
  const copy = `gates.noViews.${layout}` as const;
  const pros = t(`${copy}.pros`, { returnObjects: true });
  const cons = t(`${copy}.cons`, { returnObjects: true });

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-4">
      <LayoutSketch campaign={campaign} layout={layout} />
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-neutral-900">{t(`${copy}.title`)}</h3>
        <p className="text-xs leading-relaxed text-neutral-500">{t(`${copy}.description`)}</p>
      </div>
      <PointList title={t('gates.noViews.prosTitle')} points={pros} />
      <PointList title={t('gates.noViews.consTitle')} points={cons} />
      <button
        type="button"
        className={`${button} mt-auto`}
        onClick={onChoose}
        data-testid={`create-first-view-${layout}`}
      >
        {t(`${copy}.choose`)}
      </button>
    </div>
  );
}

function PointList({ title, points }: { title: string; points: string[] }) {
  return (
    <div>
      <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">{title}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-neutral-700">
        {points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
    </div>
  );
}

export interface NoTasksGateProps {
  isCampaignAdmin: boolean;
  onNavigateTasks?: () => void;
  onSwitchToExplore: () => void;
}

export function NoTasksGate({
  isCampaignAdmin,
  onNavigateTasks,
  onSwitchToExplore,
}: NoTasksGateProps) {
  const { t } = useTranslation('annotation');
  return (
    <div className={shell} data-testid="no-tasks-gate">
      <div className="max-w-md px-4 text-center">
        <h2 className={`${heading} mb-1.5`}>{t('gates.noTasks.title')}</h2>
        <p className={`${body} mb-5`}>{t('gates.noTasks.body')}</p>
        <div className="flex items-center justify-center gap-2">
          {isCampaignAdmin && onNavigateTasks && (
            <button type="button" className={button} onClick={onNavigateTasks}>
              {t('gates.noTasks.setUp')}
            </button>
          )}
          <button type="button" className={secondaryButton} onClick={onSwitchToExplore}>
            {t('gates.noTasks.switchToExplore')}
          </button>
        </div>
        {!isCampaignAdmin && (
          <p className="mt-3 text-xs italic text-neutral-500">{t('gates.noTasks.askAdmin')}</p>
        )}
      </div>
    </div>
  );
}

export interface AllTasksDoneGateProps {
  onShowAllTasks: () => void;
  onReview: () => void;
  /** The task set the filter is scoped to, when it is scoped to one. */
  scopeName?: string;
}

export function AllTasksDoneGate({ onShowAllTasks, onReview, scopeName }: AllTasksDoneGateProps) {
  const { t } = useTranslation('annotation');
  return (
    <div className={shell} data-testid="all-tasks-done-gate">
      <div className="max-w-md px-4 text-center">
        <h2 className={`${heading} mb-1.5`}>{t('gates.allDone.title')}</h2>
        <p className={`${body} mb-4`}>
          {scopeName ? t('gates.allDone.scoped', { name: scopeName }) : t('gates.allDone.body')}
        </p>
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            className={button}
            onClick={onReview}
            data-testid="review-done-tasks"
          >
            {t('gates.allDone.review')}
          </button>
          <button
            type="button"
            className={secondaryButton}
            onClick={onShowAllTasks}
            data-testid="show-all-tasks"
          >
            {t('gates.allDone.viewAll')}
          </button>
        </div>
      </div>
    </div>
  );
}
