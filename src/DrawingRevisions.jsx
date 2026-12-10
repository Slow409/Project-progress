import { useEffect, useRef, useState } from 'react'
import { supabase } from './lib/supabase.js'
import { getIntlLocale, tr } from './locale.js'

const bucket = 'project-drawings'
const maxBytes = 20 * 1024 * 1024

async function loadRevisions(projectId) {
  const drawings = []
  const pageSize = 250
  let before
  for (;;) {
    let query = supabase.from('drawing_revisions').select('*').eq('project_id', projectId)
      .order('id', { ascending: false }).limit(pageSize)
    if (before) query = query.lt('id', before)
    const { data, error } = await query
    if (error) throw error
    drawings.push(...data)
    if (data.length < pageSize) return drawings
    before = data.at(-1).id
  }
}

export default function DrawingRevisions({ projectId, tasks, owner, online }) {
  const [rows, setRows] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [generation, setGeneration] = useState(0)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState(null)
  const pending = useRef(null)

  useEffect(() => {
    if (!online) return
    let cancelled = false
    loadRevisions(projectId).then(data => {
      if (!cancelled) { setRows(data); setLoading(false) }
    }, problem => {
      if (!cancelled) { setError(problem.message); setLoading(false) }
    })
    return () => { cancelled = true }
  }, [projectId, generation, online])

  function refresh() {
    setError('')
    setLoading(true)
    setGeneration(value => value + 1)
  }

  async function release(event) {
    event.preventDefault()
    if (busy || !online) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const file = fields.get('pdf')
    const signature = file.size ? await file.slice(0, 5).text() : ''
    if (signature !== '%PDF-' || file.size > maxBytes) {
      setError(tr('Choose a PDF up to 20 MB.'))
      return
    }
    const task = String(fields.get('task'))
    const number = String(fields.get('number')).trim().toUpperCase()
    const revision = String(fields.get('revision')).trim().toUpperCase()
    const title = String(fields.get('title')).trim()
    const note = String(fields.get('note')).trim()
    if (![task, number, revision, title, note].every(Boolean)) {
      setError(tr('Complete all drawing fields.'))
      return
    }
    if (rows.some(row => row.drawing_number === number && row.task_id !== task)) {
      setError(tr('This drawing number is already linked to a different task.'))
      return
    }
    if (rows.some(row => row.drawing_number === number && row.revision === revision)) {
      setError(tr('This drawing revision is already released.'))
      return
    }
    const key = JSON.stringify([task, number, revision, file.name, file.size, file.lastModified])
    if (pending.current?.key !== key) pending.current = { key, path: `${projectId}/${task}/${crypto.randomUUID()}.pdf` }
    const request = pending.current
    setBusy(true)
    setError('')
    try {
      if (!request.uploaded) {
        const { error: uploadError } = await supabase.storage.from(bucket).upload(request.path, file, { contentType: 'application/pdf' })
        if (uploadError) throw uploadError
        request.uploaded = true
      }
      const { error: releaseError } = await supabase.rpc('release_drawing_revision', {
        p_project: projectId, p_task: task, p_number: number, p_title: title,
        p_revision: revision, p_note: note, p_path: request.path,
      })
      if (releaseError) throw releaseError
      pending.current = null
      setDraft(null)
      refresh()
    } catch (problem) {
      setError(problem.message)
    } finally {
      setBusy(false)
    }
  }

  async function openPdf(row, current) {
    setBusy(true)
    setError('')
    try {
      if (current) {
        const { data: latest, error: checkError } = await supabase.from('drawing_revisions')
          .select('id').eq('project_id', projectId).eq('drawing_number', row.drawing_number)
          .order('id', { ascending: false }).limit(1).maybeSingle()
        if (checkError) throw checkError
        if (latest?.id !== row.id) {
          refresh()
          setError(tr('The drawing changed. Choose the current revision from the refreshed list.'))
          return
        }
      }
      const { data, error: downloadError } = await supabase.storage.from(bucket).download(row.storage_path)
      if (downloadError) throw downloadError
      const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `${row.drawing_number}-${row.revision}.pdf`.replace(/[\\/]/g, '-')
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (problem) {
      setError(problem.message)
    } finally {
      setBusy(false)
    }
  }

  const groups = new Map()
  for (const row of rows) {
    if (!groups.has(row.drawing_number)) groups.set(row.drawing_number, [])
    groups.get(row.drawing_number).push(row)
  }
  const taskNames = new Map(tasks.map(task => [task.id, task.name]))
  const query = search.trim().toLocaleLowerCase(getIntlLocale())
  const showRevision = (row, current) => <div className="history" key={row.id}>
    <strong>{tr('Revision')} {row.revision} · {tr(current ? (!online || loading ? 'Release not verified' : 'Current release') : 'Superseded')}</strong>
    <p>{new Date(row.released_at).toLocaleString(getIntlLocale())} · {row.change_note}</p>
    <button type="button" disabled={!online || busy || loading} onClick={() => void openPdf(row, current)}>{tr(current ? 'Download current PDF' : 'Download superseded PDF')}</button>
  </div>

  return <section className="panel" aria-labelledby="drawing-revisions-title">
    <h2 id="drawing-revisions-title">{tr('Drawing revisions')}</h2>
    {!online && <p role="status">{tr('Go online to check the current drawing revision.')}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="actions">
      <label>{tr('Search drawings')} <input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <button type="button" disabled={!online || busy || loading} onClick={refresh}>{tr('Refresh')}</button>
      {owner && <button type="button" disabled={!online || busy || loading} onClick={() => setDraft({})}>{tr('New drawing')}</button>}
    </div>
    {draft && <form key={draft.drawing_number ?? 'new'} onSubmit={release} className="task">
      <h3>{tr('Release drawing revision')}</h3>
      <p>{tr('A release supersedes the previous revision of this drawing.')}</p>
      <fieldset disabled={!online || busy || loading}>
        <label>{tr('Task')} <select name="task" defaultValue={draft.task_id ?? ''} required>
          <option value="">{tr('Select a task')}</option>
          {tasks.filter(task => task.active !== false && !task.is_summary).map(task => <option key={task.id} value={task.id}>{task.name}</option>)}
        </select></label>
        <label>{tr('Drawing number')} <input name="number" defaultValue={draft.drawing_number} maxLength="80" required /></label>
        <label>{tr('Drawing title')} <input name="title" defaultValue={draft.title} maxLength="180" required /></label>
        <label>{tr('Revision')} <input name="revision" maxLength="40" required /></label>
        <label>{tr('Change note')} <textarea name="note" maxLength="1000" required /></label>
        <label>{tr('Drawing PDF')} <input name="pdf" type="file" accept="application/pdf,.pdf" required /></label>
        <button type="submit">{tr('Release revision')}</button>
        <button type="button" onClick={() => setDraft(null)}>{tr('Cancel')}</button>
      </fieldset>
    </form>}
    {online && loading && <p role="status">{tr('Loading drawings…')}</p>}
    {!loading && !error && !groups.size && <p>{tr('No released drawings.')}</p>}
    {[...groups.values()].map(([current, ...history]) => {
      const task = taskNames.get(current.task_id) ?? ''
      if (query && !`${current.drawing_number} ${current.title} ${task}`.toLocaleLowerCase(getIntlLocale()).includes(query)) return null
      return <article className="task" key={current.drawing_number}>
        <h3>{current.drawing_number} · {current.title}</h3>
        {task && <p>{task}</p>}
        {showRevision(current, true)}
        {owner && <button type="button" disabled={!online || busy || loading} onClick={() => setDraft(current)}>{tr('New revision')}</button>}
        {history.length > 0 && <details><summary>{tr('Revision history')}</summary>{history.map(row => showRevision(row, false))}</details>}
      </article>
    })}
  </section>
}
