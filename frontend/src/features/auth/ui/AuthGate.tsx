import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '~/app/providers/AuthProvider';
import { EmailVerificationScreen } from './EmailVerificationScreen';
import { RegistrationClosedScreen } from './RegistrationClosedScreen';
import { LoginScreen } from './LoginScreen';
import { UsernameGate } from './UsernameGate';
import { LoadingSpinner } from '~/shared/ui/LoadingSpinner';
import { Button } from '~/shared/ui/forms';
import { AuthCard } from './AuthCard';
import { useAccountStore } from '~/shared/stores/account.store';
import { useOrgStore } from '~/shared/stores/org.store';
import { queryClient } from '~/api/queryClient';
import { handleError } from '~/shared/utils/errorHandler';

const TermsGate = lazy(() => import('~/features/legal/TermsGate'));

/**
 * Gates the app behind authentication + backend approval + the terms in force +
 * a chosen username. Only shows children once the user is logged in, approved,
 * has accepted, and is known by a name others can see.
 */
export const AuthGate = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation('auth');
  const { auth, loggedIn } = useAuth();
  const [initializing, setInitializing] = useState(true);

  const account = useAccountStore((s) => s.account);
  const accountError = useAccountStore((s) => s.error);
  const emailNotVerified = useAccountStore((s) => s.emailNotVerified);
  const registrationClosed = useAccountStore((s) => s.registrationClosed);
  const fetchAccount = useAccountStore((s) => s.fetchAccount);
  const clear = useAccountStore((s) => s.clear);

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      try {
        if (loggedIn) {
          await auth.getIdToken(); // warm session
          await fetchAccount();
        } else {
          // Every sign-out path lands here, so this is where identity-scoped
          // state is dropped - all of it, or the next user inherits the rest.
          clear();
          useOrgStore.getState().reset();
          queryClient.clear();
        }
      } catch (e) {
        handleError(e, 'AuthGate init error', { showUser: false });
      } finally {
        if (!cancelled) setInitializing(false);
      }
    };

    init();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- auth, fetchAccount, clear are stable store singletons
  }, [loggedIn]);

  if (initializing) return <LoadingSpinner fullScreen text={t('gate.initializing')} />;

  if (!loggedIn) return <LoginScreen />;

  if (emailNotVerified) return <EmailVerificationScreen />;

  if (registrationClosed) return <RegistrationClosedScreen />;

  if (!account && accountError) {
    return (
      <AuthCard className="text-center space-y-4" outerClassName="bg-canvas">
        <h1 className="text-base font-semibold text-neutral-900">{t('gate.accountLoadFailed')}</h1>
        <p className="text-sm text-neutral-600">{accountError}</p>
        <div className="flex justify-center gap-2 pt-1">
          <Button variant="primary" onClick={() => fetchAccount()}>
            {t('gate.tryAgain')}
          </Button>
          <Button variant="quiet" onClick={() => auth.logout()}>
            {t('gate.signOut')}
          </Button>
        </div>
      </AuthCard>
    );
  }

  if (!account) return <LoadingSpinner fullScreen text={t('gate.loadingAccount')} />;

  if (account.terms_accepted_version !== account.terms_version) {
    return (
      <Suspense fallback={<LoadingSpinner fullScreen text={t('gate.loadingTerms')} />}>
        <TermsGate version={account.terms_version} />
      </Suspense>
    );
  }

  // Registration deliberately stores no name: it would not be unique.
  if (!account.display_name) return <UsernameGate account={account} />;

  return <>{children}</>;
};
