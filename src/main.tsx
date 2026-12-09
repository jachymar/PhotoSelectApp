import { createRoot } from 'react-dom/client';
import { initAndroidNativeBridge } from './lib/androidNativeBridge';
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

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <App />
  </I18nProvider>
);
