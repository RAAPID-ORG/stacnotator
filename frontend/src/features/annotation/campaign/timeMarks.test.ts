import { describe, expect, it } from 'vitest';
import type { FormField } from './annotation';
import {
  addMark,
  answerPeriod,
  changeMark,
  kindsFor,
  laneMarks,
  markRows,
  markLanes,
  periodLabel,
  removeMark,
  stepLane,
} from './timeMarks';

const Y2020 = { start: '2020-01-01', end: '2020-12-31' };
const Y2021 = { start: '2021-01-01', end: '2021-12-31' };
const FIELDS: FormField[] = [
  { id: 1, title: 'Harvest', type: 'date' },
  { id: 2, title: 'Season', type: 'daterange' },
  { id: 3, title: 'Label', type: 'text' },
  {
    id: 4,
    title: 'Phenology',
    type: 'timeline',
    options: [
      { id: 1, name: 'Green-up' },
      { id: 2, name: 'Peak', single_date: true },
    ],
  },
  {
    id: 5,
    title: 'Land cover',
    type: 'timeline',
    options: [
      { id: 1, name: 'Forest' },
      { id: 2, name: 'Cropland' },
    ],
    periods: [Y2020, Y2021],
  },
];
const [harvest, season, phenology, landCover] = markLanes(FIELDS);

describe('markLanes', () => {
  it('gives every dated field a lane, with a kind per timeline option', () => {
    expect(markLanes(FIELDS).map((lane) => lane.field.title)).toEqual([
      'Harvest',
      'Season',
      'Phenology',
      'Land cover',
    ]);
    expect(phenology.kinds.map((kind) => kind.name)).toEqual(['Green-up', 'Peak']);
    expect(landCover.periods).toEqual([Y2020, Y2021]);
  });
});

describe('stepLane', () => {
  it('walks the lanes in form order and lets go past either end', () => {
    const lanes = markLanes(FIELDS);
    expect(stepLane(lanes, null, 1)).toBe(1);
    expect(stepLane(lanes, 1, 1)).toBe(2);
    expect(stepLane(lanes, 5, 1)).toBeNull();
    expect(stepLane(lanes, null, -1)).toBe(5);
    expect(stepLane(lanes, 1, -1)).toBeNull();
  });
});

describe('marking', () => {
  it('answers a date with where the drag ended and a range in date order', () => {
    expect(addMark({}, harvest.kinds[0], '2024-03-01', '2024-02-01')).toEqual({
      '1': '2024-02-01',
    });
    expect(addMark({}, season.kinds[0], '2024-03-01', '2024-02-01')).toEqual({
      '2': { start: '2024-02-01', end: '2024-03-01' },
    });
  });

  it('keeps timeline entries in date order and drops a repeat', () => {
    const [greenUp, peak] = phenology.kinds;
    let values = addMark({}, peak, '2024-07-01', '2024-07-01');
    values = addMark(values, greenUp, '2024-03-01', '2024-05-01');
    values = addMark(values, greenUp, '2024-05-01', '2024-03-01');
    expect(values['4']).toEqual([
      { start: '2024-03-01', end: '2024-05-01', option: 1 },
      { start: '2024-07-01', end: '2024-07-01', option: 2 },
    ]);
  });

  it('moves and relabels one mark without touching the others', () => {
    const [greenUp, peak] = phenology.kinds;
    let values = addMark({}, greenUp, '2024-03-01', '2024-05-01');
    values = addMark(values, peak, '2024-07-01', '2024-07-01');
    const first = laneMarks(phenology, values)[0];
    values = changeMark(values, first, { kind: peak, end: '2024-06-01' });
    expect(laneMarks(phenology, values).map((m) => [m.kind.name, m.start, m.end])).toEqual([
      ['Peak', '2024-03-01', '2024-06-01'],
      ['Peak', '2024-07-01', '2024-07-01'],
    ]);
  });

  it('leaves nothing behind when the last mark is removed', () => {
    const values = addMark({}, phenology.kinds[0], '2024-03-01', '2024-05-01');
    expect(removeMark(values, laneMarks(phenology, values)[0])).toEqual({});
  });
});

describe('kindsFor', () => {
  const day = { start: '2020-06-01', end: '2020-06-01' };
  const days = { start: '2020-06-01', end: '2020-07-01' };
  const names = (kinds: { name: string }[]) => kinds.map((kind) => kind.name);

  it('offers one day only the single-date options and more days only the periods', () => {
    expect(names(kindsFor(phenology, day))).toEqual(['Peak']);
    expect(names(kindsFor(phenology, days))).toEqual(['Green-up']);
  });

  it('never takes one day for a date range, nor a period for a date', () => {
    expect(kindsFor(season, day)).toEqual([]);
    expect(kindsFor(harvest, days)).toEqual([]);
  });

  it('offers a fixed period every option', () => {
    expect(names(kindsFor(landCover, Y2020))).toEqual(['Forest', 'Cropland']);
  });
});

describe('markRows', () => {
  it('stacks marks that share days, and lets a period start where one ended', () => {
    const span = (start: string, end: string) => ({ start, end });
    expect(
      markRows([
        span('2024-01-01', '2024-06-30'),
        span('2024-03-01', '2024-03-01'),
        span('2024-06-30', '2024-08-01'),
        span('2024-07-01', '2024-09-01'),
        span('2024-08-15', '2024-08-15'),
      ])
    ).toEqual([0, 1, 0, 1, 0]);
  });
});

describe('fixed periods', () => {
  it('replaces the answer a period already had', () => {
    const [forest, cropland] = landCover.kinds;
    let values = answerPeriod({}, forest, Y2021);
    values = answerPeriod(values, forest, Y2020);
    values = answerPeriod(values, cropland, Y2021);
    expect(values['5']).toEqual([
      { ...Y2020, option: 1 },
      { ...Y2021, option: 2 },
    ]);
  });

  it('labels whole years by year and anything else by name or dates', () => {
    expect(periodLabel(Y2020)).toBe('2020');
    expect(periodLabel({ start: '2020-01-01', end: '2021-12-31' })).toBe('2020-2021');
    expect(periodLabel({ ...Y2020, name: 'Baseline' })).toBe('Baseline');
    expect(periodLabel({ start: '2020-10-01', end: '2021-03-31' })).toContain('2021');
  });
});
