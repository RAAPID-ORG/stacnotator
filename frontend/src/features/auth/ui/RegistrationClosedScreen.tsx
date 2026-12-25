import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '~/app/providers/AuthProvider';
import { useAccountStore } from '~/shared/stores/account.store';
import { Button } from '~/shared/ui/forms';
import { AuthCard } from './AuthCard';

/** Signed in with the provider, but this instance only admits invited people. */
export function RegistrationClosedScreen() {
  const { t } = useTranslation('auth');
  const { auth } = useAuth();
  const fetchAccount = useAccountStore((s) => s.fetchAccount);
  const [checking, setChecking] = useState(false);

  const checkAgain = async () => {
    setChecking(true);
    try {
      await fetchAccount();
    } finally {
      setChecking(false);
    }
  };

  return (
    <AuthCard className="text-center space-y-4" outerClassName="bg-canvas">
      <h1 className="text-base font-semibold text-neutral-900">{t('registrationClosed.title')}</h1>
      <p className="text-sm text-neutral-600">{t('registrationClosed.body')}</p>
      <div className="flex justify-center gap-2 pt-1">
        <Button variant="primary" onClick={checkAgain} disabled={checking}>
          {checking ? t('registrationClosed.checking') : t('registrationClosed.checkAgain')}
        </Button>
        <Button variant="quiet" onClick={() => auth.logout()}>
          {t('registrationClosed.signOutOther')}
        </Button>
      </div>
    </AuthCard>
  );
}
