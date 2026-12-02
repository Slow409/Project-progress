// A controller alone is not proof of offline readiness (it may be an older worker).
export async function verifyOfflineShell({serviceWorker=globalThis.navigator?.serviceWorker,Channel=globalThis.MessageChannel,timeout=5000}={}) {
  if (!serviceWorker || !Channel) throw new Error('Offline-Start benötigt einen unterstützten Browser. Bitte die App in Safari oder Chrome öffnen.')
  // On the first visit registration/claim can still be in progress.
  if (!serviceWorker.controller && serviceWorker.addEventListener) await new Promise(resolve=>{
    let timer
    const done=()=>{clearTimeout(timer);serviceWorker.removeEventListener('controllerchange',done);resolve()}
    serviceWorker.addEventListener('controllerchange',done,{once:true})
    timer=setTimeout(done,timeout)
    if(serviceWorker.controller)done()
  })
  const controller=serviceWorker.controller
  if (!controller) throw new Error('Offline-App noch nicht geladen. Bitte online neu laden und erneut entsperren.')
  const channel=new Channel()
  try {
    const result=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Offline-App noch nicht vollständig vorbereitet. Bitte online neu laden und erneut entsperren.')),timeout)
      channel.port1.onmessage=event=>{clearTimeout(timer);resolve(event.data)}
      try {controller.postMessage({type:'CHECK_OFFLINE_READY_V2'},[channel.port2])}
      catch(error){clearTimeout(timer);reject(error)}
    })
    if(result?.protocol!==2 || !result.ready || serviceWorker.controller!==controller) throw new Error('Offline-App noch nicht vollständig vorbereitet. Bitte online neu laden und erneut entsperren.')
    return true
  } finally {channel.port1.close();channel.port2.close()}
}
