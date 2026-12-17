import { StrictMode, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import ReppyApp from '../../app/reppy-app';
import { AppErrorBoundary } from '../../app/ui/app-status';
import '../../app/globals.css';
import { recordUiError } from '../../app/ui-error-diagnostics';
import { hasTelegramRedirectCallback, restoreTelegramCallbackRoute } from '../../app/telegram-login';
import { pendingTelegramCode, resetTelegramCode } from '../../app/telegram-code';
import { replaceHistoryEntry } from '../../app/browser-history';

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

createRoot(document.getElementById('root')!, { onCaughtError: () => {}, onUncaughtError: () => recordUiError(), onRecoverableError: () => recordUiError() }).render(
  <StrictMode>
    <AppEntry />
  </StrictMode>,
);
