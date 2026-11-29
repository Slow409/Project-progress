import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './ServerApp.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Retire only this application's old offline service worker and shell cache.
if ('serviceWorker' in navigator) {
  const scope = new URL(import.meta.env.BASE_URL, location.origin).href
  navigator.serviceWorker.getRegistrations().then(registrations =>
    Promise.all(registrations.filter(r => r.scope === scope).map(r => r.unregister()))
  ).catch(() => {})
}
if ('caches' in globalThis) {
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('project-progress-shell-')).map(k => caches.delete(k)))).catch(() => {})
}
