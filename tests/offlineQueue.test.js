import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { queueReport, pendingReports, syncReports, transmitReport } from '../src/offlineQueue.js'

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

test('offline reports persist with original timestamp, attachments and account separation', async () => {
  online = false
  const item = await queueReport(input('alice'), [new File(['abc'],'foto.jpg',{type:'image/jpeg'})], 'Montage')
  const saved = (await pendingReports('alice'))[0]
  assert.equal(saved.id,item.id)
  assert.equal(saved.payload.client_created_at,item.payload.client_created_at)
  assert.equal(saved.files[0].name,'foto.jpg')
  assert.equal(await saved.files[0].file.text(),'abc')
  assert.deepEqual(await pendingReports('bob'),[])
  const s = server()
  assert.equal((await syncReports(s.client,'alice',always)).sent,0)
  assert.equal(s.reports.size,0)
  online = true
  assert.equal((await syncReports(s.client,'alice',always)).sent,1)
  assert.equal(s.reports.size,1)
  assert.equal(s.media.size,1)
  assert.deepEqual(await pendingReports('alice'),[])
})

test('interruption after uploading a file retries without duplicate report or media', async () => {
  const s = server(); s.failOnce()
  const item=await queueReport(input('retry'),[new File(['abc'],'foto.jpg',{type:'image/jpeg'})],'Montage')
  const first=await syncReports(s.client,'retry',always)
  assert.equal(first.sent,0);assert.equal(first.errors.length,1)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,0)
  assert.equal((await pendingReports('retry')).length,1)
  assert.equal((await syncReports(s.client,'retry',always)).sent,1)
  assert.deepEqual(await pendingReports('retry'),[])
  await transmitReport(s.client,item)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,1)
})

test('server permission failure and changed accounts never discard local records', async () => {
  const s=server();s.reject()
  const item=await queueReport(input('blocked'),[],'Montage')
  const first=await syncReports(s.client,'blocked',always)
  assert.equal(first.sent,0);assert.equal(first.errors.length,1)
  assert.equal((await pendingReports('blocked'))[0].id,item.id)
  await assert.rejects(transmitReport(s.client,item,()=>false),/Anmeldung gewechselt/)
  assert.equal(s.reports.size,0)
})
