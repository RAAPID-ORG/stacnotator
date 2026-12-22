import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { campaignPath } from '~/app/routes';
import { useAccountStore } from '~/shared/stores/account.store';
import { useRecentCampaigns } from '~/shared/stores/recentCampaigns.store';
import { capitalizeFirst } from '~/shared/utils/utility';

export const RecentCampaigns = () => {
  const { t } = useTranslation();
  const accountId = useAccountStore((s) => s.account?.id);
  const recent = useRecentCampaigns((s) => (accountId ? s.byAccount[accountId] : undefined));
  if (!recent?.length) return null;

  return (
    <section className="mb-12" data-testid="recent-campaigns">
      <h2 className="text-[11px] font-medium text-neutral-500 uppercase tracking-wider mb-3">
        {t('home.recentCampaigns')}
      </h2>
      <ul className="grid gap-3 sm:grid-cols-3">
        {recent.map((campaign) => (
          <li key={campaign.id} className="min-w-0">
            <Link
              to={campaignPath(campaign.projectId, campaign.id)}
              className="surface block px-4 py-3 transition-colors hover:border-neutral-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600/30"
            >
              <span
                className="block truncate text-sm font-medium text-neutral-900"
                title={campaign.name}
              >
                {capitalizeFirst(campaign.name)}
              </span>
              <span
                className="mt-0.5 block truncate text-xs text-neutral-500"
                title={campaign.projectName}
              >
                {capitalizeFirst(campaign.projectName)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
};
