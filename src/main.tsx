import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './app/App';
import './styles/tokens.css';

function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
    BillSafeNative?: unknown;
  };
  return Boolean(win.BillSafeNative || win.Capacitor?.isNativePlatform?.());
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    if (isCapacitorNative()) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      void (async () => {
        try {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(
              keys.filter((k) => k.startsWith('workbox-')).map((k) => caches.delete(k)),
            );
          }
          if (hadController && !sessionStorage.getItem('billsafe_sw_cleared')) {
            sessionStorage.setItem('billsafe_sw_cleared', '1');
            window.location.reload();
          }
        } catch {
          // Safe to ignore in restricted WebView contexts
        }
      })();
    } else {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // Ignore registration failures in unsupported environments
      });
    }
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
