import { tr } from './locale.js'
// New reports exist only in memory until server confirmation. The legacy IndexedDB
// outbox is read solely for a one-time manual recovery of already stored reports.
const DATABASE = 'project-progress-outbox'
let opening
function database() {
  if (opening) return opening
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE)
    let missing = false
    request.onupgradeneeded = () => { missing = true; request.transaction.abort() }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { opening = null; if (missing) resolve(null); else reject(request.error) }
  })
  return opening
}
async function transaction(mode, operation) {
  const db = await database()
  if (!db) return []
  if (!db.objectStoreNames.contains('reports')) return []
  return new Promise((resolve, reject) => {
    const tx = db.transaction('reports', mode)
    const request = operation(tx.objectStore('reports'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error || new Error(tr("Could not read reports from the previous version")))
    tx.onerror = () => reject(tx.error)
  })
}
export function createReport(payload, files, taskName) {
  const id = crypto.randomUUID()
  return { id, user: payload.author_user_id, taskName, payload: { ...payload, id, client_update_id: id, client_created_at: new Date().toISOString() }, files: files.map(file => ({id: crypto.randomUUID(), name: file.name, file})) }
}
export async function pendingReports(user) {
  if (!globalThis.indexedDB) return []
  const items = await transaction('readonly', store => store.index('user').getAll(user))
  return items.sort((a,b) => a.payload.client_created_at.localeCompare(b.payload.client_created_at))
}
const checked = result => { if (result.error) throw result.error; return result.data }
const duplicate = error => String(error?.statusCode ?? error?.status) === '409' || error?.code === '23505' || /already exists|duplicate/i.test(error?.message || '')

export async function transmitReport(client, item, stillCurrent = () => true) {
  const guard = () => { if (!stillCurrent()) throw new Error(tr("The account changed. Upload paused.")) }
  guard()
  const existing = checked(await client.from('progress_updates').select('id').eq('id', item.id).maybeSingle())
  guard()
  if (!existing) {
    const result = await client.from('progress_updates').insert(item.payload)
    if (result.error && !duplicate(result.error)) throw result.error
    // Confirm the exact row is visible under current server permissions.
    guard()
    checked(await client.from('progress_updates').select('id').eq('id', item.id).single())
  }
  for (const {id, file, name, bytes, type} of item.files) {
    guard()
    const done = checked(await client.from('media').select('id').eq('id', id).maybeSingle())
    if (done) continue
    const p = item.payload
    const extension = (name || file?.name || 'bin').split('.').pop().replace(/[^a-z0-9]/gi,'').slice(0,10)
    const path = `${p.project_id}/${p.task_id}/${item.id}/${id}.${extension}`
    guard()
    const body = bytes ?? await file?.arrayBuffer()
    const contentType = type || file?.type
    if (!body?.byteLength || !contentType) throw new Error(`${tr("Attachment ")}${name || id}${tr(": file data is unreadable. Upload incomplete.")}`)
    guard()
    const upload = await client.storage.from('task-media').upload(path, body, { contentType, upsert: false })
    if (upload.error && !duplicate(upload.error)) throw new Error(`${tr("Attachment ")}${name || id}: ${upload.error.message}`)
    guard()
    const result = await client.from('media').insert({ id, progress_update_id: item.id, project_id: p.project_id, task_id: p.task_id, resource_id: p.resource_id, author_user_id: p.author_user_id, storage_path: path, media_type: contentType.startsWith('video/') ? 'video' : 'photo', captured_at: p.client_created_at })
    if (result.error && !duplicate(result.error)) throw result.error
    guard()
    checked(await client.from('media').select('id').eq('id', id).single())
  }
}

let running = false
export async function syncReports(client, user, stillCurrent) {
  if (running || !navigator.onLine) return { sent: 0, errors: [] }
  running = true
  const run = async () => {
    let sent = 0
    const errors = []
    for (const item of await pendingReports(user)) {
      if (!stillCurrent() || !navigator.onLine) break
      try {
        await transmitReport(client, item, stillCurrent)
        await transaction('readwrite', store => store.delete(item.id))
        sent++
      } catch (error) { errors.push(`${item.taskName}: ${error.message || tr("Upload failed")}`) }
    }
      return { sent, errors }
  }
  try {
    return navigator.locks ? await navigator.locks.request('project-progress-outbox', { ifAvailable: true }, lock => lock ? run() : {sent:0,errors:[]}) : await run()
  } finally { running = false }
}
