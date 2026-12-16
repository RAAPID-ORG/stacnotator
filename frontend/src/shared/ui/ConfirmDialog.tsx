import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './forms';
import { AnimatedDialog } from './motion';
import { Spinner } from './Spinner';
import { IconWarning } from './Icons';

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  isDangerous?: boolean;
  isWarning?: boolean;
  isLoading?: boolean;
  showDontAskAgain?: boolean;
  /** Extra options shown under the description, owned by the caller. */
  children?: ReactNode;
  onConfirm: (dontAskAgain?: boolean) => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog = ({
  isOpen,
  title,
  description,
  confirmText,
  cancelText,
  isDangerous = false,
  isWarning = false,
  isLoading = false,
  showDontAskAgain = false,
  children,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) => {
  const { t } = useTranslation();
  const [dontAskAgain, setDontAskAgain] = useState(false);

  const handleConfirm = async () => {
    await onConfirm(showDontAskAgain ? dontAskAgain : undefined);
    setDontAskAgain(false);
  };

  const handleCancel = () => {
    setDontAskAgain(false);
    onCancel();
  };

  return (
    <AnimatedDialog
      open={isOpen}
      backdropClassName="fixed inset-0 bg-black/20 backdrop-blur-sm flex items-center justify-center z-[1000]"
      panelClassName="bg-white rounded-xl shadow-xl max-w-sm w-full mx-4 border border-neutral-200"
    >
      <div className="p-6">
        <h2 className="mb-1.5 flex items-start gap-2 text-base font-semibold text-neutral-900">
          {isWarning && <IconWarning className="mt-0.5 h-5 w-5 shrink-0 text-orange-500" />}
          {title}
        </h2>
        {description && (
          <p className="text-sm text-neutral-600 mb-5 leading-relaxed">{description}</p>
        )}
        {children}
        {showDontAskAgain && (
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
              className="w-4 h-4 rounded border-neutral-300 text-brand-700 focus:ring-brand-600 cursor-pointer"
            />
            <span className="text-xs text-neutral-600">{t('confirmDialog.dontAskAgain')}</span>
          </label>
        )}
      </div>

      <div className="border-t border-neutral-100 flex gap-2 p-4 justify-end bg-neutral-50/50 rounded-b-xl">
        <Button autoFocus variant="secondary" onClick={handleCancel} disabled={isLoading}>
          {cancelText ?? t('actions.cancel')}
        </Button>
        <Button
          variant={isDangerous ? 'danger' : 'primary'}
          onClick={handleConfirm}
          disabled={isLoading}
          leading={isLoading ? <Spinner size="xs" variant="white" /> : undefined}
        >
          {confirmText ?? t('actions.confirm')}
        </Button>
      </div>
    </AnimatedDialog>
  );
};
