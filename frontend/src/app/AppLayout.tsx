import { useState, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router-dom';
import { ErrorBoundary } from 'react-error-boundary';
import { Toaster, toast, useSonner } from 'sonner';
import { AppSidebar } from '~/app/sidebar/AppSidebar';
import { ConfirmDialog } from '~/shared/ui/ConfirmDialog';
import { LoadingOverlay } from '~/shared/ui/LoadingOverlay';
import { Breadcrumbs } from '~/shared/ui/Breadcrumbs';
import { ErrorFallback } from '~/shared/ui/ErrorFallback';
import { useLayoutStore } from '~/shared/stores/layout.store';
import { ANNOTATION_ROUTE } from '~/app/routes';
import { useOrgScope } from '~/app/useOrgScope';
import { useRememberCampaign } from '~/app/useRememberCampaign';
import { AnnouncementBanner } from '~/features/announcements/AnnouncementBanner';
import { WhatsNewDialog } from '~/features/updates/components/WhatsNewDialog';

// Toasts start below the clear-all button so the two never overlap.
const TOAST_TOP_OFFSET = 48;

/** Dismisses the whole toast stack; only shown once toasts start piling up. */
const ClearAllToasts = () => {
  const { t } = useTranslation();
  const { toasts } = useSonner();
  if (toasts.length < 2) return null;

  return (
    <div className="fixed top-4 right-6 z-[9999] flex justify-end">
      <button
        type="button"
        onClick={() => toast.dismiss()}
        className="rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-500 shadow-sm transition-colors hover:text-neutral-800"
      >
        {t('toasts.clearAll', { count: toasts.length })}
      </button>
    </div>
  );
};

/**
 * Main application layout
 * Renders the app shell with sidebar, alerts, loading overlays, and breadcrumbs
 * All layout-related state is managed via useLayoutStore - pages can trigger UI changes via the store
 */
export const AppLayout = () => {
  const { pathname } = useLocation();

  // The workspace follows the page: see useOrgScope.
  useOrgScope();
  useRememberCampaign();

  // All layout state from a single source of truth
  const {
    loadingOverlayVisible,
    loadingOverlayText,
    breadcrumbs,
    isFullscreen,
    sidebarCollapsed,
    setSidebarCollapsed,
    confirmDialog,
    resolveConfirmDialog,
  } = useLayoutStore();

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Auto-collapse the sidebar on the annotator route so the map gets full
  // width. useLayoutEffect (not useEffect): collapse must happen pre-paint,
  // otherwise the annotator grid mounts at the old width and re-lays out
  // mid-transition.
  useLayoutEffect(() => {
    setSidebarCollapsed(ANNOTATION_ROUTE.test(pathname));
  }, [pathname, setSidebarCollapsed]);

  return (
    <div className="flex h-[100dvh] w-full">
      {!isFullscreen && (
        <AppSidebar
          collapsed={sidebarCollapsed}
          setCollapsed={setSidebarCollapsed}
          mobileOpen={mobileSidebarOpen}
          setMobileOpen={setMobileSidebarOpen}
        />
      )}

      <div className="flex-1 flex flex-col overflow-hidden">
        <ClearAllToasts />

        <Toaster
          position="top-right"
          closeButton
          offset={{ top: TOAST_TOP_OFFSET, right: 24 }}
          mobileOffset={{ top: TOAST_TOP_OFFSET, right: 16, left: 16 }}
          toastOptions={{
            classNames: {
              toast:
                'rounded-md border border-neutral-200 bg-white text-neutral-900 shadow-sm text-sm',
              title: 'text-sm font-medium text-neutral-900',
              description: 'text-xs text-neutral-600',
              error: 'border-l-2 border-l-red-500',
              success: 'border-l-2 border-l-brand-600',
              warning: 'border-l-2 border-l-amber-500',
              info: 'border-l-2 border-l-neutral-400',
            },
          }}
        />

        <LoadingOverlay visible={loadingOverlayVisible} text={loadingOverlayText} />

        <ConfirmDialog
          isOpen={!!confirmDialog}
          title={confirmDialog?.title ?? ''}
          description={confirmDialog?.description}
          confirmText={confirmDialog?.confirmText}
          cancelText={confirmDialog?.cancelText}
          isDangerous={confirmDialog?.isDangerous}
          isWarning={confirmDialog?.isWarning}
          showDontAskAgain={confirmDialog?.showDontAskAgain}
          onConfirm={(dontAskAgain) => {
            if (dontAskAgain && confirmDialog?.onDontAskAgain) {
              confirmDialog.onDontAskAgain();
            }
            resolveConfirmDialog(true);
          }}
          onCancel={() => resolveConfirmDialog(false)}
        />

        {!isFullscreen && (
          <Breadcrumbs items={breadcrumbs} onMenuClick={() => setMobileSidebarOpen(true)} />
        )}
        {!isFullscreen && <AnnouncementBanner />}
        <WhatsNewDialog />

        {/*Second ErrorBoundary to catch errors within page components*/}
        <ErrorBoundary FallbackComponent={ErrorFallback}>
          <Outlet /> {/* Main page content rendered here */}
        </ErrorBoundary>
      </div>
    </div>
  );
};
