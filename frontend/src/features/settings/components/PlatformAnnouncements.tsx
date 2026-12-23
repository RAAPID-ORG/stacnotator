import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AnnouncementIn, AnnouncementOut } from '~/api/client';
import {
  createAnnouncementMutation,
  deleteAnnouncementMutation,
  listAllAnnouncementsOptions,
  listAllAnnouncementsQueryKey,
  listLiveAnnouncementsQueryKey,
  replaceAnnouncementMutation,
} from '~/api/queries';
import {
  announcementStatus,
  fromLocalInput,
  toLocalInput,
  type AnnouncementStatus,
} from '~/features/announcements/schedule';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { Badge, type BadgeTone } from '~/shared/ui/Badge';
import { Button, Field, IconButton, Input, Select, Textarea } from '~/shared/ui/forms';
import { IconPencil, IconPlus, IconTrash } from '~/shared/ui/Icons';
import { Modal } from '~/shared/ui/Modal';
import { Spinner } from '~/shared/ui/Spinner';

const MESSAGE_LIMIT = 500;

const STATUS_TONE: Record<AnnouncementStatus, BadgeTone> = {
  live: 'green',
  scheduled: 'blue',
  ended: 'neutral',
};

interface Draft {
  id: number | null;
  message: string;
  level: AnnouncementIn['level'];
  startsAt: string;
  endsAt: string;
}

const emptyDraft: Draft = { id: null, message: '', level: 'info', startsAt: '', endsAt: '' };

const draftOf = (a: AnnouncementOut): Draft => ({
  id: a.id,
  message: a.message,
  level: a.level,
  startsAt: toLocalInput(a.starts_at),
  endsAt: toLocalInput(a.ends_at),
});

export const PlatformAnnouncements = () => {
  const { t, i18n } = useTranslation('settings');
  const queryClient = useQueryClient();
  const showAlert = useLayoutStore((s) => s.showAlert);
  const showConfirmDialog = useLayoutStore((s) => s.showConfirmDialog);
  const [draft, setDraft] = useState<Draft | null>(null);

  const list = useQuery({
    ...listAllAnnouncementsOptions(),
    meta: { errorMessage: t('announcements.loadFailed') },
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: listAllAnnouncementsQueryKey() });
    void queryClient.invalidateQueries({ queryKey: listLiveAnnouncementsQueryKey() });
  };
  const saved = () => {
    refresh();
    setDraft(null);
    showAlert(t('announcements.saved'), 'success');
  };

  const create = useMutation({
    ...createAnnouncementMutation(),
    meta: { errorMessage: t('announcements.saveFailed') },
    onSuccess: saved,
  });
  const replace = useMutation({
    ...replaceAnnouncementMutation(),
    meta: { errorMessage: t('announcements.saveFailed') },
    onSuccess: saved,
  });
  const remove = useMutation({
    ...deleteAnnouncementMutation(),
    meta: { errorMessage: t('announcements.deleteFailed') },
    onSuccess: refresh,
  });

  const save = (d: Draft) => {
    const body: AnnouncementIn = {
      message: d.message.trim(),
      level: d.level,
      starts_at: fromLocalInput(d.startsAt),
      ends_at: fromLocalInput(d.endsAt),
    };
    if (d.id === null) create.mutate({ body });
    else replace.mutate({ path: { announcement_id: d.id }, body });
  };

  const confirmDelete = async (a: AnnouncementOut) => {
    const confirmed = await showConfirmDialog({
      title: t('announcements.deleteTitle'),
      description: a.message,
      confirmText: t('announcements.delete'),
      isDangerous: true,
    });
    if (confirmed) remove.mutate({ path: { announcement_id: a.id } });
  };

  const when = (iso: string | null | undefined) =>
    iso
      ? new Date(iso).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
      : null;

  const shown = (a: AnnouncementOut) => {
    const from = when(a.starts_at);
    const until = when(a.ends_at);
    if (from && until) return t('announcements.shownBetween', { from, until });
    if (from) return t('announcements.shownFrom', { from });
    if (until) return t('announcements.shownUntil', { until });
    return t('announcements.shownAlways');
  };

  const announcements = list.data ?? [];
  const now = new Date();
  const saving = create.isPending || replace.isPending;
  const endsBeforeStart =
    !!draft?.startsAt && !!draft.endsAt && new Date(draft.endsAt) <= new Date(draft.startsAt);

  return (
    <section id="tab-announcements" role="tabpanel" className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="section-heading">{t('announcements.heading')}</h2>
          <p className="mt-1 text-xs text-neutral-500">{t('announcements.description')}</p>
        </div>
        <Button leading={<IconPlus />} onClick={() => setDraft(emptyDraft)}>
          {t('announcements.new')}
        </Button>
      </div>

      {list.isPending ? (
        <Spinner size="sm" />
      ) : announcements.length === 0 ? (
        <p className="rounded-md border border-dashed border-neutral-300 px-4 py-8 text-center text-sm text-neutral-500">
          {t('announcements.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-neutral-100 rounded-md border border-neutral-200">
          {announcements.map((a) => {
            const status = announcementStatus(a, now);
            return (
              <li key={a.id} data-announcement-row={a.id} className="flex items-start gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-neutral-900 whitespace-pre-line break-words">
                    {a.message}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                    <Badge tone={STATUS_TONE[status]}>{t(`announcements.status.${status}`)}</Badge>
                    {a.level === 'warning' && (
                      <Badge tone="yellow">{t('announcements.levels.warning')}</Badge>
                    )}
                    <span>{shown(a)}</span>
                  </div>
                </div>
                <IconButton
                  tone="brand"
                  aria-label={t('announcements.edit')}
                  title={t('announcements.edit')}
                  onClick={() => setDraft(draftOf(a))}
                >
                  <IconPencil />
                </IconButton>
                <IconButton
                  tone="danger"
                  aria-label={t('announcements.delete')}
                  title={t('announcements.delete')}
                  onClick={() => void confirmDelete(a)}
                >
                  <IconTrash />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}

      {draft && (
        <Modal
          title={draft.id === null ? t('announcements.new') : t('announcements.edit')}
          onClose={() => setDraft(null)}
          maxWidth="max-w-md"
          testId="announcement-editor"
          footer={
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDraft(null)}>
                {t('announcements.cancel')}
              </Button>
              <Button
                onClick={() => save(draft)}
                disabled={saving || !draft.message.trim() || endsBeforeStart}
                leading={saving ? <Spinner size="xs" /> : undefined}
              >
                {t('announcements.save')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4 px-5 py-4">
            <Field
              label={t('announcements.message')}
              htmlFor="announcement-message"
              hint={t('announcements.messageHint', {
                count: draft.message.length,
                limit: MESSAGE_LIMIT,
              })}
              required
            >
              <Textarea
                id="announcement-message"
                value={draft.message}
                maxLength={MESSAGE_LIMIT}
                autoFocus
                onChange={(e) => setDraft({ ...draft, message: e.target.value })}
              />
            </Field>
            <Field label={t('announcements.level')} htmlFor="announcement-level">
              <Select
                id="announcement-level"
                value={draft.level}
                onChange={(e) =>
                  setDraft({ ...draft, level: e.target.value as AnnouncementIn['level'] })
                }
              >
                <option value="info">{t('announcements.levels.info')}</option>
                <option value="warning">{t('announcements.levels.warning')}</option>
              </Select>
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                label={t('announcements.startsAt')}
                htmlFor="announcement-starts"
                hint={t('announcements.startsHint')}
              >
                <Input
                  id="announcement-starts"
                  type="datetime-local"
                  value={draft.startsAt}
                  onChange={(e) => setDraft({ ...draft, startsAt: e.target.value })}
                />
              </Field>
              <Field
                label={t('announcements.endsAt')}
                htmlFor="announcement-ends"
                hint={t('announcements.endsHint')}
                error={endsBeforeStart ? t('announcements.endsBeforeStart') : undefined}
              >
                <Input
                  id="announcement-ends"
                  type="datetime-local"
                  value={draft.endsAt}
                  invalid={endsBeforeStart}
                  onChange={(e) => setDraft({ ...draft, endsAt: e.target.value })}
                />
              </Field>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
};
