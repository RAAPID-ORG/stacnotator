import { describe, it, expect } from 'vitest';
import { makeTaskRow } from '../testing/fixtures';
import { CLAIM_CANDIDATES_MAX, UNASSIGNED, planNext, prevIndex, type TaskFilter } from './tasks';

const list = (n: number) =>
  Array.from({ length: n }, (_, i) => makeTaskRow({ id: i, annotation_number: i + 1 }));

const USER = 'u1';
const NOW = 1_700_000_000_000;
const heldBy = (userId: string) => ({
  claimed_by_user_id: userId,
  claimed_at: new Date(NOW - 60_000).toISOString(),
});

const POOL: TaskFilter = {
  assignedTo: [UNASSIGNED],
  statuses: ['pending'],
  selectedLabelIds: [],
  selectedConfidences: [],
  flaggedOnly: false,
  taskSetId: null,
};
const MINE: TaskFilter = { ...POOL, assignedTo: [USER] };

const free = (id: number) => makeTaskRow({ id, annotation_number: id });
const mine = (id: number) =>
  makeTaskRow({ id, annotation_number: id, assignments: [{ user_id: USER, status: 'pending' }] });

const plan = (
  visible: ReturnType<typeof makeTaskRow>[],
  current: number,
  filter: TaskFilter,
  lost: number[] = []
) => planNext(visible, current, filter, USER, NOW, new Set(lost));

describe('planNext', () => {
  it('opens the next task of a fixed list without claiming anything', () => {
    expect(plan([mine(1), mine(2)], 0, MINE)).toEqual({ kind: 'go', taskId: 2 });
  });

  it('wraps to the start of the list', () => {
    expect(plan([mine(1), mine(2), mine(3)], 2, MINE)).toEqual({ kind: 'go', taskId: 1 });
  });

  it('claims free work, naming the free tasks ahead in list order', () => {
    const current = makeTaskRow({ id: 1, ...heldBy(USER) });
    expect(plan([current, free(2), free(3)], 0, POOL)).toEqual({
      kind: 'claim',
      candidateIds: [2, 3],
    });
  });

  it('stops the candidates at the first task that needs no claim, so none is jumped', () => {
    const visible = [free(1), free(2), mine(3), free(4)];
    expect(plan(visible, 0, { ...POOL, assignedTo: [UNASSIGNED, USER] })).toEqual({
      kind: 'claim',
      candidateIds: [2],
    });
  });

  it('caps the candidates at what one call may name', () => {
    const visible = Array.from({ length: CLAIM_CANDIDATES_MAX + 10 }, (_, i) => free(i + 1));
    const step = plan(visible, 0, POOL);
    expect(step.kind === 'claim' && step.candidateIds.length).toBe(CLAIM_CANDIDATES_MAX);
  });

  it('passes over tasks that left the filter since the list was built', () => {
    const takenByOther = makeTaskRow({ id: 2, annotation_number: 2, ...heldBy('u2') });
    const answered = makeTaskRow({
      id: 3,
      annotation_number: 3,
      task_status: 'done',
      annotations: [{ created_by_user_id: 'u2' }],
    });
    expect(plan([free(1), takenByOther, answered, free(4)], 0, POOL)).toEqual({
      kind: 'claim',
      candidateIds: [4],
    });
  });

  it('never offers a task the filter hides, whatever else the filter narrows on', () => {
    expect(plan([free(1), free(2)], 0, { ...POOL, flaggedOnly: true })).toEqual({ kind: 'end' });
    expect(plan([free(1), free(2)], 0, { ...POOL, selectedLabelIds: [5] })).toEqual({
      kind: 'end',
    });
  });

  it('carries on past candidates a claim just lost', () => {
    expect(plan([free(1), free(2), free(3)], 0, POOL, [2])).toEqual({
      kind: 'claim',
      candidateIds: [3],
    });
  });

  it('ends when nothing else in the list is left', () => {
    expect(plan(list(1), 0, POOL)).toEqual({ kind: 'end' });
    expect(plan([], 0, POOL)).toEqual({ kind: 'end' });
  });
});

describe('prevIndex', () => {
  it('steps back by one', () => {
    expect(prevIndex(list(3), 2)).toBe(1);
  });

  it('stops at the first index rather than wrapping', () => {
    expect(prevIndex(list(3), 0)).toBe(0);
  });

  it('stays put when the visible list is empty', () => {
    expect(prevIndex(list(0), 5)).toBe(5);
  });
});
