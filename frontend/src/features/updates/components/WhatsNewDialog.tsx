import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { ANNOTATION_ROUTE, updatesPath } from '~/app/routes';
import { Button } from '~/shared/ui/forms';
import { Modal } from '~/shared/ui/Modal';
import { UPDATES } from '../entries';
import { DIALOG_LIMIT, unseenUpdates } from '../unseen';
import { useUpdatesStore } from '../updates.store';
import { UpdateCard } from './UpdateCard';

/**
 * Greets a returning user with what changed since they last acknowledged it.
 * Stays out of the annotation page, where it would land on top of work in
 * progress, and waits for the next page instead.
 */
export const WhatsNewDialog = () => {
  const { t } = useTranslation('updates');
  const { pathname } = useLocation();
  const seenThrough = useUpdatesStore((s) => s.seenThrough);
  const markSeen = useUpdatesStore((s) => s.markSeen);

  const unseen = unseenUpdates(UPDATES, seenThrough);
  if (unseen.length === 0 || ANNOTATION_ROUTE.test(pathname) || pathname === updatesPath()) {
    return null;
  }

  return (
    <Modal
      title={t('dialog.title')}
      onClose={markSeen}
      maxWidth="max-w-xl"
      testId="whats-new"
      footer={
        <div className="flex items-center justify-between gap-3">
          <Link
            to={updatesPath()}
            onClick={markSeen}
            className="text-xs text-neutral-500 hover:text-neutral-800 transition-colors"
          >
            {t('dialog.allUpdates')}
          </Link>
          <Button onClick={markSeen} autoFocus>
            {t('dialog.gotIt')}
          </Button>
        </div>
      }
    >
      <div className="space-y-6 px-5 py-4">
        {unseen.slice(0, DIALOG_LIMIT).map((entry) => (
          <UpdateCard key={entry.key} entry={entry} />
        ))}
      </div>
    </Modal>
  );
};
