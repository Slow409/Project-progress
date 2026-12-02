// Only explicitly queued reports and explicitly prepared field snapshots are stored. No session cache.
import { transmitReport } from './offlineQueue.js'

const DB = 'avoid-murphy-field-vault'
const encode = value => new TextEncoder().encode(value)
const decode = value => new TextDecoder().decode(value)
const random = length => crypto.getRandomValues(new Uint8Array(length))
let opening
function database() {
  if (!opening) opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 2)
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) {
        request.result.createObjectStore('accounts', { keyPath: 'user' })
        request.result.createObjectStore('reports', { keyPath: 'id' }).createIndex('user', 'user')
      }
      if (event.oldVersion < 2) request.result.createObjectStore('snapshots', { keyPath: 'locator' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { opening = null; reject(request.error) }
  })
  return opening
}
async function transaction(store, mode, action) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode)
    const request = action(tx.objectStore(store))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error || new Error('Lokaler Speicher konnte nicht gespeichert werden.'))
    tx.onerror = () => reject(tx.error)
  })
}
async function derive(password, salt) {
  const base = await crypto.subtle.importKey('raw', encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'}, base, {name:'AES-GCM',length:256}, false, ['encrypt','decrypt'])
}
async function seal(key, value, context) {
  const iv = random(12)
  return {iv, ciphertext:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode(context)}, key, value)}
}
function unseal(key, value, context) {
  return crypto.subtle.decrypt({name:'AES-GCM',iv:value.iv,additionalData:encode(context)}, key, value.ciphertext)
}
export async function vaultExists(user) {
  return Boolean(await transaction('accounts','readonly',store=>store.get(user)))
}
export async function unlockVault(user, password) {
  if (!user || password.length < 12) throw new Error('Bitte eine Offline-Passphrase mit mindestens 12 Zeichen verwenden.')
  let account = await transaction('accounts','readonly',store=>store.get(user))
  if (!account) {
    const salt = random(16), key = await derive(password,salt)
    account = {user,salt,proof:await seal(key,encode('Field vault v1'),user)}
    try { await transaction('accounts','readwrite',store=>store.add(account)); return {user,key} }
    catch { account = await transaction('accounts','readonly',store=>store.get(user)); if (!account) throw new Error('Offline-Speicher konnte nicht eingerichtet werden.') }
  }
  const key = await derive(password,account.salt)
  try { if (decode(await unseal(key,account.proof,user)) !== 'Field vault v1') throw new Error() }
  catch { throw new Error('Offline-Passphrase ist falsch oder der Speicher ist beschädigt.') }
  return {user,key}
}
export async function vaultCount(user) {
  return transaction('reports','readonly',store=>store.index('user').count(user))
}
const snapshotLifetime = 7 * 24 * 60 * 60 * 1000
async function snapshotLocator(email) {
  const hash = await crypto.subtle.digest('SHA-256',encode(email.trim().toLowerCase()))
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
}
const pick = (row, fields) => Object.fromEntries(fields.map(field=>[field,row[field]]))
export async function prepareFieldSnapshot(vault, email, project, data, role, stillCurrent = () => true, now = Date.now()) {
  if (!vault || !email || !project?.id || !['pm','resource'].includes(role) || !stillCurrent()) throw new Error('Offline-Projekt kann nicht vorbereitet werden.')
  const owner = role === 'pm' && project.owner_user_id === vault.user
  if (role === 'pm' && !owner) throw new Error('Projektberechtigung fehlt.')
  const resources = data.resources.filter(r=>r.project_id===project.id && (owner || (r.auth_user_id===vault.user && r.access_enabled)))
  const resourceIds = new Set(resources.map(r=>r.id))
  const available = data.tasks.filter(t=>t.project_id===project.id && t.active)
  const byUid = new Map(available.map(t=>[t.project_task_uid,t]))
  const links = data.links.filter(l=>resourceIds.has(l.resource_id))
  const linked = new Set(links.map(l=>l.task_id))
  const included = new Set(available.filter(t=>!t.is_summary && linked.has(t.id)).map(t=>t.id))
  for (const t of available) if (included.has(t.id)) {
    let parent=byUid.get(t.parent_task_uid)
    while (parent && !included.has(parent.id)) { included.add(parent.id); parent=byUid.get(parent.parent_task_uid) }
  }
  const tasks=available.filter(t=>included.has(t.id)).map(t=>pick(t,['id','project_id','project_task_uid','parent_task_uid','wbs','name','active','is_summary','plan_start','plan_finish']))
  if (!tasks.length) throw new Error('Keine freigegebenen Aufgaben für Offline-Erfassung vorhanden.')
  const snapshot={user:vault.user,project:pick(project,['id','name']),role,preparedAt:now,expiresAt:now+snapshotLifetime,tasks,resources:resources.map(r=>pick(r,['id','name','auth_user_id','access_enabled'])),links:links.filter(l=>included.has(l.task_id)).map(l=>pick(l,['task_id','resource_id']))}
  const locator=await snapshotLocator(email)
  const encrypted=await seal(vault.key,encode(JSON.stringify(snapshot)),`snapshot:${locator}:${vault.user}`)
  if (!stillCurrent()) throw new Error('Anmeldung oder Projekt gewechselt.')
  await transaction('snapshots','readwrite',store=>store.put({locator,user:vault.user,encrypted}))
  // Read back and decrypt before confirming. A successful unlock alone cannot prove preparation.
  const stored=await transaction('snapshots','readonly',store=>store.get(locator))
  const verified=stored?.user===vault.user && JSON.parse(decode(await unseal(vault.key,stored.encrypted,`snapshot:${locator}:${vault.user}`)))
  if (!verified || verified.project.id!==project.id || verified.preparedAt!==now || !stillCurrent()) throw new Error('Offline-Projekt konnte nicht bestätigt werden.')
  return snapshot
}
export async function openFieldSnapshot(email,password,now=Date.now()) {
  const locator=await snapshotLocator(email)
  const record=await transaction('snapshots','readonly',store=>store.get(locator))
  if (!record || !await vaultExists(record.user)) throw new Error('Kein vorbereitetes Offline-Projekt für dieses Konto. Bitte einmal online anmelden, Projekt wählen und Offline-Speicher aktivieren oder entsperren, bis „Offline-Start bereit“ erscheint.')
  const vault=await unlockVault(record.user,password)
  const snapshot=JSON.parse(decode(await unseal(vault.key,record.encrypted,`snapshot:${locator}:${vault.user}`)))
  if (snapshot.user!==vault.user || !['pm','resource'].includes(snapshot.role) || now<snapshot.preparedAt || now>=snapshot.expiresAt) throw new Error('Offline-Freigabe abgelaufen. Bitte online neu vorbereiten. Gesicherte Meldungen bleiben erhalten.')
  return {vault,snapshot}
}
export async function forgetFieldSnapshot(email,user) {
  const locator=await snapshotLocator(email)
  const record=await transaction('snapshots','readonly',store=>store.get(locator))
  if (record?.user===user) await transaction('snapshots','readwrite',store=>store.delete(locator))
}
export async function queueFieldReport(vault, item, stillCurrent = () => true) {
  if (!vault || vault.user !== item.user || item.payload.author_user_id !== vault.user || !stillCurrent()) throw new Error('Offline-Speicher nicht für dieses Konto geöffnet.')
  const {user,key} = vault
  const context = `${user}:${item.id}`
  const metadata = {id:item.id,user,taskName:item.taskName,payload:item.payload,files:item.files.map(({id,name,file,type})=>({id,name,type:type || file?.type}))}
  // Encrypt each attachment independently to avoid base64 expansion.
  const files = []
  for (const attachment of item.files) {
    const bytes = attachment.bytes ?? await attachment.file?.arrayBuffer()
    if (!bytes?.byteLength) throw new Error('Ein Beleg konnte nicht gelesen werden.')
    files.push(await seal(key,bytes,`${context}:${attachment.id}`))
  }
  const record = {id:item.id,user,metadata:await seal(key,encode(JSON.stringify(metadata)),context),files}
  if (!stillCurrent()) throw new Error('Anmeldung gewechselt. Meldung nicht lokal gespeichert.')
  await transaction('reports','readwrite',store=>store.put(record))
}
async function readItem(vault, record) {
  const context = `${vault.user}:${record.id}`
  const item = JSON.parse(decode(await unseal(vault.key,record.metadata,context)))
  if (item.user !== vault.user || item.id !== record.id || item.payload.author_user_id !== vault.user) throw new Error('Ungültiger lokaler Meldungsdatensatz.')
  item.files = await Promise.all(item.files.map(async (file,i)=>({...file,bytes:await unseal(vault.key,record.files[i],`${context}:${file.id}`)})))
  return item
}
let syncing = false
export async function syncFieldReports(client, vault, stillCurrent = () => true) {
  if (!vault || syncing || !navigator.onLine || !stillCurrent()) return {sent:0,errors:[]}
  syncing=true
  const run = async () => {
    let sent=0; const errors=[]
    const records=await transaction('reports','readonly',store=>store.index('user').getAll(vault.user))
    for (const record of records) {
      if (!stillCurrent() || !navigator.onLine) break
      try {
        const item=await readItem(vault,record)
        await transmitReport(client,item,stillCurrent)
        if (!stillCurrent()) break
        await transaction('reports','readwrite',store=>store.delete(record.id))
        sent++
      } catch(error) { errors.push(error.message || 'Meldung nicht vollständig übertragen.') }
    }
    return {sent,errors}
  }
  try { return navigator.locks ? await navigator.locks.request(`avoid-murphy-field-${vault.user}`, {ifAvailable:true}, lock=>lock ? run() : {sent:0,errors:[]}) : await run() }
  finally { syncing=false }
}
