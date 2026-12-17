import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { FormField } from '../utils/formFields';
import { FormFieldsEditor } from './FormFieldsEditor';

it('protects answered fields and their saved options but allows discarding a new option', () => {
  const field = {
    id: 1,
    type: 'category' as const,
    title: 'Crop',
    options: [{ id: 1, name: 'Maize' }],
  };
  const draft = { ...field, options: [...field.options, { id: 2, name: 'Rice' }] };
  const change = vi.fn();
  render(
    <FormFieldsEditor value={[draft]} saved={[field]} onChange={change} answeredFieldIds={[1]} />
  );
  const [saved, added] = screen.getAllByLabelText('Remove option');
  fireEvent.click(screen.getByLabelText('Remove field'));
  fireEvent.click(saved);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(added);
  expect(change).toHaveBeenCalledWith([field]);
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
        saved={saved}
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
  expect(draft[0]).toMatchObject({ id: 1, options: [{ id: 2 }] });
  fireEvent.click(screen.getByLabelText('Remove field'));
  fireEvent.click(screen.getByText('+ Add field'));
  expect(draft[0].id).toBe(2);
});
