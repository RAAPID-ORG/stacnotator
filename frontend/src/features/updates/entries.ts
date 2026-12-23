import type { ParseKeys } from 'i18next';
import type updates from '~/shared/i18n/locales/en/updates.json';
import cropCalendarShot from './assets/timeline-crop-calendar.png';
import landCoverShot from './assets/timeline-land-cover.png';

export type UpdateKey = keyof (typeof updates)['entries'];
type TextKey = ParseKeys<'updates'>;

export interface UpdateEntry {
  /** Names the entry's title and body in the `updates` locale files. */
  key: UpdateKey;
  /** Release day, `YYYY-MM-DD`. Decides the order and what a returning user has not seen. */
  date: string;
  figures?: { image: string; title: TextKey; caption: TextKey }[];
  /** Smaller changes of the same release, listed below, each with where to find it. */
  also?: { text: TextKey; where: TextKey }[];
}

/**
 * What is announced under "What's new", newest first. Adding an entry here, its
 * texts under `entries.<key>` in both locale files and, where it helps,
 * screenshots in `assets/` is all a release note takes.
 */
export const UPDATES: UpdateEntry[] = [
  {
    key: 'timeSeriesLabels',
    date: '2026-12-22',
    figures: [
      {
        image: cropCalendarShot,
        title: 'entries.timeSeriesLabels.free.title',
        caption: 'entries.timeSeriesLabels.free.caption',
      },
      {
        image: landCoverShot,
        title: 'entries.timeSeriesLabels.fixed.title',
        caption: 'entries.timeSeriesLabels.fixed.caption',
      },
    ],
    also: [
      {
        text: 'entries.timeSeriesLabels.spacing.text',
        where: 'entries.timeSeriesLabels.spacing.where',
      },
      {
        text: 'entries.timeSeriesLabels.preload.text',
        where: 'entries.timeSeriesLabels.preload.where',
      },
      {
        text: 'entries.timeSeriesLabels.explore.text',
        where: 'entries.timeSeriesLabels.explore.where',
      },
      {
        text: 'entries.timeSeriesLabels.recent.text',
        where: 'entries.timeSeriesLabels.recent.where',
      },
    ],
  },
];
