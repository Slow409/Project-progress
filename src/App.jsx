import { useEffect, useRef, useState } from 'react'

import './App.css'

function getInitialProjectId(projects, savedId) {
  const remembered = projects.find((project) => String(project.id) === savedId)
  if (remembered) return remembered.id
  const imported = [...projects].reverse().find((project) => project.importSource === 'ms-project')
  return imported?.id ?? projects[0]?.id ?? null
}

// MS Project import helpers: kept pure so updates can be checked before saving.
function parseProjectXml(xml, fileName) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('XML with document type or entity declarations is unsupported.')
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('The XML file is damaged or incomplete.')
  const root = doc.documentElement
  if (!root || root.localName !== 'Project' || root.namespaceURI !== 'http://schemas.microsoft.com/project') throw new Error('Select an XML file from Microsoft Project. Export MPP files as XML first.')
  const nodes = (parent, name) => Array.from(parent?.childNodes || []).filter((node) => node.nodeType === 1 && node.localName === name)
  const field = (parent, name) => nodes(parent, name)[0]?.textContent?.trim() || ''
  const group = (name, item) => nodes(nodes(root, name)[0], item)
  const date = (value) => /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''
  const resources = group('Resources', 'Resource').filter((node) => field(node, 'UID') !== '0' && field(node, 'Name') && field(node, 'IsNull') !== '1').map((node) => ({ uid: field(node, 'UID'), name: field(node, 'Name') }))
  const assignments = group('Assignments', 'Assignment').map((node) => ({ taskUid: field(node, 'TaskUID'), resourceUid: field(node, 'ResourceUID'), units: field(node, 'Units'), work: field(node, 'Work') }))
  const seen = new Set()
  const tasks = group('Tasks', 'Task').filter((node) => field(node, 'UID') !== '0' && field(node, 'IsNull') !== '1').map((node) => {
    const uid = field(node, 'UID')
    if (!uid || seen.has(uid)) throw new Error('A task UID is missing or duplicated. Export the plan again from Microsoft Project.')
    seen.add(uid)
    const percent = Number(field(node, 'PercentComplete') || '0')
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('The project plan contains an invalid progress value.')
    return { msProjectUid: uid, text: field(node, 'Name') || `Task ${uid}`, wbs: field(node, 'WBS') || field(node, 'OutlineNumber'), outlineLevel: Number(field(node, 'OutlineLevel')) || 1,
      isSummary: field(node, 'Summary') === '1', isMilestone: field(node, 'Milestone') === '1', planStart: date(field(node, 'Start')), planFinish: date(field(node, 'Finish')), planDuration: field(node, 'Duration'),
      dueDate: date(field(node, 'Finish')), importedProgress: percent, resourceNames: resources.filter((resource) => assignments.some((assignment) => assignment.taskUid === uid && assignment.resourceUid === resource.uid)).map((resource) => resource.name),
      predecessorUids: nodes(node, 'PredecessorLink').map((link) => field(link, 'PredecessorUID')) }
  })
  if (!tasks.length) throw new Error('The file contains no importable tasks.')
  const starts = tasks.map((task) => task.planStart).filter(Boolean).sort()
  const finishes = tasks.map((task) => task.planFinish).filter(Boolean).sort()
  return { name: field(root, 'Title') || field(root, 'Name') || fileName.replace(/\.xml$/i, ''), sourceGuid: field(root, 'GUID').replace(/[{}]/g, '').toLowerCase(), fileName, resources, assignments, tasks,
    startDate: starts[0] || date(field(root, 'StartDate')), endDate: finishes[finishes.length - 1] || date(field(root, 'FinishDate')) }
}

function mergeProjectPlan(plan, existing, projectId, importedAt) {
  if (existing?.sourceGuid && plan.sourceGuid && existing.sourceGuid !== plan.sourceGuid) throw new Error('This plan belongs to a different project. Import it as a new project.')
  const previous = new Map((existing?.tasks || []).filter((task) => task.msProjectUid).map((task) => [task.msProjectUid, task]))
  const incoming = new Set(plan.tasks.map((task) => task.msProjectUid))
  const tasks = plan.tasks.map((task) => {
    const old = previous.get(task.msProjectUid)
    const progress = old ? (old.progress ?? (old.status === 'done' || old.done ? 100 : 0)) : task.importedProgress
    return { ...old, ...task, id: old?.id ?? `${projectId}:ms:${task.msProjectUid}`, priority: old?.priority || 'medium', progress,
      done: old ? old.done : progress === 100, status: old?.status || (progress === 100 ? 'done' : progress === 0 ? 'open' : 'progress'),
      progressHistory: old?.progressHistory || [], removedFromPlan: false }
  })
  // Missing tasks stay available with their reports; manually added tasks also survive.
  for (const old of existing?.tasks || []) {
    if (!old.msProjectUid) tasks.push(old)
    else if (!incoming.has(old.msProjectUid)) tasks.push({ ...old, removedFromPlan: true })
  }
  return { ...existing, id: projectId, name: plan.name, startDate: plan.startDate, endDate: plan.endDate, status: existing?.status || 'planned',
    importSource: 'ms-project', sourceGuid: plan.sourceGuid || existing?.sourceGuid || '', sourceFileName: plan.fileName, importedAt,
    resources: plan.resources, assignments: plan.assignments, tasks }
}
// End MS Project import helpers.

// Visible outline rows; collapsed groups keep their task data untouched.
function visibleProjectRows(tasks, expandedGroups = {}) {
  const rows = []
  const parents = []
  for (const task of tasks) {
    const level = task.removedFromPlan ? 1 : Math.max(1, Number(task.outlineLevel) || 1)
    while (parents.length && parents[parents.length - 1].level >= level) parents.pop()
    const parent = task.removedFromPlan ? null : parents[parents.length - 1] || null
    const row = { task, level, parent, depth: parent ? parent.depth + 1 : 0, hasChildren: false }
    row.expanded = Object.hasOwn(expandedGroups, task.id) ? expandedGroups[task.id] : row.depth === 0
    row.visible = !parent || (parent.visible && parent.expanded)
    if (parent) parent.hasChildren = true
    rows.push(row)
    if (task.isSummary && !task.removedFromPlan) parents.push(row)
  }
  return rows.filter((row) => row.visible)
}

// Evidence files are stored as Blobs; project history keeps only their references.
function validateEvidenceFiles(files) {
  if (files.length > 10) throw new Error('Each report can include up to 10 files.')
  const types = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm', ogv: 'video/ogg', mpeg: 'video/mpeg', mpg: 'video/mpeg', avi: 'video/x-msvideo', '3gp': 'video/3gpp' }
  return files.map((file) => {
    const extension = file.name.split('.').pop().toLowerCase()
    const type = file.type || types[extension] || ''
    if (!Object.values(types).includes(type) || extension === 'svg') throw new Error(`“${file.name}” is not a supported photo or video.`)
    if (file.size === 0) throw new Error(`“${file.name}” is empty.`)
    if (file.size > 100 * 1024 * 1024) throw new Error(`“${file.name}” exceeds 100 MB. Select a smaller file.`)
    return { file, type }
  })
}

function openEvidenceDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('File storage is unavailable in this browser.')); return }
    const request = indexedDB.open('project-progress-evidence', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' })
    request.onerror = () => reject(request.error || new Error('Could not open file storage.'))
    request.onsuccess = () => resolve(request.result)
  })
}

async function evidenceTransaction(mode, action) {
  const database = await openEvidenceDatabase()
  return new Promise((resolve, reject) => {
    let result
    let transaction
    try {
      transaction = database.transaction('files', mode)
      transaction.oncomplete = () => { database.close(); resolve(result) }
      transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Could not save files.')) }
      action(transaction.objectStore('files'), (value) => { result = value })
    } catch (error) {
      if (transaction) transaction.abort()
      database.close()
      reject(error)
    }
  })
}

async function storeEvidenceFiles(records) {
  if (!records.length) return
  await evidenceTransaction('readwrite', (store) => records.forEach((record) => store.put({ id: record.id, blob: record.blob })))
}

async function readEvidenceFile(id) {
  return evidenceTransaction('readonly', (store, setResult) => {
    const request = store.get(id)
    request.onsuccess = () => setResult(request.result?.blob || null)
  })
}

async function removeUncommittedEvidence(ids) {
  if (!ids.length) return
  await evidenceTransaction('readwrite', (store) => ids.forEach((id) => store.delete(id)))
}
// End evidence storage helpers.

function EvidencePickers({ taskName, disabled, onSelect }) {
  const cameraInput = useRef(null)
  const archiveInput = useRef(null)
  return <div style={{ margin: '8px 0 12px' }}>
    <strong>Add photos or videos</strong>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '8px' }}>
      <button type="button" disabled={disabled} aria-label={`Take a photo for ${taskName}`} onClick={() => cameraInput.current?.click()} style={{ minHeight: '48px', fontSize: '16px', padding: '10px 16px' }}>Take a photo</button>
      <button type="button" disabled={disabled} aria-label={`Photo library and files for ${taskName}`} onClick={() => archiveInput.current?.click()} style={{ minHeight: '48px', fontSize: '16px', padding: '10px 16px' }}>Choose from photo library or files</button>
    </div>
    <input ref={cameraInput} type="file" accept="image/*" capture="environment" aria-label={`Camera capture for ${taskName}`} onChange={onSelect} disabled={disabled} hidden />
    <input ref={archiveInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif,image/bmp,image/tiff,video/*,.heic,.heif,.mov,.m4v" multiple aria-label={`File selection for ${taskName}`} onChange={onSelect} disabled={disabled} hidden />
  </div>
}

function EvidenceAttachment({ attachment }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    let objectUrl = ''
    readEvidenceFile(attachment.id).then((blob) => {
      if (cancelled) return
      if (!blob) { setError('File missing from this browser.'); return }
      objectUrl = URL.createObjectURL(blob)
      setUrl(objectUrl)
    }).catch(() => { if (!cancelled) setError('Could not load the file.') })
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [attachment.id])
  return <figure style={{ margin: '8px 0', maxWidth: '320px' }}>
    {url && attachment.type.startsWith('image/') && <img src={url} alt={`Photo: ${attachment.name}`} loading="lazy" onError={() => setError('Preview unavailable. Download the original file.')} style={{ display: 'block', maxWidth: '100%', maxHeight: '200px', objectFit: 'contain' }} />}
    {url && attachment.type.startsWith('video/') && <video src={url} aria-label={`Video: ${attachment.name}`} controls playsInline preload="metadata" onError={() => setError('This video format cannot play here. Download the original file.')} style={{ display: 'block', maxWidth: '100%', maxHeight: '240px' }} />}
    <figcaption style={{ fontSize: '13px', overflowWrap: 'anywhere' }}>{url ? <a href={url} download={attachment.name}>{attachment.name} Download</a> : attachment.name}</figcaption>
    {error && <p role="status" style={{ fontSize: '13px' }}>{error}</p>}
  </figure>
}

function ProgressHistory({ task }) {
  const [showReports, setShowReports] = useState(false)
  const history = task.progressHistory || []
  if (!history.length) {
    return <p style={{ fontSize: '14px', color: '#555' }}>No dated progress reports yet. Set the slider and tap “Report progress”.</p>
  }
  const firstTime = new Date(history[0].recordedAt).getTime()
  const lastTime = new Date(history[history.length - 1].recordedAt).getTime()
  const x = (entry) => lastTime === firstTime ? 316 : 52 + (new Date(entry.recordedAt).getTime() - firstTime) / (lastTime - firstTime) * 528
  const y = (entry) => 174 - entry.progress * 1.5
  const dateLabel = (entry) => new Date(entry.recordedAt).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return (
    <section aria-label={`Progress history for ${task.text}`} style={{ marginTop: '16px', borderTop: '1px solid #ddd', paddingTop: '12px' }}>
      <h3 style={{ margin: '0 0 8px', fontSize: '17px' }}>Progress history</h3>
      <p style={{ fontSize: '14px', margin: '0 0 8px' }}>Last reported: {history[history.length - 1].progress} % · <time dateTime={history[history.length - 1].recordedAt}>{dateLabel(history[history.length - 1])}</time></p>
      <svg viewBox="0 0 620 230" role="img" aria-label={`Progress by date for ${task.text}: ${history.length} Reports`} style={{ width: '100%', maxWidth: '720px', display: 'block', background: '#f8fafc', borderRadius: '8px' }}>
        {[0, 25, 50, 75, 100].map((value) => <g key={value}>
          <line x1="52" x2="580" y1={174 - value * 1.5} y2={174 - value * 1.5} stroke="#cbd5e1" />
          <text x="44" y={179 - value * 1.5} textAnchor="end" fontSize="13" fill="#334155">{value} %</text>
        </g>)}
        <text x="52" y="15" fontSize="12" fill="#334155">Progress (%)</text>
        <polyline points={history.map((entry) => `${x(entry)},${y(entry)}`).join(' ')} fill="none" stroke="#15803d" strokeWidth="3" />
        {history.map((entry, index) => <circle key={index} cx={x(entry)} cy={y(entry)} r="4" fill="#15803d"><title>{dateLabel(entry)}: {entry.progress} %</title></circle>)}
        <text x={history.length === 1 ? '316' : '52'} y="198" textAnchor={history.length === 1 ? 'middle' : 'start'} fontSize="12" fill="#334155">{dateLabel(history[0])}</text>
        {history.length > 1 && <text x="580" y="215" textAnchor="end" fontSize="12" fill="#334155">{dateLabel(history[history.length - 1])}</text>}
        <text x="580" y="228" textAnchor="end" fontSize="11" fill="#475569">Date / time</text>
      </svg>
      <details onToggle={(event) => setShowReports(event.currentTarget.open)} style={{ marginTop: '8px' }}>
        <summary style={{ cursor: 'pointer', padding: '8px 0' }}>Show reports ({history.length})</summary>
        {showReports && <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '14px' }}>
            <thead><tr><th scope="col">Date / time</th><th scope="col">Progress</th><th scope="col">Comment / attachments</th></tr></thead>
            <tbody>{history.map((entry, index) => <tr key={index}><td style={{ padding: '6px 8px 6px 0' }}><time dateTime={entry.recordedAt}>{dateLabel(entry)}</time></td><td style={{ padding: '6px 12px 6px 0', verticalAlign: 'top' }}>{entry.progress} %</td><td style={{ minWidth: '180px', verticalAlign: 'top', padding: '6px 0' }}>
              {entry.comment && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '0 0 8px' }}>{entry.comment}</p>}
              {(entry.attachments || []).map((attachment) => <EvidenceAttachment key={attachment.id} attachment={attachment} />)}
              {!entry.comment && !(entry.attachments || []).length && <span>–</span>}
            </td></tr>)}</tbody>
          </table>
        </div>}
      </details>
    </section>
  )
}

function App() {

  const [projects, setProjects] = useState(() => {

    const saved = localStorage.getItem('projects')

    if (saved) {

      try {

        return JSON.parse(saved)

      } catch {

        return []

      }

    }

    return [

      {

        id: 1,

        name: 'My first project',

        startDate: '',

        endDate: '',

        status: 'planned',

        tasks: [],

      },

    ]

  })

  const [selectedProjectId, setSelectedProjectId] = useState(() => {
    let savedId = null
    try { savedId = localStorage.getItem('project-progress-selected-project') } catch { /* Use the available project list. */ }
    return getInitialProjectId(projects, savedId)
  })

  useEffect(() => {
    try {
      if (selectedProjectId === null) localStorage.removeItem('project-progress-selected-project')
      else localStorage.setItem('project-progress-selected-project', String(selectedProjectId))
    } catch (error) {
      console.warn('Could not save the selected project.', error)
    }
  }, [selectedProjectId])

  const projectsRef = useRef(projects)
  const [evidenceDrafts, setEvidenceDrafts] = useState({})
  const [reportErrors, setReportErrors] = useState({})
  const [savingReport, setSavingReport] = useState('')
  const [expandedGroups, setExpandedGroups] = useState({})
  const [progressDrafts, setProgressDrafts] = useState({})
  const [importPreview, setImportPreview] = useState(null)
  const [importTarget, setImportTarget] = useState('new')
  const [importError, setImportError] = useState('')
  const [importNotice, setImportNotice] = useState('')
  const [importBusy, setImportBusy] = useState(false)

  const [newProjectName, setNewProjectName] = useState('')

  const [newTask, setNewTask] = useState('')

  const [newDueDate, setNewDueDate] = useState('')

  const [newPriority, setNewPriority] = useState('medium')

  const [editingTaskId, setEditingTaskId] = useState(null)

  const [editText, setEditText] = useState('')

  const [editDueDate, setEditDueDate] = useState('')

  const [editPriority, setEditPriority] = useState('medium')

  useEffect(() => {

    projectsRef.current = projects
    localStorage.setItem('projects', JSON.stringify(projects))

  }, [projects])

  const selectedProject = projects.find(

    (project) => project.id === selectedProjectId

  )

  const getTaskProgress = (task) => {
    if (typeof task.progress === 'number' && Number.isFinite(task.progress)) {
      return Math.max(0, Math.min(100, task.progress))
    }
    return task.status === 'done' || task.done ? 100 : 0
  }

  const getTaskStatus = (task) => {
    if (typeof task.progress !== 'number') {
      return task.status || (task.done ? 'done' : 'open')
    }
    const percent = getTaskProgress(task)
    return percent === 100 ? 'done' : percent === 0 ? 'open' : 'progress'
  }

  const getTaskPriority = (task) =>

    task.priority || 'medium'

  const getProjectStatus = (project) =>

    project.status || 'planned'

  const formatDate = (date) => {

    if (!date) return 'Not set'

    return new Date(`${date}T00:00:00`).toLocaleDateString(

      'en-GB'

    )

  }

  const priorityLabel = (priority) => {

    if (priority === 'high') return 'High'

    if (priority === 'low') return 'Low'

    return 'Medium'

  }

  const projectStatusLabel = (status) => {

    if (status === 'progress') return 'In progress'

    if (status === 'done') return 'Completed'

    return 'Planned'

  }

  const isOverdue = (task) => {

    if (!task.dueDate || getTaskStatus(task) === 'done') {

      return false

    }

    const today = new Date()

    today.setHours(0, 0, 0, 0)

    const due = new Date(`${task.dueDate}T00:00:00`)

    return due < today

  }

  const addProject = () => {

    const name = newProjectName.trim()

    if (!name) return

    const newProject = {

      id: Date.now(),

      name,

      startDate: '',

      endDate: '',

      status: 'planned',

      tasks: [],

    }

    setProjects((current) => [...current, newProject])

    setSelectedProjectId(newProject.id)

    setNewProjectName('')

  }

  const deleteProject = (projectId) => {

    const remaining = projects.filter(

      (project) => project.id !== projectId

    )

    setProjects(remaining)

    if (selectedProjectId === projectId) {

      setSelectedProjectId(remaining[0]?.id ?? null)

    }

  }

  const updateProjectField = (field, value) => {

    setProjects((current) =>

      current.map((project) =>

        project.id === selectedProjectId

          ? { ...project, [field]: value }

          : project

      )

    )

  }

  const addTask = () => {

    const text = newTask.trim()

    if (!text || !selectedProject) return

    setProjects((current) =>

      current.map((project) =>

        project.id === selectedProjectId

          ? {

              ...project,

              tasks: [

                ...project.tasks,

                {

                  id: Date.now(),

                  text,

                  done: false,

                  status: 'open',

                  progress: 0,

                  priority: newPriority,

                  dueDate: newDueDate,

                },

              ],

            }

          : project

      )

    )

    setNewTask('')

    setNewDueDate('')

    setNewPriority('medium')

  }

  const setTaskProgressDraft = (taskId, value) => {
    const progress = Math.max(0, Math.min(100, Number(value)))
    if (!Number.isFinite(progress)) return
    setProgressDrafts((current) => ({ ...current, [`${selectedProjectId}:${taskId}`]: progress }))
  }

  const updateEvidenceDraft = (taskId, changes) => {
    const key = `${selectedProjectId}:${taskId}`
    setEvidenceDrafts((current) => ({ ...current, [key]: { comment: '', files: [], ...current[key], ...changes } }))
    setReportErrors((current) => ({ ...current, [key]: '' }))
  }

  const chooseEvidenceFiles = (taskId, event) => {
    const selected = Array.from(event.target.files || [])
    event.target.value = ''
    const key = `${selectedProjectId}:${taskId}`
    const combined = [...(evidenceDrafts[key]?.files || []), ...selected]
    try {
      validateEvidenceFiles(combined)
      updateEvidenceDraft(taskId, { files: combined })
    } catch (error) {
      setReportErrors((current) => ({ ...current, [key]: error.message }))
    }
  }

  const reportTaskProgress = async (task) => {
    if (savingReport) return
    const projectId = selectedProjectId
    const key = `${projectId}:${task.id}`
    const progress = progressDrafts[key] ?? getTaskProgress(task)
    const draft = evidenceDrafts[key] || { comment: '', files: [] }
    const comment = draft.comment.trim()
    if ((task.progressHistory || []).length && progress === getTaskProgress(task) && !comment && !draft.files.length) return
    const records = []
    setSavingReport(key)
    setReportErrors((current) => ({ ...current, [key]: '' }))
    try {
      for (const { file, type } of validateEvidenceFiles(draft.files)) {
        records.push({ id: crypto.randomUUID(), name: file.name, type, size: file.size, blob: new Blob([file], { type }) })
      }
      await storeEvidenceFiles(records)
      const current = projectsRef.current
      if (!current.some((project) => project.id === projectId && project.tasks.some((item) => item.id === task.id))) throw new Error('This task is no longer available.')
      const recordedAt = new Date().toISOString()
      const attachments = records.map(({ id, name, type, size }) => ({ id, name, type, size }))
      const next = current.map((project) => project.id === projectId
        ? { ...project, tasks: project.tasks.map((item) => item.id === task.id
            ? { ...item, progress, done: progress === 100, status: progress === 100 ? 'done' : progress === 0 ? 'open' : 'progress',
                progressHistory: [...(item.progressHistory || []), { progress, recordedAt, comment, attachments }] }
            : item) }
        : project)
      localStorage.setItem('projects', JSON.stringify(next))
      projectsRef.current = next
      setProjects(next)
      setProgressDrafts((current) => { const next = { ...current }; delete next[key]; return next })
      setEvidenceDrafts((current) => { const next = { ...current }; delete next[key]; return next })
    } catch (error) {
      try { await removeUncommittedEvidence(records.map((record) => record.id)) } catch { /* Keep unreferenced files if cleanup fails. */ }
      setReportErrors((current) => ({ ...current, [key]: `Could not save: ${error.message || 'Browser storage is unavailable or full.'} Your draft is still available.` }))
    } finally {
      setSavingReport('')
    }
  }

  const changeTaskPriority = (taskId, priority) => {

    setProjects((current) =>

      current.map((project) =>

        project.id === selectedProjectId

          ? {

              ...project,

              tasks: project.tasks.map((task) =>

                task.id === taskId

                  ? { ...task, priority }

                  : task

              ),

            }

          : project

      )

    )

  }

  const startEditingTask = (task) => {

    setEditingTaskId(task.id)

    setEditText(task.text)

    setEditDueDate(task.dueDate || '')

    setEditPriority(getTaskPriority(task))

  }

  const cancelEditingTask = () => {

    setEditingTaskId(null)

    setEditText('')

    setEditDueDate('')

    setEditPriority('medium')

  }

  const saveEditedTask = (taskId) => {

    const text = editText.trim()

    if (!text) return

    setProjects((current) =>

      current.map((project) =>

        project.id === selectedProjectId

          ? {

              ...project,

              tasks: project.tasks.map((task) =>

                task.id === taskId

                  ? {

                      ...task,

                      text,

                      dueDate: editDueDate,

                      priority: editPriority,

                    }

                  : task

              ),

            }

          : project

      )

    )

    cancelEditingTask()

  }

  const deleteTask = (taskId) => {

    setProjects((current) =>

      current.map((project) =>

        project.id === selectedProjectId

          ? {

              ...project,

              tasks: project.tasks.filter(

                (task) => task.id !== taskId

              ),

            }

          : project

      )

    )

  }

  const readProjectPlan = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImportError('')
    setImportNotice('')
    setImportPreview(null)
    setImportBusy(true)
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Select an XML file smaller than 10 MB.')
      const plan = parseProjectXml(await file.text(), file.name)
      const matching = projects.filter((project) => project.importSource === 'ms-project' && plan.sourceGuid && project.sourceGuid === plan.sourceGuid)
      setImportTarget(matching.length === 1 ? String(matching[0].id) : 'new')
      setImportPreview(plan)
    } catch (error) {
      setImportError(error.message || 'Could not read the project plan.')
    } finally {
      setImportBusy(false)
    }
  }

  const importExisting = importTarget === 'new' ? null : projects.find((project) => String(project.id) === importTarget)
  const importMatches = importPreview?.tasks.filter((task) => importExisting?.tasks.some((old) => old.msProjectUid === task.msProjectUid)).length || 0
  const importMissing = importExisting?.tasks.filter((old) => old.msProjectUid && !old.removedFromPlan && !importPreview?.tasks.some((task) => task.msProjectUid === old.msProjectUid)).length || 0

  const confirmProjectPlan = () => {
    if (!importPreview) return
    try {
      const id = importExisting?.id ?? `project:${crypto.randomUUID()}`
      const project = mergeProjectPlan(importPreview, importExisting, id, new Date().toISOString())
      const next = importExisting ? projects.map((old) => old.id === id ? project : old) : [...projects, project]
      // Verify persistent storage before claiming a successful import.
      localStorage.setItem('projects', JSON.stringify(next))
      setProjects(next)
      setSelectedProjectId(id)
      setImportNotice(`${importExisting ? 'Project plan updated' : 'Project plan imported'}: ${importPreview.tasks.length} tasks, ${importPreview.resources.length} resources. Existing progress reports are preserved.`)
      setImportPreview(null)
      setImportError('')
    } catch (error) {
      setImportError(error.name === 'QuotaExceededError' ? 'Insufficient browser storage. The import was not saved.' : error.message)
    }
  }

  const outlineRows = visibleProjectRows(selectedProject?.tasks || [], expandedGroups[selectedProjectId] || {})
  const toggleGroup = (taskId, defaultExpanded) => {
    setExpandedGroups((current) => {
      const groups = current[selectedProjectId] || {}
      const wasExpanded = Object.hasOwn(groups, taskId) ? groups[taskId] : defaultExpanded
      return { ...current, [selectedProjectId]: { ...groups, [taskId]: !wasExpanded } }
    })
  }

  const activeTasks = (selectedProject?.tasks || []).filter((task) => !task.isSummary && !task.removedFromPlan)
  const totalTasks = activeTasks.length
  const completedTasks = activeTasks.filter((task) => getTaskStatus(task) === 'done').length
  const openTasks = activeTasks.filter((task) => getTaskStatus(task) === 'open').length
  const progressTasks = activeTasks.filter((task) => getTaskStatus(task) === 'progress').length
  const overdueTasks = activeTasks.filter(isOverdue).length
  const progress = totalTasks === 0 ? 0 : Math.round(activeTasks.reduce((sum, task) => sum + getTaskProgress(task), 0) / totalTasks)

  const dashboardCard = {

    padding: '18px',

    border: '1px solid #ddd',

    borderRadius: '10px',

    textAlign: 'center',

    background: '#fff',

  }

  return (

    <main

      style={{

        fontFamily: 'Arial, sans-serif',

        maxWidth: '950px',

        margin: '40px auto',

        padding: '30px',

      }}

    >

      <h1>Maritime Project Control</h1>

      <p>

        Track projects, progress, status, priorities and deadlines.

      </p>

      <section aria-labelledby="plan-import-title" style={{ border: '1px solid #ddd', borderRadius: '10px', padding: '16px', margin: '24px 0', textAlign: 'left' }}>
        <h2 id="plan-import-title">Import or update a project plan</h2>
        <p>Select a Microsoft Project XML file, review the preview and confirm the import. The plan is stored in this browser.</p>
        <label htmlFor="project-plan-file"><strong>Select Microsoft Project XML</strong></label>
        <input id="project-plan-file" type="file" accept=".xml,text/xml,application/xml" onChange={readProjectPlan} disabled={importBusy} style={{ display: 'block', maxWidth: '100%', margin: '12px 0' }} />
        {importBusy && <p role="status">Reading project plan…</p>}
        {importError && <p role="alert" style={{ color: '#b91c1c' }}>{importError}</p>}
        {importNotice && <p role="status" style={{ color: '#166534' }}>{importNotice}</p>}
        {importPreview && <div>
          <h3>Import preview: {importPreview.name}</h3>
          <p>{importPreview.tasks.length} tasks, including {importPreview.tasks.filter((task) => task.isSummary).length} summary tasks · {importPreview.resources.length} resources · {importPreview.assignments.length} assignments</p>
          <label htmlFor="project-import-target">Import destination</label>{' '}
          <select id="project-import-target" value={importTarget} onChange={(event) => setImportTarget(event.target.value)} style={{ maxWidth: '100%', padding: '8px' }}>
            <option value="new">Import as a new project</option>
            {projects.filter((project) => project.importSource === 'ms-project' && (!project.sourceGuid || !importPreview.sourceGuid || project.sourceGuid === importPreview.sourceGuid)).map((project) => <option key={project.id} value={String(project.id)}>Update: {project.name}</option>)}
          </select>
          {importExisting && <p>{importMatches} matched tasks · {importPreview.tasks.length - importMatches} new tasks · {importMissing} no longer in the plan. Their reports remain under “No longer in the current plan”.</p>}
          <p>Updates preserve reported percentages and progress history. Tasks are matched by UID. Summary tasks are excluded from the overall progress calculation to avoid double counting.</p>
          <div style={{ overflowX: 'auto', maxHeight: '340px', marginBottom: '12px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
              <thead><tr><th>WBS / UID</th><th>Task</th><th>Start</th><th>Finish</th><th>Resources</th><th>XML progress</th></tr></thead>
              <tbody>{importPreview.tasks.map((task) => <tr key={task.msProjectUid} style={{ borderBottom: '1px solid #ddd' }}>
                <td style={{ padding: '8px' }}>{task.wbs} / {task.msProjectUid}</td><td style={{ padding: '8px', fontWeight: task.isSummary ? 'bold' : 'normal' }}>{task.text}{task.isSummary ? ' (Sammelvorgang)' : ''}</td>
                <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>{formatDate(task.planStart)}</td><td style={{ padding: '8px', whiteSpace: 'nowrap' }}>{formatDate(task.planFinish)}</td><td style={{ padding: '8px' }}>{task.resourceNames.join(', ') || '–'}</td><td style={{ padding: '8px' }}>{task.importedProgress} %</td>
              </tr>)}</tbody>
            </table>
          </div>
          <button onClick={confirmProjectPlan} style={{ minHeight: '44px', marginRight: '10px' }}>{importExisting ? 'Update project plan' : 'Import project plan'}</button>
          <button onClick={() => { setImportPreview(null); setImportError('') }} style={{ minHeight: '44px' }}>Cancel import</button>
        </div>}
      </section>

      <h2>New project</h2>

      <div style={{ display: 'flex', gap: '10px' }}>

        <input

          type="text"

          value={newProjectName}

          onChange={(event) =>

            setNewProjectName(event.target.value)

          }

          onKeyDown={(event) => {

            if (event.key === 'Enter') addProject()

          }}

          placeholder="Enter project name"

          style={{

            flex: 1,

            padding: '12px',

            fontSize: '16px',

          }}

        />

        <button onClick={addProject}>

          Add project

        </button>

      </div>

      <h2>My projects</h2>

      {projects.map((project) => (

        <div

          key={project.id}

          style={{

            display: 'flex',

            gap: '10px',

            marginBottom: '10px',

          }}

        >

          <button

            onClick={() => setSelectedProjectId(project.id)}

            style={{

              flex: 1,

              padding: '12px',

              fontWeight:

                project.id === selectedProjectId

                  ? 'bold'

                  : 'normal',

            }}

          >

            {project.name}

          </button>

          <button onClick={() => deleteProject(project.id)}>

            Delete

          </button>

        </div>

      ))}

      {selectedProject && (

        <>

          <hr style={{ margin: '30px 0' }} />

          <h2>{selectedProject.name}</h2>

          <h3>Project details</h3>

          <div

            style={{

              display: 'grid',

              gridTemplateColumns:

                'repeat(auto-fit, minmax(180px, 1fr))',

              gap: '12px',

              marginBottom: '30px',

            }}

          >

            <div>

              <strong>Start date</strong>

              <input

                type="date"

                value={selectedProject.startDate || ''}

                onChange={(event) =>

                  updateProjectField(

                    'startDate',

                    event.target.value

                  )

                }

                style={{

                  display: 'block',

                  width: '100%',

                  padding: '10px',

                  marginTop: '6px',

                  boxSizing: 'border-box',

                }}

              />

            </div>

            <div>

              <strong>End date</strong>

              <input

                type="date"

                value={selectedProject.endDate || ''}

                onChange={(event) =>

                  updateProjectField(

                    'endDate',

                    event.target.value

                  )

                }

                style={{

                  display: 'block',

                  width: '100%',

                  padding: '10px',

                  marginTop: '6px',

                  boxSizing: 'border-box',

                }}

              />

            </div>

            <div>

              <strong>Project status</strong>

              <select

                value={getProjectStatus(selectedProject)}

                onChange={(event) =>

                  updateProjectField(

                    'status',

                    event.target.value

                  )

                }

                style={{

                  display: 'block',

                  width: '100%',

                  padding: '10px',

                  marginTop: '6px',

                  boxSizing: 'border-box',

                }}

              >

                <option value="planned">Planned</option>

                <option value="progress">In progress</option>

                <option value="done">Completed</option>

              </select>

            </div>

          </div>

          <p>

            <strong>Status:</strong>{' '}

            {projectStatusLabel(

              getProjectStatus(selectedProject)

            )}

            {' · '}

            <strong>Period:</strong>{' '}

            {formatDate(selectedProject.startDate)}

            {' – '}

            {formatDate(selectedProject.endDate)}

          </p>

          <h3>Dashboard</h3>

          <div

            style={{

              display: 'grid',

              gridTemplateColumns:

                'repeat(auto-fit, minmax(140px, 1fr))',

              gap: '12px',

              marginBottom: '25px',

            }}

          >

            <div style={dashboardCard}>

              <strong style={{ fontSize: '30px' }}>

                {totalTasks}

              </strong>

              <div>Total</div>

            </div>

            <div style={dashboardCard}>

              <strong style={{ fontSize: '30px' }}>

                {openTasks}

              </strong>

              <div>Open</div>

            </div>

            <div style={dashboardCard}>

              <strong style={{ fontSize: '30px' }}>

                {progressTasks}

              </strong>

              <div>In progress</div>

            </div>

            <div style={dashboardCard}>

              <strong style={{ fontSize: '30px' }}>

                {overdueTasks}

              </strong>

              <div>Overdue</div>

            </div>

          </div>

          <h3>Overall progress: {progress} %</h3>

          <div

            style={{

              width: '100%',

              height: '28px',

              background: '#e5e7eb',

              borderRadius: '20px',

              overflow: 'hidden',

              marginBottom: '30px',

            }}

          >

            <div

              style={{

                width: `${progress}%`,

                height: '100%',

                background: '#22c55e',

              }}

            />

          </div>

          <h2>Add a task</h2>

          <div

            style={{

              display: 'grid',

              gridTemplateColumns: '1fr auto auto auto',

              gap: '10px',

              marginBottom: '30px',

            }}

          >

            <input

              type="text"

              value={newTask}

              onChange={(event) =>

                setNewTask(event.target.value)

              }

              placeholder="Enter a task"

              style={{ padding: '12px' }}

            />

            <input

              type="date"

              value={newDueDate}

              onChange={(event) =>

                setNewDueDate(event.target.value)

              }

              style={{ padding: '12px' }}

            />

            <select

              value={newPriority}

              onChange={(event) =>

                setNewPriority(event.target.value)

              }

              style={{ padding: '12px' }}

            >

              <option value="low">Low</option>

              <option value="medium">Medium</option>

              <option value="high">High</option>

            </select>

            <button onClick={addTask}>

              Add

            </button>

          </div>

          <h2>Tasks</h2>

          <p style={{ fontSize: '14px' }}>Tap a level to expand or collapse its subtasks.</p>
          {outlineRows.map(({ task, depth, hasChildren, expanded }) => {
            if (task.isSummary || task.removedFromPlan) return (
              <section key={task.id} style={{ margin: '12px 0', marginLeft: `${Math.min(depth, 5) * 12}px`, padding: '14px', background: '#f1f5f9', borderRadius: '8px', textAlign: 'left', borderLeft: '4px solid #64748b' }}>
                {hasChildren ? <button
                  type="button"
                  aria-expanded={expanded}
                  aria-label={`${task.text}, WBS ${task.wbs || task.msProjectUid || task.id}`}
                  onClick={() => toggleGroup(task.id, depth === 0)}
                  style={{ width: '100%', minHeight: '48px', display: 'flex', alignItems: 'center', gap: '10px', textAlign: 'left', padding: '8px', fontSize: '17px', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                  <span>{task.wbs ? `${task.wbs} · ` : ''}{task.text}</span>
                </button> : <strong>{task.wbs ? `${task.wbs} · ` : ''}{task.text}</strong>}
                <p style={{ margin: '6px 0' }}>{task.removedFromPlan ? 'No longer in the current plan' : 'Summary task'} · {formatDate(task.planStart)} – {formatDate(task.planFinish)}</p>
                {task.removedFromPlan && <ProgressHistory task={task} />}
              </section>
            )

            const status = getTaskStatus(task)

            const priority = getTaskPriority(task)

            const overdue = isOverdue(task)

            const editing = editingTaskId === task.id
            const draftProgress = progressDrafts[`${selectedProjectId}:${task.id}`] ?? getTaskProgress(task)
            const evidenceKey = `${selectedProjectId}:${task.id}`
            const evidenceDraft = evidenceDrafts[evidenceKey] || { comment: '', files: [] }
            const canReportProgress = !(task.progressHistory || []).length || draftProgress !== getTaskProgress(task) || Boolean(evidenceDraft.comment.trim()) || evidenceDraft.files.length > 0

            return (

              <div

                key={task.id}

                style={{

                  padding: '14px',

                  marginBottom: '10px',

                  marginLeft: `${Math.min(depth, 5) * 12}px`,

                  border: overdue

                    ? '2px solid #dc2626'

                    : '1px solid #ddd',

                  borderRadius: '8px',

                }}

              >

                {editing ? (

                  <div

                    style={{

                      display: 'flex',

                      gap: '10px',

                      flexWrap: 'wrap',

                    }}

                  >

                    <input

                      value={editText}

                      onChange={(event) =>

                        setEditText(event.target.value)

                      }

                    />

                    <input

                      type="date"

                      value={editDueDate}

                      onChange={(event) =>

                        setEditDueDate(event.target.value)

                      }

                    />

                    <select

                      value={editPriority}

                      onChange={(event) =>

                        setEditPriority(event.target.value)

                      }

                    >

                      <option value="low">Low</option>

                      <option value="medium">Medium</option>

                      <option value="high">High</option>

                    </select>

                    <button

                      onClick={() => saveEditedTask(task.id)}

                    >

                      Save

                    </button>

                    <button onClick={cancelEditingTask}>

                      Cancel

                    </button>

                  </div>

                ) : (

                  <div

                    style={{

                      display: 'flex',

                      alignItems: 'center',

                      gap: '12px',

                      flexWrap: 'wrap',

                    }}

                  >

                    <div style={{ flex: '1 1 250px' }}>

                      <strong>{task.wbs ? `${task.wbs} · ` : ''}{task.text}</strong>
                      {task.msProjectUid && <p style={{ fontSize: '14px', margin: '6px 0' }}>Plan: {formatDate(task.planStart)} – {formatDate(task.planFinish)}<br />Resources: {task.resourceNames?.join(', ') || 'Unassigned'}{task.isMilestone ? ' · Milestone' : ''}</p>}

                      <div>

                        <small>

                          Due date: {formatDate(task.dueDate)}

                        </small>

                      </div>

                      <div>

                        <small>

                          Priority: {priorityLabel(priority)}

                        </small>

                      </div>

                      {overdue && (

                        <strong style={{ color: '#dc2626' }}>

                          Overdue

                        </strong>

                      )}

                    </div>

                    <select

                      value={priority}

                      onChange={(event) =>

                        changeTaskPriority(

                          task.id,

                          event.target.value

                        )

                      }

                    >

                      <option value="low">Low</option>

                      <option value="medium">Medium</option>

                      <option value="high">High</option>

                    </select>

                    <label style={{ flex: '1 1 220px', minWidth: 0 }}>
                      <strong>Set progress: {draftProgress} %</strong>
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="5"
                        value={draftProgress}
                        disabled={Boolean(savingReport)}
                        aria-label={`Progress for ${task.text}`}
                        onChange={(event) => setTaskProgressDraft(task.id, event.target.value)}
                        style={{ display: 'block', width: '100%', minHeight: '44px', margin: '4px 0', accentColor: '#22c55e' }}
                      />
                      <span>Saved: {getTaskProgress(task)} % · {status === 'done' ? 'Done' : status === 'progress' ? 'In progress' : 'Open'}</span>
                    </label>
                    <div style={{ flex: '1 1 100%', minWidth: 0, textAlign: 'left', borderTop: '1px solid #ddd', paddingTop: '12px' }}>
                      <label style={{ display: 'block' }}><strong>Progress report comment</strong>
                        <textarea aria-label={`Comment on ${task.text}`} value={evidenceDraft.comment} onChange={(event) => updateEvidenceDraft(task.id, { comment: event.target.value })} maxLength={4000} rows={3} placeholder="What was completed?" disabled={Boolean(savingReport)} style={{ display: 'block', boxSizing: 'border-box', width: '100%', padding: '10px', fontSize: '16px', margin: '6px 0 12px' }} />
                      </label>
                      <EvidencePickers taskName={task.text} disabled={Boolean(savingReport)} onSelect={(event) => chooseEvidenceFiles(task.id, event)} />
                      <p style={{ fontSize: '13px' }}>Up to 10 files, 100 MB each. “Report progress” saves your comment and attachments even if the percentage is unchanged. Files stay in this browser.</p>
                      {evidenceDraft.files.length > 0 && <ul>{evidenceDraft.files.map((file, index) => <li key={index} style={{ overflowWrap: 'anywhere', marginBottom: '6px' }}>{file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB){' '}<button type="button" disabled={Boolean(savingReport)} aria-label={`Remove selected file: ${file.name}`} onClick={() => updateEvidenceDraft(task.id, { files: evidenceDraft.files.filter((_, itemIndex) => itemIndex !== index) })}>Remove selected file</button></li>)}</ul>}
                      <button onClick={() => reportTaskProgress(task)} disabled={!canReportProgress || Boolean(savingReport)} aria-label={`Report progress for ${task.text}`} style={{ minHeight: '44px' }}>{savingReport === evidenceKey ? 'Saving report…' : 'Report progress'}</button>
                      {canReportProgress && <p role="status" style={{ fontSize: '14px', margin: '6px 0' }}>No progress reported yet</p>}
                      {reportErrors[evidenceKey] && <p role="alert" style={{ color: '#b91c1c' }}>{reportErrors[evidenceKey]}</p>}
                    </div>

                    <button

                      onClick={() => startEditingTask(task)}

                    >

                      Edit

                    </button>

                    <button

                      onClick={() => deleteTask(task.id)}

                    >

                      Delete

                    </button>

                  </div>

                )}
                <ProgressHistory task={task} />

              </div>

            )

          })}

          <p>

            <strong>

              {completedTasks} of {totalTasks} tasks completed

            </strong>

          </p>

        </>

      )}

    </main>

  )

}

export default App
