import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { TaskSetOut } from '~/api/client';
import { Modal } from '~/shared/ui/Modal';
import { Button } from '~/shared/ui/forms';

interface Props {
  isOpen: boolean;
  /** Duplicating leaves the selection where it is and adds copies to the target set. */
  mode: 'move' | 'duplicate';
  taskSets: TaskSetOut[];
  numTasks: number;
  onMove: (taskSetId: number, withAssignments: boolean) => Promise<void>;
  onCreateSet: (name: string) => Promise<number | null>;
  onCancel: () => void;
}

export const MoveTasksDialog = ({
  isOpen,
  mode,
  taskSets,
  numTasks,
  onMove,
  onCreateSet,
  onCancel,
}: Props) => {
  const { t } = useTranslation(['campaigns', 'common']);
  const [targetId, setTargetId] = useState<number | ''>('');
  const [newSetName, setNewSetName] = useState('');
  const [withAssignments, setWithAssignments] = useState(false);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setTargetId('');
      setNewSetName('');
      setWithAssignments(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const trimmedNewSetName = newSetName.trim();
  const destination = taskSets.find((set) => set.id === targetId);
  const canMove = destination !== undefined || trimmedNewSetName !== '';

  const handleMove = async () => {
    setMoving(true);
    try {
      if (trimmedNewSetName !== '') {
        const createdId = await onCreateSet(trimmedNewSetName);
        if (createdId === null) return;
        // The set exists now: a retry after a failed copy must target it, not create it again.
        setTargetId(createdId);
        setNewSetName('');
        await onMove(createdId, withAssignments);
      } else if (destination) {
        await onMove(destination.id, withAssignments);
      }
    } finally {
      setMoving(false);
    }
  };

  const duplicating = mode === 'duplicate';

  return (
    <Modal
      title={
        duplicating
          ? t('duplicateTasks.title', { count: numTasks })
          : t('moveTasks.title', { count: numTasks })
      }
      onClose={onCancel}
      maxWidth="max-w-sm"
      testId="move-tasks-dialog"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={moving}>
            {t('common:actions.cancel')}
          </Button>
          <Button onClick={handleMove} disabled={!canMove || moving}>
            {duplicating
              ? moving
                ? t('duplicateTasks.duplicating')
                : t('duplicateTasks.duplicate')
              : moving
                ? t('moveTasks.moving')
                : t('moveTasks.move')}
          </Button>
        </div>
      }
    >
      <div className="p-5 space-y-4">
        {duplicating && <p className="section-description">{t('duplicateTasks.description')}</p>}
        {taskSets.length > 0 && (
          <>
            <select
              value={destination?.id ?? ''}
              onChange={(e) => {
                setTargetId(Number(e.target.value));
                setNewSetName('');
              }}
              className="w-full h-9 px-2 border border-neutral-300 rounded-md text-sm bg-white"
              data-testid="move-target-set"
            >
              <option value="" disabled>
                {t('moveTasks.selectTarget')}
              </option>
              {taskSets.map((s) => (
                <option key={s.id} value={s.id}>
                  {t('moveTasks.setOption', { name: s.name, count: s.num_tasks })}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-2">
              <div className="h-px flex-1 bg-neutral-200" />
              <span className="text-xs text-neutral-500">{t('moveTasks.orCreate')}</span>
              <div className="h-px flex-1 bg-neutral-200" />
            </div>
          </>
        )}
        <input
          type="text"
          value={newSetName}
          onChange={(e) => {
            setNewSetName(e.target.value);
            setTargetId('');
          }}
          placeholder={t('moveTasks.newSetPlaceholder')}
          className="w-full h-9 px-2 border border-neutral-300 rounded-md text-sm bg-white"
          data-testid="move-new-set-name"
        />
        {duplicating && (
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              checked={withAssignments}
              onChange={(e) => setWithAssignments(e.target.checked)}
              className="mt-0.5"
              data-testid="duplicate-with-assignments"
            />
            <span>{t('duplicateTasks.withAssignments')}</span>
          </label>
        )}
      </div>
    </Modal>
  );
};
