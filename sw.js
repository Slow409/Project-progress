
const CACHE='project-progress-shell-f246b56bfc514817';
const BASE=new URL(self.registration.scope);
const INDEX=new URL('index.html',BASE).href;
const FILES=["assets/excelExport-9J5LO12f.js","assets/index-DrAVQ_W8.js","assets/index-DxiXhDI9.css","mpc-180.png"].map(name=>new URL(name,BASE).href);
self.addEventListener('install', event => event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll([INDEX,...FILES]);await self.skipWaiting()})()));
self.addEventListener('activate', event => event.waitUntil((async()=>{await Promise.all((await caches.keys()).filter(key=>key.startsWith('project-progress-shell-')&&key!==CACHE).map(key=>caches.delete(key)));await self.clients.claim()})()));
self.addEventListener('message', event=>{
  if(event.data?.type!=='CHECK_OFFLINE_READY_V2'||!event.ports?.[0])return;
  event.waitUntil((async()=>{try{const cache=await caches.open(CACHE);const files=await Promise.all([INDEX,...FILES].map(url=>cache.match(url)));event.ports[0].postMessage({ready:files.every(response=>response&&response.ok),protocol:2});}catch{event.ports[0].postMessage({ready:false,protocol:2})}})());
});
self.addEventListener('fetch', event=>{
  const req=event.request;const url=new URL(req.url);
  if(req.method!=='GET'||url.origin!==BASE.origin)return;
  if(req.mode==='navigate'&&(url.pathname===BASE.pathname||url.pathname===new URL(INDEX).pathname)){
    event.respondWith((async()=>{const cache=await caches.open(CACHE);try{const response=await fetch(req);if(response.ok)return response;}catch{}return await cache.match(INDEX)||Response.error()})());return;
  }
  if(FILES.includes(url.href))event.respondWith(caches.open(CACHE).then(c=>c.match(req)).then(hit=>hit||fetch(req)));
});
