import { getCampaignWithImageryWindows, getTaskSummary } from '~/api/client';
import i18n from '~/shared/i18n';
import { hasDuplicateLabelIds } from '~/shared/utils/labelIds';
import { decodeTaskSummary } from '~/shared/utils/taskSummary';
import { restoreSnapshot } from './campaign/imageryNav';
import { layoutForView } from './canvas/grid';
import { openingWorkMode, seedFilter } from './campaign/tasks';
import {
  catalogFor,
  startCollectionFor,
  toPolicyContext,
  useCampaignStore,
  type WorkMode,
} from './stores/campaign';
import { useImageryStore } from './stores/imagery';
import { useLayoutStore } from './stores/layout';
import { resetScenes } from './stores/scenes';
import { useTasksStore } from './stores/tasks';
import { useWorkStore } from './stores/work';

export interface LoadOptions {
  now: number;
  currentUserId: string | null;
  isReviewMode?: boolean;
  workMode?: WorkMode;
  taskSetId?: number;
  preferTaskId?: number;
  /** Deep-linked annotation, meaningful only in Explore. Returned rather than
   *  opened here: opening it belongs to the map's edit tool. */
  annotationId?: number;
}

/**
 * Load a campaign and re-seed every store from it. This is the one seam that
 * guarantees nothing survives a change of campaign, so each store is written
 * here rather than left to whichever caller remembers.
 *
 * Returns the deep-linked annotation to open, if any.
 */
export async function loadCampaign(
  campaignId: number,
  options: LoadOptions
): Promise<{ annotationId: number | null }> {
  const [campaignRes, summaryRes] = await Promise.all([
    getCampaignWithImageryWindows({ path: { campaign_id: campaignId } }),
    getTaskSummary({ path: { campaign_id: campaignId } }),
  ]);

  const campaign = campaignRes.data;
  if (!campaign) throw new Error(`loadCampaign: no data for ${campaignId}`);
  if (hasDuplicateLabelIds(campaign.settings.labels)) {
    throw new Error(i18n.t('campaigns:validation.duplicateLabelIds'));
  }
  const summary = summaryRes.data;
  if (!summary?.task_sets) throw new Error(`loadCampaign: missing task sets for ${campaignId}`);
  const tasks = decodeTaskSummary(summary);
  const taskSets = summary.task_sets;
  const catalog = catalogFor(campaign);
  const view = campaign.imagery_views[0] ?? null;

  const filter = seedFilter(tasks, taskSets, options.currentUserId, options.now, {
    taskSetId: options.taskSetId,
    isPublic: campaign.is_public,
  });

  // A link to a task opens that task, even one with no work left for the
  // viewer: the review pages link done tasks too.
  const workMode: WorkMode =
    options.workMode ??
    (options.preferTaskId != null
      ? 'tasks'
      : openingWorkMode(
          tasks,
          campaign.settings.labelling_policy,
          toPolicyContext(campaign, options.currentUserId)
        ));

  const layout = layoutForView(campaign, view);
  const startCollectionId = startCollectionFor(catalog, view, layout.hidden);

  useWorkStore.getState().resetAll();
  resetScenes();
  useCampaignStore.setState({
    campaign,
    catalog,
    view,
    workMode,
    // Mirrors setWorkMode's rule: Explore never carries a review flag.
    isReviewMode: workMode === 'explore' ? false : (options.isReviewMode ?? false),
    currentUserId: options.currentUserId,
    taskStartCollectionId: startCollectionId,
    originTask: null,
  });
  useLayoutStore.getState().seedLayout(layout, view?.id ?? null);
  useImageryStore.getState().reset({
    address:
      startCollectionId != null
        ? restoreSnapshot(catalog, undefined, startCollectionId).address
        : null,
    crosshair: workMode === 'tasks',
  });
  useTasksStore.getState().initialize({
    tasks,
    taskSets,
    syncCursor: summary.server_time,
    filter,
    catalog,
    now: options.now,
    preferTaskId: options.preferTaskId,
  });

  return {
    annotationId: workMode === 'explore' ? (options.annotationId ?? null) : null,
  };
}
