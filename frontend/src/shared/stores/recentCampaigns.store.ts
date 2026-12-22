import { create } from 'zustand';
import { persist } from 'zustand/middleware';

const MAX_RECENT = 3;

export interface RecentCampaign {
  id: number;
  name: string;
  projectId: number;
  projectName: string;
}

interface RecentCampaignsState {
  /** Last opened first, by account id: a shared browser must not show one
   *  person's campaigns to the next. */
  byAccount: Record<string, RecentCampaign[]>;
  remember: (accountId: string, campaign: RecentCampaign) => void;
  /** Drop deleted campaigns, for every account of this browser. */
  forget: (gone: (campaign: RecentCampaign) => boolean) => void;
}

export const useRecentCampaigns = create<RecentCampaignsState>()(
  persist(
    (set) => ({
      byAccount: {},
      remember: (accountId, campaign) =>
        set(({ byAccount }) => {
          const others = (byAccount[accountId] ?? []).filter((c) => c.id !== campaign.id);
          return {
            byAccount: { ...byAccount, [accountId]: [campaign, ...others].slice(0, MAX_RECENT) },
          };
        }),
      forget: (gone) =>
        set(({ byAccount }) => ({
          byAccount: Object.fromEntries(
            Object.entries(byAccount).map(([id, list]) => [id, list.filter((c) => !gone(c))])
          ),
        })),
    }),
    { name: 'recent-campaigns' }
  )
);
