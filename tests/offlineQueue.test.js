import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { createReport, pendingReports, syncReports, transmitReport } from '../src/offlineQueue.js'
import { unlockVault, vaultExists, vaultCount, queueFieldReport, syncFieldReports, prepareFieldSnapshot, openFieldSnapshot, forgetFieldSnapshot } from '../src/fieldVault.js'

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
  await assert.rejects(transmitReport(s.client,item,()=>false),/The account changed/)
  const success=server()
  assert.equal((await syncReports(success.client,'legacy',always)).sent,1)
  assert.equal(success.media.size,1)
  assert.equal([...success.objects.values()][0].byteLength,3)
  assert.deepEqual(await pendingReports('legacy'),[])
})

test('Field opt-in encrypts metadata and attachments, isolates accounts and retries safely', async () => {
  const user='field-alice', password='distinct test passphrase'
  assert.equal(await vaultExists(user),false)
  const vault=await unlockVault(user,password)
  assert.equal(await vaultExists(user),true)
  const item=createReport(input(user),[new File(['secret photo bytes'],'secret.jpg',{type:'image/jpeg'})],'Private task')
  online=false
  await queueFieldReport(vault,item)
  assert.equal(await vaultCount(user),1)
  assert.equal(await vaultCount('field-bob'),0)
  const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('avoid-murphy-field-vault');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
  const stored=await new Promise((resolve,reject)=>{const req=db.transaction('reports').objectStore('reports').get(item.id);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
  db.close()
  assert.deepEqual(Object.keys(stored).sort(),['files','id','metadata','user'])
  assert.ok(stored.metadata.ciphertext instanceof ArrayBuffer)
  assert.ok(stored.files[0].ciphertext instanceof ArrayBuffer)
  assert.equal(stored.files[0].ciphertext.byteLength, 'secret photo bytes'.length+16)
  assert.ok(!JSON.stringify(stored).includes('Private task'))
  await assert.rejects(unlockVault(user,'incorrect passphrase'),/passphrase is incorrect/)
  const reopened=await unlockVault(user,password)
  await assert.rejects(queueFieldReport(reopened,createReport(input('another-user'),[],'Other')),/locked for this account/)
  await assert.rejects(queueFieldReport(reopened,item,()=>false),/locked for this account/)
  const s=server();s.failOnce()
  assert.equal((await syncFieldReports(s.client,reopened,always)).sent,0)
  online=true
  assert.equal((await syncFieldReports(s.client,reopened,always)).errors.length,1)
  assert.equal(await vaultCount(user),1)
  assert.equal((await syncFieldReports(s.client,reopened,always)).sent,1)
  assert.equal(await vaultCount(user),0)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,1)
  assert.equal(s.reports.get(item.id).client_created_at,item.payload.client_created_at)
  assert.equal(new TextDecoder().decode([...s.objects.values()][0]),'secret photo bytes')
})

test('Field retains denied reports and never sends another account’s queue', async () => {
  const alice=await unlockVault('denied-alice','test passphrase alice')
  const bob=await unlockVault('denied-bob','test passphrase bob')
  const a=createReport(input(alice.user),[],'Alice task')
  const b=createReport(input(bob.user),[],'Bob task')
  await queueFieldReport(alice,a);await queueFieldReport(bob,b)
  const denied=server();denied.reject()
  online=true
  assert.equal((await syncFieldReports(denied.client,alice,always)).errors.length,1)
  assert.equal(await vaultCount(alice.user),1)
  assert.equal(denied.reports.size,0)
  const valid=server()
  assert.equal((await syncFieldReports(valid.client,bob,always)).sent,1)
  assert.deepEqual([...valid.reports.keys()],[b.id])
  assert.equal(await vaultCount(alice.user),1)
  assert.equal((await syncFieldReports(valid.client,alice,always)).sent,1)
})

test('Field pauses during account change and confirms the same report on retry', async () => {
  const vault=await unlockVault('switch-user','test passphrase switch')
  const item=createReport(input(vault.user),[new File(['video'],'clip.mp4',{type:'video/mp4'})],'Video task')
  await queueFieldReport(vault,item)
  const s=server();let current=true
  const original=s.client.storage.from
  s.client.storage.from=(...args)=>{const bucket=original(...args);return {...bucket,async upload(...uploadArgs){const result=await bucket.upload(...uploadArgs);current=false;return result}}}
  assert.equal((await syncFieldReports(s.client,vault,()=>current)).sent,0)
  assert.equal(await vaultCount(vault.user),1)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,0)
  s.client.storage.from=original;current=true
  assert.equal((await syncFieldReports(s.client,vault,()=>current)).sent,1)
  assert.equal(await vaultCount(vault.user),0)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,1);assert.equal(s.media.size,1)
  assert.equal([...s.media.values()][0].media_type,'video')
})

test('Field concurrent synchronization does not send duplicate reports or attachments', async () => {
  const vault=await unlockVault('parallel-user','test passphrase parallel')
  const item=createReport(input(vault.user),[new File(['picture'],'photo.jpg',{type:'image/jpeg'}),new File(['video'],'video.mp4',{type:'video/mp4'})],'Multiple attachments')
  await queueFieldReport(vault,item);await queueFieldReport(vault,item)
  assert.equal(await vaultCount(vault.user),1)
  const s=server()
  const result=await Promise.all([syncFieldReports(s.client,vault,always),syncFieldReports(s.client,vault,always)])
  assert.equal(result.reduce((sum,r)=>sum+r.sent,0),1)
  assert.equal(s.reports.size,1);assert.equal(s.objects.size,2);assert.equal(s.media.size,2)
  assert.equal(await vaultCount(vault.user),0)
})

test('Prepared project reopens without network, filters resource tasks, expires and preserves queued reports', async () => {
  const user='restart-resource', email='restart@example.test', password='restart passphrase safe', now=Date.now()
  const vault=await unlockVault(user,password)
  const project={id:'p',name:'Private project',owner_user_id:'pm',finance:12345}
  const data={tasks:[{id:'summary',project_id:'p',project_task_uid:1,active:true,is_summary:true,name:'Summary'},{id:'mine',project_id:'p',project_task_uid:2,parent_task_uid:1,active:true,name:'My task',cost:9000},{id:'other',project_id:'p',project_task_uid:3,parent_task_uid:1,active:true,name:'Other task'}],resources:[{id:'r',project_id:'p',name:'Mine',auth_user_id:user,access_enabled:true},{id:'x',project_id:'p',name:'Other',auth_user_id:'other',access_enabled:true}],links:[{task_id:'mine',resource_id:'r'},{task_id:'other',resource_id:'x'}],reports:[{comment:'Private history'}]}
  await assert.rejects(prepareFieldSnapshot(vault,email,project,data,'observer'),/Could not prepare/)
  await assert.rejects(prepareFieldSnapshot(vault,email,project,data,'pm'),/Project access is required/)
  await prepareFieldSnapshot(vault,email,project,data,'resource',always,now)
  online=false
  await assert.rejects(openFieldSnapshot('unknown@example.test',password,now),/No offline project is prepared/)
  await assert.rejects(openFieldSnapshot(email,'incorrect passphrase',now),/passphrase is incorrect/)
  const reopened=await openFieldSnapshot(email.toUpperCase(),password,now)
  assert.deepEqual(reopened.snapshot.tasks.map(t=>t.id),['summary','mine'])
  assert.deepEqual(reopened.snapshot.resources.map(r=>r.id),['r'])
  assert.ok(!JSON.stringify(reopened.snapshot).includes('Private history'))
  assert.ok(!JSON.stringify(reopened.snapshot).includes('9000'))
  const item=createReport(input(user),[new File(['offline evidence'],'proof.jpg',{type:'image/jpeg'})],'Offline task')
  await queueFieldReport(reopened.vault,item)
  await assert.rejects(openFieldSnapshot(email,password,now+7*86400000),/Offline access has expired/)
  await forgetFieldSnapshot(email,user)
  assert.equal(await vaultCount(user),1)
  await assert.rejects(openFieldSnapshot(email,password,now),/No offline project is prepared/)
  online=true
  const s=server()
  assert.equal((await syncFieldReports(s.client,vault,always)).sent,1)
})
