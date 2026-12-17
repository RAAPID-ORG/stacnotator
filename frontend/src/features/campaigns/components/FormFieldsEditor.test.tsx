import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { FormField } from '../utils/formFields';
import { FormFieldsEditor } from './FormFieldsEditor';

it('uses a fresh ID for a different field type and locks answered types', () => {
  const saved: FormField[] = [{ id: 1, type: 'text', title: 'Crop' }];
  const change = vi.fn<(fields: FormField[]) => void>();
  const { rerender } = render(<FormFieldsEditor value={saved} onChange={change} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'number' } });
  const [replacement] = change.mock.calls[0][0];
  expect(replacement).toMatchObject({ type: 'number', id: expect.any(Number) });
  expect(replacement.id).not.toBe(1);
  rerender(<FormFieldsEditor value={saved} onChange={change} answeredFieldIds={[1]} />);
  expect(screen.getByRole('combobox').hasAttribute('disabled')).toBe(true);
});

it('does not reuse saved field or option IDs after deletion in the same draft', () => {
  const saved: FormField[] = [
    { id: 1, type: 'category', title: 'Crop', options: [{ id: 1, name: 'Maize' }] },
  ];
  let draft = saved;
  function Editor() {
    const [fields, setFields] = useState(saved);
    return (
      <FormFieldsEditor
        value={fields}
        onChange={(next) => {
          draft = next;
          setFields(next);
        }}
      />
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByLabelText('Remove option'));
  fireEvent.click(screen.getByText('+ Add option'));
  expect(draft[0]).toMatchObject({ id: 1, options: [{ id: expect.any(Number) }] });
  expect(draft[0]).not.toMatchObject({ options: [{ id: 1 }] });
  fireEvent.click(screen.getByLabelText('Remove field'));
  fireEvent.click(screen.getByText('+ Add field'));
  expect(draft[0].id).not.toBe(1);
});
