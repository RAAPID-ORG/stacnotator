import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { listLiveAnnouncementsOptions } from '~/api/queries';
import { IconButton } from '~/shared/ui/forms';
import { IconClose, IconInfo, IconWarning } from '~/shared/ui/Icons';
import { useDismissedAnnouncements } from './dismissed.store';

const REFRESH_MS = 5 * 60_000;

const LEVEL_CLASSES = {
  info: 'border-brand-200 bg-brand-50 text-brand-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
} as const;

/** What platform admins are telling everyone right now, until each reader closes it. */
export const AnnouncementBanner = () => {
  const { t } = useTranslation();
  const dismissed = useDismissedAnnouncements((s) => s.ids);
  const dismiss = useDismissedAnnouncements((s) => s.dismiss);

  // No error UI: a banner that cannot be read is a banner that is not there,
  // and nobody's work depends on it.
  const { data } = useQuery({
    ...listLiveAnnouncementsOptions(),
    refetchInterval: REFRESH_MS,
    meta: { errorMessage: t('announcements.loadFailed'), showUser: false },
  });

  const visible = (Array.isArray(data) ? data : []).filter((a) => !dismissed.includes(a.id));
  if (visible.length === 0) return null;

  return (
    <div role="status" className="shrink-0">
      {visible.map((announcement) => (
        <div
          key={announcement.id}
          data-announcement={announcement.id}
          data-level={announcement.level}
          className={`flex items-start gap-2.5 border-b px-4 py-2 text-[13px] leading-snug ${LEVEL_CLASSES[announcement.level]}`}
        >
          <span className="mt-0.5 shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5">
            {announcement.level === 'warning' ? <IconWarning /> : <IconInfo />}
          </span>
          <p className="min-w-0 flex-1 whitespace-pre-line break-words">{announcement.message}</p>
          <IconButton
            aria-label={t('announcements.dismiss')}
            title={t('announcements.dismiss')}
            onClick={() => dismiss(announcement.id)}
            className="mt-0.5 shrink-0 !text-current opacity-60 hover:opacity-100"
          >
            <IconClose className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      ))}
    </div>
  );
};
