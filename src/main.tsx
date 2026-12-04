import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import {
  initAndroidNativeBridge,
  isCapacitorNativeApp,
} from './lib/androidNativeBridge';
import App from './App.tsx';
import { I18nProvider } from './lib/i18n';
import './index.css';

initAndroidNativeBridge();

// Block native full-page / viewport zooming across Android WebView, mobile browsers,
// iOS Safari, and desktop browsers (while keeping in-app photo & gallery grid zoom working).
const preventNativePageZoom = (event: Event) => {
  event.preventDefault();
};

document.addEventListener(
  'touchmove',
  (event) => {
    if (event.touches.length > 1) {
      event.preventDefault();
    }
  },
  { passive: false }
);

document.addEventListener('gesturestart', preventNativePageZoom, {
  passive: false,
});
document.addEventListener('gesturechange', preventNativePageZoom, {
  passive: false,
});
document.addEventListener('gestureend', preventNativePageZoom, {
  passive: false,
});

window.addEventListener(
  'wheel',
  (event) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
    }
  },
  { passive: false }
);

window.addEventListener('keydown', (event) => {
  if (
    (event.ctrlKey || event.metaKey) &&
    (event.key === '+' ||
      event.key === '-' ||
      event.key === '=' ||
      event.key === '_' ||
      event.key === '0')
  ) {
    event.preventDefault();
  }
});

if (!isCapacitorNativeApp() && 'serviceWorker' in navigator) {
  if (import.meta.env.DEV) {
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const reg of regs) {
        if (reg.active?.scriptURL.includes('dev-sw')) {
          void reg.unregister();
        }
      }
    });
  } else {
    let hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    registerSW({
      immediate: true,
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            void registration.update();
          }
        });
      },
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <App />
  </I18nProvider>
);
