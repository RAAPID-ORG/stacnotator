import { Fragment, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Skeleton, SkeletonRows } from '~/shared/ui/Skeleton';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { IconUpload } from '~/shared/ui/Icons';
import { Button } from '~/shared/ui/forms';
import { FadeIn } from '~/shared/ui/motion';
import { AnnotationsReview } from '../components/review/AnnotationsReview';
import { ImportFeaturesSection } from '../components/settings/ImportFeaturesSection';
import { useCampaignIdParam } from '~/shared/hooks/useCampaignIdParam';
import { useProjectIdParam } from '~/shared/hooks/useProjectIdParam';
import { useCampaignBreadcrumbs } from '~/app/useCampaignBreadcrumbs';
import { useCampaignSummary } from '../hooks/campaignQueries';

export const ReviewPage = () => {
  const { t } = useTranslation('campaigns');
  const campaignId = useCampaignIdParam();
  const routeProjectId = useProjectIdParam();

  const [showImport, setShowImport] = useState(false);
  const { campaign, loading } = useCampaignSummary(campaignId);

  // Campaign wins over the URL param, which only stands in until it loads and
  // can be wrong outright on a hand-edited /projects/<id>/campaigns/... URL.
  const projectId = campaign?.project_id ?? routeProjectId;
  const showAlert = useLayoutStore((state) => state.showAlert);

  useCampaignBreadcrumbs(projectId, campaignId, campaign?.name, t('reviewPage.breadcrumb'));

  if (!loading && !campaign) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-neutral-700">{t('notFound')}</p>
      </div>
    );
  }

  const isAdmin = campaign?.viewer_is_admin ?? false;

  return (
    <Fragment>
      {campaign ? (
        <AnnotationsReview
          campaign={campaign}
          campaignId={campaignId}
          headerActions={
            isAdmin ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowImport((v) => !v)}
                aria-expanded={showImport}
                leading={<IconUpload className="w-4 h-4" />}
              >
                {t('reviewPage.importAnnotations')}
              </Button>
            ) : undefined
          }
          subHeader={
            isAdmin && showImport ? (
              <div className="surface mb-6">
                <div className="surface-section">
                  <ImportFeaturesSection
                    campaignId={campaignId}
                    labels={campaign.settings.labels.filter((label) => !label.archived)}
                    onSuccess={(msg) => showAlert(msg, 'success')}
                    onError={(msg) => showAlert(msg, 'error')}
                  />
                </div>
              </div>
            ) : undefined
          }
        />
      ) : (
        <div className="flex-1 overflow-auto">
          <FadeIn className="page">
            <header className="page-header">
              <div>
                <Skeleton className="h-7 w-52" />
              </div>
            </header>
            <SkeletonRows count={8} />
          </FadeIn>
        </div>
      )}
    </Fragment>
  );
};
