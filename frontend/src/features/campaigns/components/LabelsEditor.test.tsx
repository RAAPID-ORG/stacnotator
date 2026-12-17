import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LabelsEditor } from './LabelsEditor';

it('shows archived labels separately and reserves their numbers', () => {
  const active = { id: 1, name: 'Forest' };
  const saved = [active, { id: 2, name: 'Water', archived: true }];
  const change = vi.fn();
  render(<LabelsEditor value={[active]} saved={saved} onChange={change} />);
  fireEvent.click(screen.getByText('Archived labels'));
  expect(screen.getByText('Water')).toBeTruthy();
  expect(screen.queryByDisplayValue('Water')).toBeNull();
  fireEvent.click(screen.getByText('+ Add class'));
  expect(change).toHaveBeenCalledWith([active, { id: 3, name: '' }]);
});
