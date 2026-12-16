import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { handleError } from '~/shared/utils/errorHandler';
import { AssignSelectedModal } from './AssignSelectedModal';
import { MoveTasksDialog } from './MoveTasksDialog';

vi.mock('~/shared/utils/errorHandler', () => ({ handleError: vi.fn() }));

it('requires a new destination if the selected set disappears during a move', async () => {
  const user = userEvent.setup();
  const set = {
    id: 1,
    name: 'Training',
    created_at: '2024-01-01',
    num_tasks: 1,
    num_done: 0,
    num_conflicting: 0,
    num_assigned: 0,
    num_assigned_done: 0,
  };
  const props = {
    isOpen: true,
    numTasks: 1,
    mode: 'move' as const,
    onMove: vi.fn(),
    onCreateSet: vi.fn(),
    onCancel: vi.fn(),
  };
  const { rerender } = render(
    <MoveTasksDialog {...props} taskSets={[set, { ...set, id: 2, name: 'Validation' }]} />
  );
  const select = screen.getByRole('combobox');
  const move = screen.getByRole('button', { name: 'Move' });
  await user.selectOptions(select, '2');
  rerender(<MoveTasksDialog {...props} taskSets={[set]} />);
  expect(select).toHaveProperty('value', '');
  expect(move).toHaveProperty('disabled', true);
  await user.selectOptions(select, '1');
  await user.click(move);
  expect(props.onMove).toHaveBeenCalledWith(1, false);
});

it('reports rejected assignments and keeps the selected user for retry', async () => {
  const user = userEvent.setup();
  const error = new Error('Assignment rejected');
  const onAssign = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(undefined);
  render(
    <AssignSelectedModal
      isOpen
      numTasks={1}
      taskIds={[5]}
      assignedTaskCount={0}
      projectUsers={[
        {
          user: { id: 'u1', display_name: 'Lee' },
          is_admin: false,
          is_authoritative_reviewer: false,
        },
      ]}
      onAssign={onAssign}
      onCancel={vi.fn()}
    />
  );
  await user.click(screen.getByRole('checkbox', { name: 'Lee' }));
  const assign = screen.getByRole('button', { name: 'Assign' });
  await user.click(assign);
  expect(handleError).toHaveBeenCalledWith(error, 'Failed to assign tasks');
  await user.click(assign);
  expect(onAssign).toHaveBeenCalledTimes(2);
  expect(onAssign.mock.calls[1]).toEqual(onAssign.mock.calls[0]);
});
