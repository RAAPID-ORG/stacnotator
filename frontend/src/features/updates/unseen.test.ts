import { describe, expect, it } from 'vitest';
import type { UpdateEntry } from './entries';
import { latestDate, unseenUpdates } from './unseen';

const entry = (date: string) => ({ key: 'timeSeriesLabels', date }) as UpdateEntry;
const entries = [entry('2026-03-01'), entry('2026-06-01'), entry('2026-01-01')];

describe('unseenUpdates', () => {
  it('shows only the newest entry to a browser that never acknowledged one', () => {
    expect(unseenUpdates(entries, null).map((e) => e.date)).toEqual(['2026-06-01']);
  });

  it('shows what was released after the acknowledged entry, newest first', () => {
    expect(unseenUpdates(entries, '2026-01-01').map((e) => e.date)).toEqual([
      '2026-06-01',
      '2026-03-01',
    ]);
  });

  it('shows nothing once the newest entry is acknowledged', () => {
    expect(unseenUpdates(entries, latestDate(entries))).toEqual([]);
  });
});
