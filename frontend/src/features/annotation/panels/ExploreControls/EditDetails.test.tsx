import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '~/api/client';
import {
  apiSuccess,
  makeAnnotation,
  makeCampaign,
  makeSettings,
} from '~/features/annotation/testing/fixtures';
import { seedCampaign } from '../../testing/seed';
import { usePrefsStore } from '../../stores/prefs';
import { useWorkStore } from '../../stores/work';
import { EditDetails } from './EditDetails';

const TREE = { id: 1, name: 'tree', color: '#00aa00', geometry_type: 'point' as const };
const ROCK = { id: 2, name: 'rock', color: '#888888', geometry_type: 'point' as const };
const SAVED: GeoJSON.Point = { type: 'Point', coordinates: [1, 2] };
const DRAGGED: GeoJSON.Point = { type: 'Point', coordinates: [3, 4] };
const HINT = /Confirm \(Enter\) or cancel \(Esc\) the reshape/;

vi.mock('~/api/client', async () => {
  const actual = await vi.importActual<typeof import('~/api/client')>('~/api/client');
  return { ...actual, updateAnnotation: vi.fn() };
});

const chip = (id: number) =>
  document.querySelector<HTMLButtonElement>(`button[data-label-id="${id}"]`)!;

describe('EditDetails while a reshape is pending', () => {
  beforeEach(() => {
    seedCampaign(
      makeCampaign({ id: 5, settings: makeSettings({ labels: [TREE, ROCK] } as never) }),
      { mode: 'explore', currentUserId: 'u1' }
    );
    useWorkStore.setState({
      tool: 'edit',
      edit: {
        formValues: {},
        annotation: makeAnnotation({ id: 7 }),
        geometry: SAVED,
        pending: null,
        busy: false,
      },
      selection: [7],
    } as never);
  });
  afterEach(() => useWorkStore.getState().resetAll());

  it('offers the label chips until the shape is dragged', () => {
    render(<EditDetails />);
    expect(chip(ROCK.id).disabled).toBe(false);
    expect(screen.queryByText(HINT)).toBeNull();

    act(() => useWorkStore.getState().setPendingGeometry(DRAGGED));

    expect(chip(TREE.id).disabled).toBe(true);
    expect(chip(ROCK.id).disabled).toBe(true);
    expect(screen.getByText(HINT)).toBeTruthy();
  });

  it('gives the chips back once the reshape is settled', () => {
    useWorkStore.getState().setPendingGeometry(DRAGGED);
    render(<EditDetails />);
    expect(chip(ROCK.id).disabled).toBe(true);

    act(() => useWorkStore.getState().setPendingGeometry(null));

    expect(chip(ROCK.id).disabled).toBe(false);
    expect(screen.queryByText(HINT)).toBeNull();
  });
});

describe('EditDetails label', () => {
  const open = (labels: (typeof TREE)[]) => {
    seedCampaign(makeCampaign({ id: 5, settings: makeSettings({ labels } as never) }), {
      mode: 'explore',
      currentUserId: 'u1',
    });
    useWorkStore.setState({
      tool: 'edit',
      edit: {
        formValues: {},
        annotation: makeAnnotation({ id: 7, label_id: TREE.id }),
        geometry: SAVED,
        pending: null,
        busy: false,
      },
      selection: [7],
    } as never);
  };
  afterEach(() => {
    useWorkStore.getState().resetAll();
    vi.mocked(api.updateAnnotation).mockReset();
  });

  it("shows the shape's label when its type has only one", () => {
    open([TREE]);
    render(<EditDetails />);
    expect(chip(TREE.id).textContent).toMatch(/tree/i);
    expect(screen.getByTestId<HTMLButtonElement>('edit-details-save').disabled).toBe(true);
  });

  describe('EditDetails comments', () => {
    beforeEach(() => {
      vi.mocked(api.updateAnnotation).mockReset();
      seedCampaign(makeCampaign({ id: 5, settings: makeSettings({ labels: [TREE] }) }), {
        mode: 'explore',
        currentUserId: 'u1',
      });
      useWorkStore.setState({
        tool: 'edit',
        edit: {
          formValues: {},
          annotation: makeAnnotation({ id: 7, comment: 'Original comment' }),
          geometry: SAVED,
          pending: null,
          busy: false,
        },
        selection: [7],
      });
    });
    afterEach(() => useWorkStore.getState().resetAll());

    it('saves and clears a comment without custom fields or changing other annotation details', async () => {
      vi.mocked(api.updateAnnotation)
        .mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 7, comment: 'Updated comment' })))
        .mockResolvedValueOnce(apiSuccess(makeAnnotation({ id: 7, comment: '' })));
      render(<EditDetails />);
      const comment = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment' });
      expect(comment.value).toBe('Original comment');

      fireEvent.change(comment, { target: { value: 'Updated comment' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(useWorkStore.getState().edit?.annotation.comment).toBe('Updated comment')
      );
      expect(api.updateAnnotation).toHaveBeenLastCalledWith({
        path: { campaign_id: 5, annotation_id: 7 },
        query: { expected_updated_at: makeAnnotation().updated_at },
        body: { comment: 'Updated comment' },
        throwOnError: false,
      });

      fireEvent.change(comment, { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(useWorkStore.getState().edit?.annotation.comment).toBe(''));
      expect(api.updateAnnotation).toHaveBeenLastCalledWith(
        expect.objectContaining({ body: { comment: '' } })
      );
    });

    it('allows commenting on an older shape with newly required unanswered fields', async () => {
      seedCampaign(
        makeCampaign({
          id: 5,
          settings: makeSettings({
            labels: [TREE],
            form_fields: [{ id: 1, title: 'Condition', type: 'text', required: true }],
          }),
        })
      );
      useWorkStore.setState({
        tool: 'edit',
        edit: {
          formValues: {},
          annotation: makeAnnotation({ id: 7 }),
          geometry: SAVED,
          pending: null,
          busy: false,
        },
        selection: [7],
      });
      vi.mocked(api.updateAnnotation).mockResolvedValueOnce(
        apiSuccess(makeAnnotation({ id: 7, comment: 'Needs review' }))
      );
      render(<EditDetails />);

      fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
        target: { value: 'Needs review' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() =>
        expect(api.updateAnnotation).toHaveBeenCalledWith(
          expect.objectContaining({ body: { comment: 'Needs review' } })
        )
      );
    });

    it("shows comments without allowing changes to another annotator's read-only shape", () => {
      useWorkStore.setState({
        edit: {
          formValues: {},
          annotation: makeAnnotation({
            id: 7,
            created_by_user_id: 'another-user',
            comment: 'Existing note',
          }),
          geometry: SAVED,
          pending: null,
          busy: false,
        },
      });
      render(<EditDetails />);

      const comment = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment' });
      expect(comment.value).toBe('Existing note');
      expect(comment.disabled).toBe(true);
      expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    });
  });

  it("colours the chips as the map paints the shapes, with the viewer's style", () => {
    open([TREE, ROCK]);
    usePrefsStore.getState().setLabelStyle(ROCK.id, { fillColor: '#123456' });
    render(<EditDetails />);
    const swatch = chip(ROCK.id).querySelector<HTMLElement>('span span')!;
    expect(swatch.style.backgroundColor).toBe('rgb(18, 52, 86)');
    usePrefsStore.getState().resetLabelStyle(ROCK.id);
  });

  it('saves a picked label at once', async () => {
    open([TREE, ROCK]);
    vi.mocked(api.updateAnnotation).mockResolvedValue({
      data: makeAnnotation({ id: 7, label_id: ROCK.id }),
    } as never);
    render(<EditDetails />);

    fireEvent.click(chip(ROCK.id));

    await waitFor(() =>
      expect(api.updateAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ body: { label_id: ROCK.id, form_values: {} } })
      )
    );
    await waitFor(() => expect(useWorkStore.getState().edit?.annotation.label_id).toBe(ROCK.id));
  });
});
