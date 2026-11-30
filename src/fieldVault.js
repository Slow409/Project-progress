// Only explicitly queued, unconfirmed reports are stored. No session or project cache.
import { transmitReport } from './offlineQueue.js'

const DB = 'avoid-murphy-field-vault'
const encode = value => new TextEncoder().encode(value)
const decode = value => new TextDecoder().decode(value)
const random = length => crypto.getRandomValues(new Uint8Array(length))
let opening
function database() {
  if (!opening) opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('accounts', { keyPath: 'user' })
      request.result.createObjectStore('reports', { keyPath: 'id' }).createIndex('user', 'user')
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
