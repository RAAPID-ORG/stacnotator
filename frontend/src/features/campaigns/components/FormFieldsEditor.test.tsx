import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { FormField } from '../utils/formFields';
import { FormFieldsEditor } from './FormFieldsEditor';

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
