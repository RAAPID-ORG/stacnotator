import type { AnnouncementOut } from '~/api/client';

export type AnnouncementStatus = 'live' | 'scheduled' | 'ended';

export const announcementStatus = (
  announcement: Pick<AnnouncementOut, 'starts_at' | 'ends_at'>,
  now: Date
): AnnouncementStatus => {
  if (announcement.ends_at && new Date(announcement.ends_at) <= now) return 'ended';
  if (announcement.starts_at && new Date(announcement.starts_at) > now) return 'scheduled';
  return 'live';
};

const pad = (n: number) => String(n).padStart(2, '0');

/** An API timestamp as the value a `datetime-local` input shows, in the viewer's zone. */
export const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const fromLocalInput = (value: string) => (value ? new Date(value).toISOString() : null);
