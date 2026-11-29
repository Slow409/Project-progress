import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { createHash } from 'node:crypto'

const base = '/Project-progress/'
// Cache only versioned application assets, never Supabase responses or sessions.
function offlineShell() {
  return { name: 'offline-shell', apply: 'build', enforce: 'post', generateBundle(_, bundle) {
    const files = Object.keys(bundle).filter(name => name !== 'sw.js' && !name.endsWith('.map'))
    const version = createHash('sha256').update(files.join('|')).digest('hex').slice(0,16)
    const paths = [...new Set([base, `${base}index.html`, ...files.map(name => base+name)])]
    this.emitFile({ type:'asset', fileName:'sw.js', source: `
const CACHE = 'project-progress-shell-${version}';
const PATHS = ${JSON.stringify(paths)};
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(PATHS))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('project-progress-shell-') && key !== CACHE).map(key => caches.delete(key))))));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.search || !PATHS.includes(url.pathname)) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then(cache => cache.match(url.pathname))));
  } else {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(url.pathname)).then(response => response || fetch(event.request)));
  }
});` })
  } }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), offlineShell()],
  base
})
