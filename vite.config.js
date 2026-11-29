import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Retire previously installed offline workers; do not cache new content.
function retireOfflineShell() {
  return { name: 'retire-offline-shell', apply: 'build', generateBundle() {
    this.emitFile({ type:'asset', fileName:'sw.js', source: `
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith('project-progress-shell-')).map(key => caches.delete(key)));
  await self.registration.unregister();
})()));
` })
  } }
}
export default defineConfig({plugins:[react(),retireOfflineShell()],base:'/Project-progress/'})
