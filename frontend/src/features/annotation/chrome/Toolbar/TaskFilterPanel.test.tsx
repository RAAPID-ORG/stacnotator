import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TaskSetRef } from '~/api/client';
import type { TaskRow } from '~/shared/utils/taskSummary';
import type { TaskStatus } from '~/shared/utils/taskStatus';
import { makeCampaign, makeTaskRow } from '~/features/annotation/testing/fixtures';
import { useCampaignStore } from '../../stores/campaign';
import { UNLABELLED } from '../../campaign/tasks';
import { TaskFilterPanel } from './TaskFilterPanel';

const TASKS: TaskRow[] = [
  makeTaskRow({ id: 1, assignments: [{ user_id: 'u1', status: 'pending' }] }),
  makeTaskRow({ id: 2, assignments: [] }),
];

const TASK_SETS: TaskSetRef[] = [];

const BASE_FILTER = {
  assignedTo: [] as string[],
  statuses: ['pending'] as TaskStatus[],
  selectedLabelIds: [] as number[],
  selectedConfidences: [] as number[],
  flaggedOnly: false,
  taskSetId: null,
};

describe('TaskFilterPanel', () => {
  it('counts resolved tasks per set and keeps empty sets visible', () => {
    render(
      <TaskFilterPanel
        tasks={[
          makeTaskRow({ id: 1, task_set_id: 7, task_status: 'skipped' }),
          makeTaskRow({ id: 2, task_set_id: 7, task_status: 'conflicting' }),
          makeTaskRow({ id: 3, task_set_id: 7, task_status: 'pending' }),
        ]}
        taskSets={[
          { id: 7, name: 'North' },
          { id: 8, name: 'South' },
        ]}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={vi.fn()}
        currentUserId="u1"
        isReviewMode={false}
      />
    );

    const picker = within(screen.getByTestId('task-set-picker'));
    expect(picker.getByRole('radio', { name: /North\s*2\/3/ })).toBeTruthy();
    expect(picker.getByRole('radio', { name: /South\s*0\/0/ })).toBeTruthy();
  });

  it('materializes the implicit "all" set and drops the unassigned id when unchecked', () => {
    const onTaskFilterChange = vi.fn();
    render(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={onTaskFilterChange}
        currentUserId="u1"
        isReviewMode={false}
      />
    );

    // assignedTo=[] reads as "all" (every checkbox checked, including
    // Unassigned); unchecking it materializes the remaining ids explicitly.
    fireEvent.click(screen.getByLabelText('Unassigned'));

    expect(onTaskFilterChange).toHaveBeenCalledWith({ assignedTo: ['u1'] });
  });

  it('calls onTaskFilterChange with currentUserId when clicking Mine', () => {
    const onTaskFilterChange = vi.fn();
    render(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={onTaskFilterChange}
        currentUserId="u1"
        isReviewMode={false}
      />
    );

    fireEvent.click(screen.getByText('Mine'));

    expect(onTaskFilterChange).toHaveBeenCalledWith({ assignedTo: ['u1'] });
  });

  it('flips the real session store into review mode when the conflicting status is selected', () => {
    const onTaskFilterChange = vi.fn();
    useCampaignStore.getState().setReviewMode(false);

    render(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={onTaskFilterChange}
        currentUserId="u1"
        isReviewMode
      />
    );

    fireEvent.click(screen.getByLabelText('Conflicting'));

    expect(useCampaignStore.getState().isReviewMode).toBe(true);
    expect(onTaskFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ statuses: expect.arrayContaining(['pending', 'conflicting']) })
    );
  });

  it('calls onTaskFilterChange when toggling the flagged-only filter', () => {
    const onTaskFilterChange = vi.fn();
    render(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={onTaskFilterChange}
        currentUserId="u1"
        isReviewMode
      />
    );

    fireEvent.click(screen.getByText('Flagged only'));

    expect(onTaskFilterChange).toHaveBeenCalledWith({ flaggedOnly: true });
  });
  it('toggles a label and the skipped chip in the review filters', () => {
    const onTaskFilterChange = vi.fn();
    useCampaignStore.setState({
      campaign: makeCampaign({
        settings: {
          ...makeCampaign().settings,
          labels: [
            { id: 3, name: 'Cropland', geometry_type: 'polygon' },
            { id: 4, name: 'Water', geometry_type: 'polygon' },
          ],
        },
      }),
    });

    const { rerender } = render(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={onTaskFilterChange}
        currentUserId="u1"
        isReviewMode
      />
    );

    fireEvent.click(screen.getByText('Cropland'));
    expect(onTaskFilterChange).toHaveBeenCalledWith({ selectedLabelIds: [3] });

    rerender(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={{ ...BASE_FILTER, selectedLabelIds: [3] }}
        onTaskFilterChange={onTaskFilterChange}
        currentUserId="u1"
        isReviewMode
      />
    );

    // "Skipped" is also a status checkbox, so scope to the label row.
    fireEvent.click(within(screen.getByTestId('task-label-filter')).getByText('Skipped'));
    expect(onTaskFilterChange).toHaveBeenCalledWith({ selectedLabelIds: [3, UNLABELLED] });

    fireEvent.click(screen.getByText('Cropland'));
    expect(onTaskFilterChange).toHaveBeenCalledWith({ selectedLabelIds: [] });
  });

  it('leaves the label filter out of task mode, where nothing is labelled yet', () => {
    render(
      <TaskFilterPanel
        tasks={TASKS}
        taskSets={TASK_SETS}
        taskFilter={BASE_FILTER}
        onTaskFilterChange={vi.fn()}
        currentUserId="u1"
        isReviewMode={false}
      />
    );

    expect(screen.queryByTestId('task-label-filter')).toBeNull();
  });
});
