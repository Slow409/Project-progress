
const CACHE='project-progress-shell-33244b138a1a792b';
const BASE=new URL(self.registration.scope);
const INDEX=new URL('index.html',BASE).href;
const FILES=["assets/excelExport-GipY9LGA.js","assets/index-BPAf1Tjr.css","assets/index-C9aV-gPj.js"].map(name=>new URL(name,BASE).href);
self.addEventListener('install', event => event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll([INDEX,...FILES]);await self.skipWaiting()})()));
self.addEventListener('activate', event => event.waitUntil((async()=>{await Promise.all((await caches.keys()).filter(key=>key.startsWith('project-progress-shell-')&&key!==CACHE).map(key=>caches.delete(key)));await self.clients.claim()})()));
self.addEventListener('fetch', event=>{
  const req=event.request;const url=new URL(req.url);
  if(req.method!=='GET'||url.origin!==BASE.origin)return;
  if(req.mode==='navigate'&&(url.pathname===BASE.pathname||url.pathname===new URL(INDEX).pathname)){
    event.respondWith(fetch(req).catch(()=>caches.open(CACHE).then(c=>c.match(INDEX))));return;
  }
  if(FILES.includes(url.href))event.respondWith(caches.open(CACHE).then(c=>c.match(req)).then(hit=>hit||fetch(req)));
});
