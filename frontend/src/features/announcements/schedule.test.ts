import { describe, expect, it } from 'vitest';
import { announcementStatus, fromLocalInput, toLocalInput } from './schedule';

const now = new Date('2026-06-15T12:00:00Z');

describe('announcementStatus', () => {
  it.each([
    [null, null, 'live'],
    ['2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z', 'live'],
    ['2026-06-20T00:00:00Z', null, 'scheduled'],
    [null, '2026-06-10T00:00:00Z', 'ended'],
  ])('starts %s, ends %s: %s', (starts_at, ends_at, expected) => {
    expect(announcementStatus({ starts_at, ends_at }, now)).toBe(expected);
  });
});

describe('datetime-local conversion', () => {
  it('round-trips a timestamp to the minute', () => {
    expect(fromLocalInput(toLocalInput('2026-06-15T12:34:00.000Z'))).toBe(
      '2026-06-15T12:34:00.000Z'
    );
  });

  it('treats an empty field as no bound', () => {
    expect(toLocalInput(null)).toBe('');
    expect(fromLocalInput('')).toBeNull();
  });
});
