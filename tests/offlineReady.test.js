import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyOfflineShell } from '../src/offlineReady.js'

const worker=(reply)=>({postMessage(_message,[port]){if(reply)port.postMessage(reply)}})
test('only current service worker with complete shell confirms readiness',async()=>{
  assert.equal(await verifyOfflineShell({serviceWorker:{controller:worker({protocol:2,ready:true})},timeout:30}),true)
  for(const controller of [worker({protocol:2,ready:false}),worker({protocol:1,ready:true}),worker(null),null]) {
    await assert.rejects(verifyOfflineShell({serviceWorker:{controller},timeout:20}),/offline app has not loaded yet|offline startup is not fully prepared/i)
  }
})
