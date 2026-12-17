import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Skeleton, SkeletonRows } from '~/shared/ui/Skeleton';
import { type AnnotationListItemOut, type CampaignSummaryOut } from '~/api/client';
import {
  batchDeleteAnnotationsMutation,
  getAnnotationFacetsQueryKey,
  listAnnotationsForCampaignQueryKey,
} from '~/api/queries';
import { useAnnotationFacets, useAnnotationsPage } from '../../hooks/campaignQueries';
import { campaignPath } from '~/app/routes';
import { useAccountStore } from '~/shared/stores/account.store';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { capitalizeFirst } from '~/shared/utils/utility';
import { answeredFields } from '~/shared/utils/formValues';
import { FormAnswers } from './FormAnswers';
import { ClassDistributionMap } from './ClassDistributionMap';
import { ExportMenu } from './ExportMenu';
import { Button } from '~/shared/ui/forms';
import { ConfirmDialog } from '~/shared/ui/ConfirmDialog';
import { AnnotationFilters } from './AnnotationFilters';
import {
  annotationFilterQuery,
  annotationFiltersToParams,
  NO_ANNOTATION_FILTERS,
  type AnnotationFilterState,
} from './annotationFilterState';
import { IconChevronDown, IconChevronRight, IconFlag } from '~/shared/ui/Icons';
import { Tooltip } from '~/shared/ui/Tooltip';
import { type UserInfo } from './types';
import { FadeIn } from '~/shared/ui/motion';
import { listRowCls, tableHeadRowCls } from '~/shared/ui/listRow';
import type { ReactNode } from 'react';

// Matches the server's own cap on a page; large enough that most campaigns are one or
// two pages, small enough that a page renders instantly.
const PAGE_SIZE = 50;

// Every column of the table plus the disclosure toggle, so the answers span it.
const ANSWER_ROW_COLSPAN = 11;

interface AnnotationsReviewProps {
  campaign: CampaignSummaryOut;
  campaignId: number;
  // Extra action rendered first in the header row (e.g. the import toggle).
  headerActions?: ReactNode;
  // Rendered directly below the header (e.g. the expanded import section).
  subHeader?: ReactNode;
}

export const AnnotationsReview = ({
  campaign,
  campaignId,
  headerActions,
  subHeader,
}: AnnotationsReviewProps) => {
  const { t } = useTranslation(['review', 'common']);
  const navigate = useNavigate();
  const annotatePath = campaignPath(campaign.project_id, campaignId, 'annotate');
  const currentUser = useAccountStore((state) => state.account);
  const showAlert = useLayoutStore((state) => state.showAlert);

  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);

  const [filters, setFilters] = useState<AnnotationFilterState>(NO_ANNOTATION_FILTERS);
  const [searchQuery, setSearchQuery] = useState('');
  // What actually goes to the server. Typing re-queries on every keystroke otherwise,
  // and each answer rewrites the table under the reader's cursor.
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [selectedAnnotationIds, setSelectedAnnotationIds] = useState(new Map<number, string>());
  // Answers are long enough to swamp the table, so one row opens at a time.
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const formFields = campaign.settings.form_fields;
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Narrowing a filter can leave the reader on an offset past the end of its own
  // results, so any change to what is being asked for returns them to the first page.
  const query = useMemo(
    () => ({
      ...annotationFilterQuery(filters),
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    }),
    [filters, debouncedSearch]
  );

  useEffect(() => {
    setOffset((current) => (current === 0 ? current : 0));
  }, [campaignId, query]);

  const facets = useAnnotationFacets(campaignId);
  const { items, total, loading, refreshing } = useAnnotationsPage(campaignId, {
    limit: PAGE_SIZE,
    offset,
    ...query,
  });

  const uniqueUsers = useMemo(
    (): UserInfo[] =>
      (facets?.annotators ?? []).map((a) => ({
        id: a.user_id,
        email: a.email ?? null,
        displayName: a.display_name ?? null,
      })),
    [facets]
  );

  const labels = campaign.settings.labels;

  const stats = {
    total: facets?.total ?? 0,
    withConfidence: facets?.with_confidence ?? 0,
  };

  const isCampaignAdmin = campaign.viewer_is_admin ?? false;

  // Mirror backend rule (annotation/service.py:delete_annotations_bulk):
  // public campaigns require ownership unless admin; private campaigns let any
  // member with access delete anything.
  const canDeleteAnnotation = (ann: AnnotationListItemOut): boolean => {
    if (!campaign.is_public) return true;
    return isCampaignAdmin || ann.created_by_user_id === currentUser?.id;
  };

  // Selection is scoped to the page on screen. Select-all across a filter that can
  // match 100k rows is not something the reader can meaningfully review before
  // confirming a delete, so it deliberately does not exist.
  const deletablePageIds = useMemo(
    () => items.filter(canDeleteAnnotation).map((a) => a.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, isCampaignAdmin, currentUser?.id, campaign.is_public]
  );

  // Drop selections that are no longer on screen after a filter, sort or page change.
  useEffect(() => {
    setSelectedAnnotationIds((prev) => {
      const visible = new Set(items.map((a) => a.id));
      let changed = false;
      const next = new Map<number, string>();
      prev.forEach((revision, id) => {
        if (visible.has(id)) next.set(id, revision);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [items]);

  const toggleAnnotationSelected = ({ id, updated_at }: AnnotationListItemOut) => {
    setSelectedAnnotationIds((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, updated_at);
      return next;
    });
  };

  const allDeletableSelected =
    deletablePageIds.length > 0 && deletablePageIds.every((id) => selectedAnnotationIds.has(id));

  const toggleSelectAllDeletable = () => {
    setSelectedAnnotationIds((prev) => {
      if (allDeletableSelected) {
        const next = new Map(prev);
        deletablePageIds.forEach((id) => next.delete(id));
        return next;
      }
      const next = new Map(prev);
      for (const item of items) {
        if (canDeleteAnnotation(item) && !next.has(item.id)) next.set(item.id, item.updated_at);
      }
      return next;
    });
  };

  // Deleting changes both the page and the campaign-wide counts, so both are
  // invalidated rather than patched by hand: the server decides what is left.
  const batchDelete = useMutation({
    ...batchDeleteAnnotationsMutation(),
    meta: { errorMessage: t('annotations.deleteFailed') },
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: listAnnotationsForCampaignQueryKey({ path: { campaign_id: campaignId } }),
        }),
        queryClient.invalidateQueries({
          queryKey: getAnnotationFacetsQueryKey({ path: { campaign_id: campaignId } }),
        }),
      ]);
      setSelectedAnnotationIds(new Map());
      setConfirmBatchDelete(false);
      showAlert(t('annotations.deleted', { count: result.deleted_count }), 'success');
    },
  });

  const handleBatchDelete = () => {
    if (selectedAnnotationIds.size === 0) return;
    batchDelete.mutate({
      path: { campaign_id: campaignId },
      body: {
        annotation_ids: Array.from(selectedAnnotationIds.keys()),
        expected_updated_at: Object.fromEntries(selectedAnnotationIds),
      },
    });
  };

  // Explore opens with the table's filters, so its annotation stepper walks the same
  // list. The row's position only holds without a search, which Explore does not carry.
  const exploreUrl = (open?: { lat: number; lon: number; id?: number; position?: number }) => {
    const params = new URLSearchParams({ mode: 'explore' });
    if (open) {
      params.set('lat', String(open.lat));
      params.set('lon', String(open.lon));
      if (open.id !== undefined) params.set('annotation', String(open.id));
      if (open.position !== undefined && !debouncedSearch)
        params.set('position', String(open.position));
    }
    annotationFiltersToParams(filters, params);
    return `${annotatePath}?${params}`;
  };

  // Open the annotator where the annotation came from: task-bound ones jump
  // to their task in Tasks mode, standalone ones open Explore centred on the
  // annotation. Without an explicit mode the annotator would seed from
  // campaign.mode and open the first task regardless of origin.
  const handleNavigateToAnnotation = (ann: AnnotationListItemOut, position: number) => {
    if (ann.task_id != null) {
      navigate(`${annotatePath}?task=${ann.task_id}&review=true`);
      return;
    }
    // The centroid comes from the database now; the row never carries a geometry.
    navigate(
      ann.centroid_lat != null && ann.centroid_lon != null
        ? exploreUrl({ lat: ann.centroid_lat, lon: ann.centroid_lon, id: ann.id, position })
        : exploreUrl()
    );
  };

  const getUserDisplayName = (ann: AnnotationListItemOut): string => {
    if (currentUser && ann.created_by_user_id === currentUser.id)
      return currentUser.display_name || currentUser.email || t('youName');
    return (
      ann.created_by_user_display_name ||
      ann.created_by_user_email ||
      ann.created_by_user_id.substring(0, 8)
    );
  };

  const getLabelName = (labelId: number | null): string => {
    if (labelId === null) return t('noLabel');
    const label = labels.find((l) => l.id === labelId);
    return label?.name || t('labelFallback', { id: labelId });
  };

  return (
    <div className="flex-1 overflow-auto">
      <FadeIn className="page">
        <header className="page-header">
          <div>
            <h1 className="page-title">
              {t('pageTitle', { name: capitalizeFirst(campaign.name) })}
            </h1>
            {loading ? (
              <Skeleton className="h-4 w-56 mt-2" />
            ) : (
              <p className="page-subtitle">{t('annotations.subtitle', { count: stats.total })}</p>
            )}
          </div>
          <div className="flex items-center gap-3">
            <ExportMenu
              campaignId={campaignId}
              campaignName={campaign.name}
              disabled={stats.total === 0}
              showMergeToggle={false}
            />
            <Button onClick={() => navigate(annotatePath)}>{t('startAnnotating')}</Button>
          </div>
        </header>

        {subHeader}

        {/* Map */}
        {stats.total > 0 && (
          <div className="surface mb-6">
            <div className="px-5 py-4 border-b border-neutral-100">
              <h2 className="section-heading">
                {t('annotations.locations')}{' '}
                <span className="text-neutral-400 font-normal">({stats.total})</span>
              </h2>
            </div>
            <div className="p-4">
              <ClassDistributionMap
                campaignId={campaignId}
                labelCounts={facets?.labels ?? []}
                labels={labels}
                bbox={{
                  west: campaign.settings.bbox_west,
                  south: campaign.settings.bbox_south,
                  east: campaign.settings.bbox_east,
                  north: campaign.settings.bbox_north,
                }}
                onOpenInExplore={([lon, lat]) => navigate(exploreUrl({ lat, lon }))}
              />
            </div>
          </div>
        )}

        {/* Filters */}
        <div className="surface surface-unclipped mb-6">
          <div className="px-5 py-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="section-heading mb-0">{t('filtersAndSearch')}</h3>
              {headerActions}
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <AnnotationFilters
                value={filters}
                onChange={setFilters}
                labels={labels}
                users={uniqueUsers}
                currentUserId={currentUser?.id}
              />

              {/* Search */}
              <div className="flex items-center gap-2 ml-auto">
                <input
                  type="text"
                  placeholder={t('annotations.searchPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-brand-600 w-64"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="text-neutral-500 hover:text-neutral-700"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M6 18L18 6M6 6l12 12"
                      />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            <div className="pt-3 border-t border-neutral-100 text-xs text-neutral-500">
              {loading ? (
                <Skeleton className="h-3.5 w-44" />
              ) : (
                t('annotations.showingRange', {
                  from: items.length === 0 ? 0 : offset + 1,
                  to: offset + items.length,
                  total,
                })
              )}
            </div>
          </div>
        </div>

        {/* Annotations Table */}
        {loading ? (
          <SkeletonRows count={8} />
        ) : items.length === 0 ? (
          <div className="text-center py-12 bg-white border border-neutral-200 rounded-xl shadow-sm">
            <svg
              className="w-12 h-12 text-neutral-400 mx-auto mb-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
              />
            </svg>
            <p className="text-neutral-700 mb-2">
              {stats.total === 0 ? t('annotations.emptyTitle') : t('annotations.noMatchesTitle')}
            </p>
            <p className="text-neutral-500 text-sm">
              {stats.total === 0 ? t('annotations.emptyHint') : t('noMatches')}
            </p>
          </div>
        ) : (
          // Dimmed rather than replaced while the next page loads: the rows keep their
          // height, so nothing under the reader's cursor moves.
          <div
            aria-busy={refreshing}
            className={`overflow-x-auto border border-neutral-200 rounded-xl shadow-sm bg-white transition-opacity duration-150 ${
              refreshing ? 'opacity-60' : 'opacity-100'
            }`}
          >
            {/* Batch actions toolbar - shown only when there are selectable rows */}
            {deletablePageIds.length > 0 && (
              <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-neutral-200 bg-neutral-50">
                <span className="text-xs text-neutral-600">
                  {selectedAnnotationIds.size > 0
                    ? t('selectedCount', { count: selectedAnnotationIds.size })
                    : t('annotations.selectToDelete', { count: deletablePageIds.length })}
                </span>
                <Button
                  variant="danger"
                  onClick={() => setConfirmBatchDelete(true)}
                  disabled={selectedAnnotationIds.size === 0 || batchDelete.isPending}
                >
                  {batchDelete.isPending ? t('deleting') : t('deleteSelected')}
                </Button>
              </div>
            )}
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className={tableHeadRowCls}>
                  <th className="px-3 py-3 text-left">
                    <input
                      type="checkbox"
                      aria-label={t('annotations.selectAll')}
                      checked={allDeletableSelected}
                      onChange={toggleSelectAllDeletable}
                      disabled={deletablePageIds.length === 0}
                      className="w-4 h-4 rounded border-neutral-300 text-brand-700 focus:ring-brand-600 cursor-pointer disabled:cursor-not-allowed"
                    />
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.id')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.label')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.annotator')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.confidence')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.coordinates')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.created')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.comment')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.flag')}
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-neutral-600 uppercase tracking-wider">
                    {t('annotations.columns.actions')}
                  </th>
                  {formFields.length > 0 && <th className="w-10 px-2 py-3" />}
                </tr>
              </thead>
              <tbody>
                {items.map((ann, index) => {
                  const centroid =
                    ann.centroid_lat != null && ann.centroid_lon != null
                      ? { lat: ann.centroid_lat, lon: ann.centroid_lon }
                      : null;
                  const isMine = ann.created_by_user_id === currentUser?.id;
                  const createdAt = new Date(ann.created_at);
                  const canDelete = canDeleteAnnotation(ann);
                  const isSelected = selectedAnnotationIds.has(ann.id);

                  const answers = answeredFields(formFields, ann.form_values);
                  const expanded = expandedId === ann.id;

                  return (
                    <Fragment key={ann.id}>
                      <tr
                        className={listRowCls(index, {
                          tinted: isMine,
                        })}
                      >
                        <td className="px-3 py-3">
                          <input
                            type="checkbox"
                            aria-label={t('annotations.selectOne', { id: ann.id })}
                            checked={isSelected}
                            onChange={() => toggleAnnotationSelected(ann)}
                            disabled={!canDelete}
                            title={!canDelete ? t('annotations.onlyOwn') : undefined}
                            className="w-4 h-4 rounded border-neutral-300 text-brand-700 focus:ring-brand-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                          />
                        </td>
                        <td className="px-4 py-3 text-neutral-900 font-medium font-mono text-xs">
                          {ann.id}
                        </td>
                        <td className="px-4 py-3">
                          <span className="inline-block px-2 py-1 rounded text-xs font-medium bg-neutral-100 text-neutral-700">
                            {getLabelName(ann.label_id)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-neutral-700 text-sm">
                          {isMine && (
                            <span className="text-brand-600 font-medium">{t('you')} </span>
                          )}
                          {getUserDisplayName(ann)}
                        </td>
                        <td className="px-4 py-3">
                          {ann.confidence != null ? (
                            <span className="font-bold text-neutral-900">{ann.confidence}/5</span>
                          ) : (
                            <span className="text-neutral-400">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-neutral-900 text-xs font-mono">
                          {centroid
                            ? `${centroid.lat.toFixed(5)}, ${centroid.lon.toFixed(5)}`
                            : '-'}
                        </td>
                        <td className="px-4 py-3 text-neutral-600 text-xs">
                          {createdAt.toLocaleDateString()}{' '}
                          {createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="px-4 py-3">
                          {ann.comment?.trim() ? (
                            <Tooltip text={ann.comment}>
                              <svg
                                className="w-4 h-4 text-neutral-500"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
                                />
                              </svg>
                            </Tooltip>
                          ) : (
                            <span className="text-neutral-400">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {ann.flagged_for_review ? (
                            ann.flag_comment?.trim() ? (
                              <Tooltip text={ann.flag_comment} variant="danger">
                                <span className="inline-flex items-center text-rose-600">
                                  <IconFlag className="w-4 h-4" />
                                </span>
                              </Tooltip>
                            ) : (
                              <span
                                className="inline-flex items-center text-rose-600"
                                title={t('flaggedForReview')}
                              >
                                <IconFlag className="w-4 h-4" />
                              </span>
                            )
                          ) : (
                            <span className="text-neutral-400">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => handleNavigateToAnnotation(ann, offset + index)}
                            className="text-brand-700 hover:text-brand-900 text-sm font-medium transition-colors"
                          >
                            {t('view')}
                          </button>
                        </td>
                        {formFields.length > 0 && (
                          <td className="px-2 py-3">
                            <button
                              type="button"
                              onClick={() => setExpandedId(expanded ? null : ann.id)}
                              aria-expanded={expanded}
                              disabled={answers.length === 0}
                              title={
                                answers.length === 0
                                  ? t('answers.none')
                                  : expanded
                                    ? t('answers.hide')
                                    : t('answers.showCount', { count: answers.length })
                              }
                              aria-label={
                                expanded
                                  ? t('answers.hideForAnnotation', { id: ann.id })
                                  : t('answers.showForAnnotation', { id: ann.id })
                              }
                              data-testid={`toggle-answers-${ann.id}`}
                              className="grid h-6 w-6 place-items-center rounded text-neutral-400 transition-colors hover:bg-neutral-200/60 hover:text-neutral-700 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
                            >
                              {expanded ? (
                                <IconChevronDown className="h-4 w-4" />
                              ) : (
                                <IconChevronRight className="h-4 w-4" />
                              )}
                            </button>
                          </td>
                        )}
                      </tr>
                      {expanded && (
                        <tr className="border-b border-neutral-100 bg-neutral-50/60">
                          <td colSpan={ANSWER_ROW_COLSPAN} className="px-4 py-3">
                            <FormAnswers fields={formFields} values={ann.form_values} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pager */}
        {total > PAGE_SIZE && (
          <div className="mt-4 flex items-center justify-between gap-4">
            <Button
              variant="secondary"
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
              disabled={offset === 0 || refreshing}
            >
              {t('previous')}
            </Button>
            <span className="text-sm text-neutral-600">
              <Trans
                t={t}
                i18nKey="annotations.pageOf"
                values={{
                  page: Math.floor(offset / PAGE_SIZE) + 1,
                  pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
                }}
                components={{ strong: <strong className="text-neutral-900" /> }}
              />
            </span>
            <Button
              variant="secondary"
              onClick={() => setOffset((o) => o + PAGE_SIZE)}
              disabled={offset + PAGE_SIZE >= total || refreshing}
            >
              {t('common:actions.next')}
            </Button>
          </div>
        )}

        {/* Footer */}
        {items.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-6 text-sm text-neutral-600">
            <span>
              {t('annotations.footerShowing')}{' '}
              <strong className="text-neutral-900">
                {offset + 1}&ndash;{offset + items.length}
              </strong>
            </span>
            <span>
              {t('annotations.footerMatching')}{' '}
              <strong className="text-neutral-900">{total}</strong>
            </span>
            {stats.withConfidence > 0 && (
              <span>
                {t('annotations.footerWithConfidence')}{' '}
                <strong className="text-neutral-900">{stats.withConfidence}</strong>
              </span>
            )}
          </div>
        )}
      </FadeIn>

      <ConfirmDialog
        isOpen={confirmBatchDelete}
        title={t('annotations.confirmDeleteTitle')}
        description={t('annotations.confirmDeleteDescription', {
          count: selectedAnnotationIds.size,
        })}
        confirmText={t('common:actions.delete')}
        cancelText={t('common:actions.cancel')}
        isDangerous
        isLoading={batchDelete.isPending}
        onConfirm={handleBatchDelete}
        onCancel={() => setConfirmBatchDelete(false)}
      />
    </div>
  );
};
