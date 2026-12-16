import { useState, useEffect } from 'react';
import { Modal } from '~/shared/ui/Modal';
import { ProjectMembersHint } from './ProjectMembersHint';
import { useTranslation } from 'react-i18next';
import type { ProjectUserOut } from '~/api/client';
import { Button, Input } from '~/shared/ui/forms';
import { handleError } from '~/shared/utils/errorHandler';
import { searchUsers } from '~/shared/utils/utility';

type AssignSelectedMode = 'every-user-every-task' | 'distribute-evenly';
export type AssignedTasksRole = 'reviewer' | 'assignee';

interface Props {
  isOpen: boolean;
  numTasks: number;
  projectUsers: ProjectUserOut[];
  taskIds: number[];
  /** How many of the selected tasks already have an assignee. */
  assignedTaskCount: number;
  onAssign: (mapping: Record<number, string[]>, role: AssignedTasksRole) => Promise<void>;
  onCancel: () => void;
}

export const AssignSelectedModal = ({
  isOpen,
  numTasks,
  projectUsers,
  taskIds,
  assignedTaskCount,
  onAssign,
  onCancel,
}: Props) => {
  const { t } = useTranslation(['campaigns', 'common']);
  const [mode, setMode] = useState<AssignSelectedMode>('every-user-every-task');
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [role, setRole] = useState<AssignedTasksRole>('reviewer');
  const [userQuery, setUserQuery] = useState('');
  const [assigning, setAssigning] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setMode('every-user-every-task');
      setSelectedUsers([]);
      setRole('reviewer');
      setUserQuery('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const matchingUsers = searchUsers(projectUsers, (cu) => cu.user, userQuery);

  const handleToggleUser = (userId: string) => {
    setSelectedUsers((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const buildMapping = (): Record<number, string[]> => {
    if (mode === 'every-user-every-task') {
      return Object.fromEntries(taskIds.map((taskId) => [taskId, selectedUsers]));
    }
    return Object.fromEntries(
      taskIds.map((taskId, index) => [taskId, [selectedUsers[index % selectedUsers.length]]])
    );
  };

  const handleAssign = async () => {
    if (selectedUsers.length === 0) return;
    try {
      setAssigning(true);
      await onAssign(buildMapping(), role);
    } catch (error) {
      handleError(error, t('tasksPage.errors.assign'));
    } finally {
      setAssigning(false);
    }
  };

  return (
    <Modal
      title={t('assignSelected.title', { count: numTasks })}
      onClose={onCancel}
      maxWidth="max-w-lg"
      testId="assign-selected-dialog"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onCancel} disabled={assigning}>
            {t('common:actions.cancel')}
          </Button>
          <Button onClick={handleAssign} disabled={selectedUsers.length === 0 || assigning}>
            {assigning ? t('assignSelected.assigning') : t('assignSelected.assign')}
          </Button>
        </div>
      }
    >
      <div className="px-6 py-4 space-y-4">
        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-2">
            {t('assignSelected.mode')}
          </label>
          <div className="space-y-2">
            <label className="flex items-center gap-2 cursor-pointer text-sm text-neutral-700">
              <input
                type="radio"
                name="assign-selected-mode"
                checked={mode === 'every-user-every-task'}
                onChange={() => setMode('every-user-every-task')}
              />
              {t('assignSelected.everyUser')}
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-sm text-neutral-700">
              <input
                type="radio"
                name="assign-selected-mode"
                checked={mode === 'distribute-evenly'}
                onChange={() => setMode('distribute-evenly')}
              />
              {t('assignSelected.distribute')}
            </label>
          </div>
        </div>

        {assignedTaskCount > 0 && (
          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-2">
              {t('assignSelected.alreadyAssigned', { count: assignedTaskCount })}
            </label>
            <div className="space-y-2">
              {(['reviewer', 'assignee'] as const).map((value) => (
                <label
                  key={value}
                  className="flex items-center gap-2 cursor-pointer text-sm text-neutral-700"
                >
                  <input
                    type="radio"
                    name="assign-selected-role"
                    checked={role === value}
                    onChange={() => setRole(value)}
                  />
                  {value === 'reviewer'
                    ? t('assignSelected.asReviewer')
                    : t('assignSelected.asAssignee')}
                </label>
              ))}
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-neutral-700 mb-2">
            {t('assignSelected.selectUsers')}
          </label>
          <Input
            value={userQuery}
            onChange={(e) => setUserQuery(e.target.value)}
            placeholder={t('assignSelected.searchPlaceholder')}
            className="mb-2"
          />
          <div className="space-y-2 max-h-72 overflow-y-auto border border-neutral-300 rounded-lg p-3">
            {matchingUsers.length === 0 && (
              <p className="px-1 py-2 text-xs text-neutral-500">{t('assignSelected.noMatches')}</p>
            )}
            {matchingUsers.map((user) => (
              <label
                key={user.user.id}
                className="flex items-center gap-3 p-2 bg-neutral-50 rounded-lg cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={selectedUsers.includes(user.user.id)}
                  onChange={() => handleToggleUser(user.user.id)}
                />
                <div>
                  <div className="font-medium text-neutral-900 text-sm">
                    {user.user.display_name}
                  </div>
                  {user.user.email && (
                    <div className="text-xs text-neutral-500">{user.user.email}</div>
                  )}
                </div>
              </label>
            ))}
          </div>
          <ProjectMembersHint />
        </div>
      </div>
    </Modal>
  );
};
