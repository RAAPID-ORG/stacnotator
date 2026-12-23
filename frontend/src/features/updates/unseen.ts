import type { UpdateEntry } from './entries';

/** How many entries the startup dialog shows; the page lists the rest. */
export const DIALOG_LIMIT = 3;

const newestFirst = (entries: UpdateEntry[]) =>
  [...entries].sort((a, b) => b.date.localeCompare(a.date));

/**
 * The entries released after the last one the user acknowledged. A browser that
 * never acknowledged any gets the newest only: years of release notes are not
 * news to someone opening the platform for the first time.
 */
export const unseenUpdates = (entries: UpdateEntry[], seenThrough: string | null) => {
  const ordered = newestFirst(entries);
  if (seenThrough === null) return ordered.slice(0, 1);
  return ordered.filter((entry) => entry.date > seenThrough);
};

export const latestDate = (entries: UpdateEntry[]) => newestFirst(entries)[0]?.date ?? null;
