import { StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import ReppyApp from '../../app/reppy-app';
import { AppErrorBoundary } from '../../app/ui/app-status';
import '../../app/globals.css';
import { recordUiError } from '../../app/ui-error-diagnostics';
import { hasTelegramRedirectCallback, restoreTelegramCallbackRoute } from '../../app/telegram-login';
import { pendingTelegramCode, resetTelegramCode } from '../../app/telegram-code';
import { replaceHistoryEntry } from '../../app/browser-history';
import { LEGACY_WEB_ORIGIN, REPPY_WEB_URL } from '../../app/invitation-link';

if (location.origin === LEGACY_WEB_ORIGIN) {
  // Preserve old invitation fragments before auth or navigation can alter them.
  location.replace(REPPY_WEB_URL + location.search + location.hash);
} else {
  restoreTelegramCallbackRoute();
  if (hasTelegramRedirectCallback()) resetTelegramCode();
  if ((!location.hash || location.hash === '#/') && pendingTelegramCode()) {
    replaceHistoryEntry({}, location.pathname + location.search + '#/auth/sign-in');
  }

  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {
      // Private browsing may disable Cache Storage. Keep the online app usable.
    });
  }

  createRoot(document.getElementById('root')!, { onCaughtError: () => {}, onUncaughtError: () => recordUiError(), onRecoverableError: () => recordUiError() }).render(
    <StrictMode>
      <AppEntry />
    </StrictMode>,
  );
}

function AppEntry() {
  useLayoutEffect(() => {
    const boot = document.getElementById('boot-recovery');
    if (boot) {
      boot.hidden = true;
      boot.style.display = 'none';
    }
  }, []);
  return <AppErrorBoundary><ReppyApp /></AppErrorBoundary>;
}
