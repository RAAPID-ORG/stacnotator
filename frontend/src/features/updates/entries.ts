import type updates from '~/shared/i18n/locales/en/updates.json';
import announcementsShot from './assets/announcements.png';

export type UpdateKey = keyof (typeof updates)['entries'];

export interface UpdateEntry {
  /** Names the entry's title and body in the `updates` locale files. */
  key: UpdateKey;
  /** Release day, `YYYY-MM-DD`. Decides the order and what a returning user has not seen. */
  date: string;
  image?: string;
}

/**
 * What is announced under "What's new", newest first. Adding an entry here, its
 * texts under `entries.<key>` in both locale files and, where it helps, a
 * screenshot in `assets/` is all a release note takes.
 */
export const UPDATES: UpdateEntry[] = [
  { key: 'whatsNew', date: '2026-12-21', image: announcementsShot },
];
