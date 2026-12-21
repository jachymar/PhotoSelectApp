import { createRoot } from 'react-dom/client';
import { initAndroidNativeBridge } from './lib/androidNativeBridge';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { I18nProvider } from './lib/i18n';
import './index.css';

initAndroidNativeBridge();

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </I18nProvider>
);
