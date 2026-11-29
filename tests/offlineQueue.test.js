import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { createReport, pendingReports, syncReports, transmitReport } from '../src/offlineQueue.js'

globalThis.window = new EventTarget()
let online = true
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return online } } })

function server() {
  const reports = new Map(), media = new Map(), objects = new Map()
  let failAfterUpload = false, rejectReport = false
  const client = {
    from(table) {
      const rows = table === 'progress_updates' ? reports : media
      return {
        select() { return { eq(_key,id) { return { maybeSingle: async () => ({data:rows.get(id) || null}), single: async () => rows.has(id) ? {data:rows.get(id)} : {error:new Error('Not found')} } } } },
        async insert(row) {
          if (table === 'progress_updates' && rejectReport) return {error:new Error('Permission denied')}
          if (table === 'media' && failAfterUpload) { failAfterUpload = false; return {error:new Error('Network disconnected')} }
          if (rows.has(row.id)) return {error:{code:'23505',message:'duplicate'}}
          rows.set(row.id,row); return {data:row}
        },
      }
    },
    storage: { from() { return { async upload(path,file) {
      if (objects.has(path)) return {error:{statusCode:'409',message:'Already exists'}}
      objects.set(path,file);return {data:{path}}
    } } } },
  }
  return {client,reports,media,objects,failOnce(){failAfterUpload=true},reject(){rejectReport=true}}
}
const input = user => ({author_user_id:user,project_id:'project',task_id:'task',resource_id:'resource',percent_complete:40,comment:'Montage'})
const always = () => true

test('new reports are in memory only and are sent explicitly', async () => {
  online = false
  const item = createReport(input('alice'), [new File(['abc'],'foto.jpg',{type:'image/jpeg'})], 'Montage')
  assert.deepEqual(await pendingReports('alice'),[])
  assert.equal((await indexedDB.databases()).length,0)
  const s=server()
  assert.equal(s.reports.size,0)
  online = true
  await transmitReport(s.client,item,always)
  assert.equal(s.reports.size,1)
  assert.equal(s.media.size,1)
  assert.deepEqual(await pendingReports('alice'),[])
})

test('interrupted direct upload retries without duplicates', async () => {
  const s=server(); s.failOnce()
  const item=createReport(input('retry'),[new File(['abc'],'foto.jpg',{type:'image/jpeg'})],'Montage')
  await assert.rejects(transmitReport(s.client,item,always),/Network disconnected/)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,0)
  await transmitReport(s.client,item,always)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,1)
  assert.deepEqual(await pendingReports('retry'),[])
})

test('legacy recovery is manual and preserves pending records on failure', async () => {
  const item=createReport(input('legacy'),[],'Montage')
  item.files.push({id:crypto.randomUUID(),name:'legacy.jpg',type:'image/jpeg',bytes:new Uint8Array([1,2,3]).buffer})
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('project-progress-outbox',2)
    req.onupgradeneeded=()=>req.result.createObjectStore('reports',{keyPath:'id'}).createIndex('user','user')
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('reports','readwrite')
    tx.objectStore('reports').add(item)
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)
  })
  db.close()
  assert.deepEqual(await pendingReports('bob'),[])
  assert.equal((await pendingReports('legacy'))[0].id,item.id)
  const s=server(); s.reject()
  online=false
  assert.equal((await syncReports(s.client,'legacy',always)).sent,0)
  online=true
  assert.equal(s.reports.size,0)
  assert.equal((await syncReports(s.client,'legacy',always)).errors.length,1)
  assert.equal((await pendingReports('legacy'))[0].id,item.id)
  await assert.rejects(transmitReport(s.client,item,()=>false),/Anmeldung gewechselt/)
  const success=server()
  assert.equal((await syncReports(success.client,'legacy',always)).sent,1)
  assert.equal(success.media.size,1)
  assert.equal([...success.objects.values()][0].byteLength,3)
  assert.deepEqual(await pendingReports('legacy'),[])
})
