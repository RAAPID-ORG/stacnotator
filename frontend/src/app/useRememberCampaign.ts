import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { PROJECT_ROUTE, useProject } from '~/app/projectRoute';
import { useCampaignSummary } from '~/features/campaigns/hooks/campaignQueries';
import { useAccountStore } from '~/shared/stores/account.store';
import { useRecentCampaigns } from '~/shared/stores/recentCampaigns.store';

/** Notes each campaign that opens, on any of its pages, for the home page's
 *  list. Mounted once by the app shell; the sidebar reads the same two queries. */
export function useRememberCampaign(): void {
  const { pathname } = useLocation();
  const match = PROJECT_ROUTE.exec(pathname);
  const accountId = useAccountStore((s) => s.account?.id);
  const { project } = useProject(match ? Number(match[1]) : null);
  const { campaign } = useCampaignSummary(match?.[2] ? Number(match[2]) : null);
  const remember = useRecentCampaigns((s) => s.remember);

  const [id, name] = [campaign?.id, campaign?.name];
  const [projectId, projectName] = [project?.id, project?.name];
  useEffect(() => {
    if (!accountId || !id || !name || !projectId || !projectName) return;
    remember(accountId, { id, name, projectId, projectName });
  }, [accountId, id, name, projectId, projectName, remember]);
}
