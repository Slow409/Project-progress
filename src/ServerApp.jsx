import DrawingRevisions from './DrawingRevisions.jsx'
import { tr, getIntlLocale, getLanguage, subscribeLanguage } from './locale.js'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { roles, canFinance, canReport, canReadAdmin, ManagementDashboard, ManagementReport, Portfolio, ScheduleHistory, Finance, RoleAdmin, ReadOnlyResources, WeeklyReport, Quality } from './ControlModules'
import { supabase } from './lib/supabase'
import './server.css'
import LanguagePicker from './LanguagePicker'
import dashboardLogo from './dashboardLogo'
import WeeklyProgress from './WeeklyProgress'
import { parseProjectXml } from './planImport'
import { taskOutline } from './taskOutline'
import { projectArea } from './projectArea'
import { scheduleStatus, scheduleStatuses, latestReport } from './scheduleStatus'
import { createReport, transmitReport, pendingReports, syncReports } from './offlineQueue'
import { vaultExists, unlockVault, vaultCount, queueFieldReport, syncFieldReports, prepareFieldSnapshot, openFieldSnapshot, forgetFieldSnapshot } from './fieldVault'
import { workspaceMode, workspaceNavigation, defaultWorkspaceModule, tasksForResource } from './workspaceMode'
import { verifyOfflineShell } from './offlineReady'

const date = value => value ? new Date(value).toLocaleDateString(getIntlLocale()) : '–'
const checked = result => { if (result.error) throw result.error; return result.data || [] }

function ProjectCreation({ userId, online, onCreated }) {
  const language = getLanguage()
  const labels = {
    de: ['Neues Projekt', 'Projektname', 'Projekt anlegen', 'Wird angelegt…', 'Projektanlage nicht möglich. Prüfe deine Berechtigung und Verbindung.'],
    fi: ['Uusi projekti', 'Projektin nimi', 'Luo projekti', 'Luodaan…', 'Projektin luominen epäonnistui. Tarkista käyttöoikeutesi ja yhteys.'],
    en: ['New project', 'Project name', 'Create project', 'Creating…', 'Unable to create the project. Check your permission and connection.'],
  }
  const [title, nameLabel, submitLabel, busyLabel, errorLabel] = labels[language] || labels.en
  const [allowed, setAllowed] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!online) return
    let active = true
    supabase.from('project_creation_permissions').select('user_id').eq('user_id', userId).maybeSingle()
      .then(({ data, error }) => { if (active) setAllowed(!error && Boolean(data)) })
    return () => { active = false }
  }, [online, userId])

  async function createProject(event) {
    event.preventDefault()
    if (!online || busy || !name.trim()) return
    setBusy(true)
    setError('')
    try {
      const project = checked(await supabase.from('projects')
        .insert({ name: name.trim(), owner_user_id: userId })
        .select('id,name,owner_user_id').single())
      onCreated(project, userId)
      setName('')
    } catch {
      setError(errorLabel)
    } finally {
      setBusy(false)
    }
  }

  if (!allowed) return null
  return <details className="panel">
    <summary>{title}</summary>
    <form onSubmit={createProject}>
      <label>{nameLabel}<input required maxLength={120} value={name}
        disabled={!online || busy} onChange={event => setName(event.target.value)} /></label>
      <button disabled={!online || busy || !name.trim()}>{busy ? busyLabel : submitLabel}</button>
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  </details>
}


function PlanImport({ project, reload }) {
  const [plan, setPlan] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const applying = useRef(false)
  const [importFailed, setImportFailed] = useState(false)
  async function preview(e) {
    const file = e.target.files?.[0]; e.target.value = ''; setPlan(null); setMessage('')
    if (!file) return
    setImportFailed(false)
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error(tr("The XML file must be 10 MB or smaller."))
      const parsed = parseProjectXml(await file.text(), file.name)
      const stack = []
      const tasks = parsed.tasks.map(task => {
        while (stack.length && stack.at(-1).level >= task.outlineLevel) stack.pop()
        const row = { uid: task.msProjectUid, name: task.text, level: task.outlineLevel, parentUid: stack.at(-1)?.uid || null, wbs: task.wbs, summary: task.isSummary, duration: task.planDuration || null, baselineStart: task.baselineStart || null, baselineFinish: task.baselineFinish || null, workHours: task.workHours, start: task.planStart ? `${task.planStart}T00:00:00` : null, finish: task.planFinish ? `${task.planFinish}T00:00:00` : null }
        if (task.isSummary) stack.push(row)
        return row
      })
      setPlan({ ...parsed, payload: tasks })
    } catch (e) { setImportFailed(true); setMessage(e.message) }
  }
  async function apply() {
    if (!plan || applying.current) return
    applying.current = true
    setBusy(true); setImportFailed(false); setMessage(tr("Applying plan…"))
    try {
      checked(await supabase.rpc('apply_modular_project_plan', { p_project_id: project.id, p_file_name: plan.fileName, p_plan: plan.payload, p_resources: plan.resources, p_assignments: plan.assignments }))
      setPlan(null); setMessage(tr("The project plan was updated on the server. Existing reports and user assignments are preserved."))
      try { await reload() } catch { setMessage(tr("The plan was saved. The view could not reload yet. Tap “Refresh”.")) }
    } catch (e) { setImportFailed(true); setMessage(`${tr("Could not apply the plan: ")}${e.message || tr("Check your connection and sign-in.")}`) } finally { applying.current = false; setBusy(false) }
  }
  return <details className="panel"><summary>{tr("Update Microsoft Project plan")}</summary><p>{tr("Select the XML plan for “")}{project.name}{tr("”. Missing tasks are marked inactive. Their reports are preserved.")}</p><input type="file" accept=".xml" disabled={busy} onChange={preview} aria-label={tr("Select Microsoft Project XML")} />{plan && <div><p><strong>{plan.name}</strong>: {plan.tasks.length}{tr(" tasks, ")}{plan.resources.length}{tr(" resources, ")}{plan.assignments.length}{tr(" assignments.")}</p><p>{tr("Check that the file belongs to the selected project.")}</p><ul>{plan.tasks.slice(0,12).map(t => <li key={t.msProjectUid}>{t.wbs} {t.text} · {t.planStart} – {t.planFinish}</li>)}</ul><div className="plan-import-actions" aria-busy={busy}><button type="button" className="plan-import-confirm" disabled={busy} onClick={apply}>{busy ? tr("Applying plan…") : tr("Apply plan to this project")}</button><button type="button" className="plan-import-cancel" disabled={busy} onClick={() => { setPlan(null); setMessage(tr("Import canceled. The project plan was not changed.")); setImportFailed(false) }}>{tr("Cancel")}</button></div></div>}{message && <p className={importFailed ? 'error' : 'plan-import-message'} role={importFailed ? 'alert' : 'status'}>{message}</p>}</details>
}

const linkButtonStyle = sent => ({ backgroundColor: sent ? '#a7e77d' : '#f59e0b', borderColor: sent ? '#65a645' : '#d97706', color: '#243247', ...(sent ? { opacity: 1 } : {}) })

export function ResourceEditor({ resource, project, reload }) {
  const [email, setEmail] = useState(resource.email || '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [linkSent, setLinkSent] = useState(false)
  useEffect(() => {
    if (!cooldown) return
    const timer = setTimeout(() => setCooldown(value => Math.max(0, value - 1)), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])
  async function sendLogin() {
    setBusy(true); setMessage(''); setLinkSent(false)
    try {
      const result = await supabase.functions.invoke('invite-resource', { body: { action: 'send_login', project_id: project.id, resource_id: resource.id } })
      if (result.error || result.data?.error) {
        let code = result.data?.error
        if (!code && result.error?.context?.clone) {
          try { code = (await result.error.context.clone().json()).error } catch { /* use fallback below */ }
        }
        const messages = {
          email_rate_limit: tr("Wait at least one minute before sending another sign-in link."),
          resource_access_disabled: tr("Resource access is disabled. Enable it first."),
          resource_not_linked: tr("Link a user to the resource first."),
          account_unavailable: tr("The linked user account is unavailable. Check the assignment."),
          account_disabled: tr("The user account is disabled."),
          owner_required: tr("Only the project manager can send sign-in links."),
          unauthorized: tr("Your session has expired. Sign in again."),
          login_link_failed: tr("Could not send the email. Try again later."),
        }
        if (code === 'email_rate_limit') setCooldown(60)
        throw new Error(messages[code] || tr("Could not send the sign-in link. Check your connection and sign-in."))
      }
      setCooldown(60); setLinkSent(true)
      setMessage(tr("A new sign-in link was sent. Use the latest link in your inbox. Existing reports are preserved."))
    } catch (error) { setMessage(error.message) }
    finally { setBusy(false) }
  }
  async function save(invite) {
    setBusy(true); setMessage(''); setLinkSent(false)
    try {
      if (invite) {
        const result = await supabase.functions.invoke('invite-resource', { body: { project_id: project.id, resource_id: resource.id, email } })
        checked(result)
        if (result.data?.error) throw new Error(result.data.error)
        setMessage(tr("User linked. New users will receive an invitation."))
      } else {
        const rows = checked(await supabase.from('resources').update({ access_enabled: !resource.access_enabled }).eq('id', resource.id).select('id'))
        if (!rows.length) throw new Error(tr("No changes were saved. Check your permissions."))
      }
      await reload()
    } catch (error) { setMessage(error.message) }
    finally { setBusy(false) }
  }
  return <article className="resource">
    <strong>{resource.name}</strong>
    <span>{resource.auth_user_id ? tr("User linked") : tr("No user linked")} · {resource.access_enabled ? tr("Enabled") : tr("Disabled")}</span>
    <label>{tr("Email for ")}{resource.name}<input type="email" value={email} disabled={busy || Boolean(resource.auth_user_id)} onChange={e => setEmail(e.target.value)} /></label>
    {!resource.auth_user_id && <button disabled={busy || !email.includes('@')} onClick={() => save(true)}>{tr("Link or invite user")}</button>}
    {resource.auth_user_id && <button disabled={busy} onClick={() => save(false)}>{resource.access_enabled ? tr("Disable access") : tr("Enable access")}</button>}
    {resource.auth_user_id && <button type="button" disabled={busy || !resource.access_enabled || cooldown > 0} style={linkButtonStyle(linkSent)} onClick={sendLogin}>{linkSent && cooldown ? `${tr("✓ Link sent (")}${cooldown} s)` : linkSent ? tr("✓ Link sent · Send again") : cooldown ? `${tr("Resend in ")}${cooldown} s` : tr("Send new sign-in link")}</button>}
    {resource.auth_user_id && !resource.access_enabled && <p>{tr("Enable access before sending a sign-in link.")}</p>}
    {message && <p role="status">{message}</p>}
  </article>
}

function Report({ task, resources, links, user, owner, reload, online, isCurrentUser, saveOffline, unlocked, hasVault, activateVault }) {
  const eligible = resources.filter(r => links.some(l => l.task_id === task.id && l.resource_id === r.id) && (owner || (r.auth_user_id === user.id && r.access_enabled)))
  const [percent, setPercent] = useState(0)
  const [comment, setComment] = useState('')
  const [resourceId, setResourceId] = useState('')
  const [files, setFiles] = useState([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const input = useRef(null)
  const camera = useRef(null)
  const attempt = useRef(null)
  const sending = useRef(false)
  const [retry, setRetry] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const [secret, setSecret] = useState('')
  const [repeat, setRepeat] = useState('')
  if (task.is_summary || !eligible.length || !task.active) return null
  async function submit(e, local = false) {
    const details = e.currentTarget.closest('details')
    e.preventDefault()
    if (sending.current) return
    if (local && !unlocked && !promptOpen) { setPromptOpen(true); setMessage(''); return }
    if (local && !unlocked && (secret.length < 12 || (!hasVault && secret !== repeat))) { setMessage(tr("Enter at least 12 characters. When setting up, check that both entries match.")); return }
    if (!local && !navigator.onLine) { setMessage(tr("No connection. Open offline storage or try again later.")); return }
    sending.current = true; setBusy(true); setMessage('')
    try {
      if (local && !unlocked) await activateVault(user.id, secret)
      if (local) { setSecret(''); setRepeat(''); setPromptOpen(false) }
      if (!attempt.current) attempt.current = createReport({ project_id: task.project_id, task_id: task.id, resource_id: resourceId || eligible[0].id, author_user_id: user.id, percent_complete: Number(percent), comment: comment.trim() || null }, files, task.name)
      if (local) await saveOffline(attempt.current)
      else await transmitReport(supabase, attempt.current, isCurrentUser)
      attempt.current = null; setRetry(false); setComment(''); setFiles([]); setMessage(local ? tr("Saved on this device · Sync pending") : tr("Saved on the server."))
      if (!local) try { await reload() } catch { setMessage(tr("Saved on the server. Refresh the view if needed.")) }
      if (!local && details?.isConnected && details.open) {
        details.open = false
        details.querySelector('summary')?.focus()
      }
    } catch (error) { setRetry(Boolean(attempt.current)); setMessage(`${local ? tr("Local save could not be confirmed.") : tr("The full upload could not be confirmed.")}${tr(" Keep the form open and retry manually. ")}${error.message}`) }
    finally { sending.current = false; setBusy(false) }
  }
  function pick(e) {
    const selected = Array.from(e.target.files || [])
    e.target.value = ''
    const allowed = ['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','image/avif','video/mp4','video/quicktime','video/x-m4v','video/webm']
    if (files.length + selected.length > 10 || selected.some(f => !allowed.includes(f.type) || f.size > 50 * 1024 * 1024 || !f.size)) {
      setMessage(tr("Up to 10 photos or videos, 50 MB each. Choose a supported image or video format.")); return
    }
    setMessage(''); setFiles([...files, ...selected])
  }
  return <form onSubmit={e=>submit(e,!online || promptOpen)} className="report">
    <fieldset disabled={busy || retry}>
      {eligible.length > 1 && <label>{tr("Resource")}<select value={resourceId || eligible[0].id} onChange={e => setResourceId(e.target.value)}>{eligible.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
      <label>{tr("Progress: ")}{percent} %<input type="range" min="0" max="100" value={percent} onChange={e => setPercent(e.target.value)} /></label>
      <label>{tr("Comment")}<textarea value={comment} maxLength={10000} onChange={e => setComment(e.target.value)} /></label>
      <input ref={camera} hidden type="file" accept="image/*" capture="environment" onChange={pick} />
      <input ref={input} hidden type="file" accept="image/*,video/*" multiple onChange={pick} />
      {files.map((f,i) => <p key={i}>{f.name} <button type="button" onClick={() => setFiles(files.filter((_,n) => n !== i))}>{tr("Remove")}</button></p>)}
    </fieldset>
    <div className="report-actions">
      <button type="button" className="report-media-action" disabled={busy || retry} onClick={() => camera.current.click()}>{tr("Take a photo")}</button>
      <button type="button" className="report-media-action" disabled={busy || retry} onClick={() => input.current.click()}>{tr("Photo library / files")}</button>
      {promptOpen && !unlocked && <fieldset disabled={busy}><legend>{hasVault ? tr("Unlock offline storage") : tr("Set up offline storage")}</legend><label>{tr("Offline passphrase")}<input type="password" autoFocus autoComplete={hasVault ? 'current-password' : 'new-password'} value={secret} onChange={e=>setSecret(e.target.value)} /></label>{!hasVault && <label>{tr("Repeat passphrase (at least 12 characters)")}<input type="password" autoComplete="new-password" value={repeat} onChange={e=>setRepeat(e.target.value)} /></label>}</fieldset>}
      <button disabled={busy} type="submit">{busy ? tr("Saving…") : promptOpen ? tr("Confirm and save offline") : !online ? tr("Save offline") : retry ? tr("Retry upload") : tr("Report progress")}</button>
      {online && unlocked && !promptOpen && <button type="button" disabled={busy} onClick={e=>submit(e,true)}>{tr("Save offline with encryption")}</button>}
    </div>
    {promptOpen && <button type="button" disabled={busy} onClick={()=>{setSecret('');setRepeat('');setPromptOpen(false);setMessage('')}}>{tr("Cancel")}</button>}
    {retry && <p>{tr("Retrying uses the original report ID to prevent duplicates. Fields are locked until the upload is confirmed.")}</p>}
    {message && <p role="status">{message}</p>}
  </form>
}

// Dedicated local-only workspace: never impersonates a server session or sends data.
function OfflineStart({ online }) {
  const [email,setEmail]=useState('')
  const [password,setPassword]=useState('')
  const [opened,setOpened]=useState(null)
  const [count,setCount]=useState(0)
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [expanded,setExpanded]=useState({})
  const active=useRef(null)
  useEffect(()=>()=>{active.current=null},[])
  useEffect(()=>{
    if (!opened) return
    const timer=setInterval(()=>{
      if (Date.now()>=opened.snapshot.expiresAt || Date.now()<opened.snapshot.preparedAt) { active.current=null;setOpened(null);setMessage(tr("Offline access expired. Prepare the project again while online.")) }
    },1000)
    return ()=>clearInterval(timer)
  },[opened])
  async function open(e) {
    e.preventDefault();setBusy(true);setMessage('')
    try { const result=await openFieldSnapshot(email,password); const pending=await vaultCount(result.vault.user); active.current=result;setOpened(result);setCount(pending) }
    catch(e){setMessage(e.message)} finally {setPassword('');setBusy(false)}
  }
  async function save(item) {
    const current=active.current
    const guard=()=>active.current===current && current && Date.now()<current.snapshot.expiresAt && Date.now()>=current.snapshot.preparedAt
    if (!guard()) throw new Error(tr("Offline access expired. Prepare the project again while online."))
    await queueFieldReport(current.vault,item,guard)
    const pending=await vaultCount(current.vault.user)
    if (guard()) {setCount(pending);setMessage(tr("Encrypted report saved on this device."))}
  }
  function lock(){active.current=null;setOpened(null);setExpanded({});setMessage(tr("Offline storage locked."))}
  if (!opened) return <details className="panel" open={!online || undefined}><summary>{tr("Open offline project")}</summary><p>{tr("Use this for tasks prepared while online. Enter the same email address and the offline passphrase you created. A sign-in link is unnecessary.")}</p><form onSubmit={open}><label>{tr("Email address")}<input type="email" autoComplete="email" autoCapitalize="none" value={email} onChange={e=>setEmail(e.target.value)} required /></label><label>{tr("Offline passphrase")}<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required minLength={12} /></label><button disabled={busy}>{busy?tr("Opening…"):tr("Open offline")}</button></form>{message && <p role="status">{message}</p>}</details>
  const {snapshot}=opened
  return <section className="panel"><h2>{snapshot.project.name}{tr(" – Offline reporting")}</h2><p>{tr("Plan snapshot ")}{new Date(snapshot.preparedAt).toLocaleString(getIntlLocale())}{tr(", valid until ")}{new Date(snapshot.expiresAt).toLocaleString(getIntlLocale())}{tr(". Live data is unavailable.")}</p><p role="status">{count}{tr(" reports pending. ")}{online?tr("To sync, lock the offline view and sign in online with the same account."):tr("Reconnect, sign in and sync.")}</p><button onClick={lock}>{tr("Lock offline view")}</button>{message && <p role="status">{message}</p>}
    {taskOutline(snapshot.tasks,expanded).map(({task,depth,hasChildren,open})=><article className="task" key={task.id} style={{marginLeft:Math.min(depth,3)*12}}><h3>{hasChildren?<button className="outline-toggle" onClick={()=>setExpanded(prev=>({...prev,[task.id]:!open}))} aria-expanded={open}>{open?'−':'+'} {task.wbs} {task.name}</button>:<>{task.wbs} {task.name}</>}</h3><p>{date(task.plan_start)} – {date(task.plan_finish)}</p>{!hasChildren && !task.is_summary && <details><summary>{tr("Report progress offline / attach files")}</summary><Report task={task} resources={snapshot.resources} links={snapshot.links} user={{id:snapshot.user}} owner={snapshot.role==='pm'} online={false} unlocked hasVault saveOffline={save} /></details>}</article>)}
  </section>
}

function Attachment({ item }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  async function open() {
    try { const data = checked(await supabase.storage.from('task-media').createSignedUrl(item.storage_path, 300)); setUrl(data.signedUrl) }
    catch (e) { setError(e.message) }
  }
  return <div>{!url ? <button onClick={open}>{item.media_type === 'photo' ? tr("View photo") : tr("View video")}</button> : item.media_type === 'photo' ? <img className="evidence" src={url} alt={tr("Photo attached to progress report")} /> : <video className="evidence" src={url} controls playsInline />}{error && <p role="alert">{error}</p>}</div>
}

function PhotoLink({ item, index }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function open() {
    setBusy(true); setError('')
    const tab = window.open('about:blank', '_blank')
    if (tab) tab.opener = null
    try {
      const data = checked(await supabase.storage.from('task-media').createSignedUrl(item.storage_path, 300))
      if (tab) tab.location.replace(data.signedUrl)
      else window.location.assign(data.signedUrl)
    } catch (e) { tab?.close(); setError(e.message) }
    finally { setBusy(false) }
  }
  return <div><button className="photo-link" disabled={busy} onClick={open}>{busy ? tr("Opening…") : `${tr("Photo ")}${index + 1}${tr(" open")}`}</button>{error && <p role="alert">{error}</p>}</div>
}

export function ScheduleSignal({ task, report, now, status: supplied }) {
  const status = supplied || scheduleStatus(task, report, now)
  return <div className={`schedule-signal schedule-${status.state}`} title={status.childCount ? tr("Most critical status among active subtasks") : tr("Forecast based on last confirmed progress")}>
    <span className="schedule-dot" aria-hidden="true" style={{ backgroundColor: status.hue == null ? '#7a858e' : `hsl(${status.hue} 75% 38%)` }} /><strong>{status.label}</strong>
    {status.hue != null && <span className="schedule-scale" role="img" aria-label={status.label}><span style={{ left: `${Math.max(2, Math.min(98, (120 - status.hue) / 120 * 100))}%` }} /></span>}
    {status.forecastDate && <span>{tr("· finish: ")}{date(status.forecastDate)}</span>}
  </div>
}

export function ProgressDashboard({ data, now, statuses, project, owner }) {
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  async function exportExcel() {
    setExporting(true); setExportError('')
    try {
      const { exportProjectXlsx } = await import('./excelExport')
      await exportProjectXlsx({ data, statuses, project, now: new Date(), photoUrl: async item => checked(await supabase.storage.from('task-media').createSignedUrl(item.storage_path, 3600)).signedUrl })
    } catch (e) { setExportError(`${tr("Excel export failed: ")}${e.message}`) }
    finally { setExporting(false) }
  }
  const tasks = new Map(data.tasks.map(t => [t.id, t]))
  const resources = new Map(data.resources.map(r => [r.id, r]))
  const latestByTask = new Map()
  for (const report of data.reports) latestByTask.set(report.task_id, latestReport([latestByTask.get(report.task_id), report].filter(Boolean)))
  const reports = [...data.reports].sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || String(b.id).localeCompare(String(a.id)))
  return <section className="panel dashboard" aria-labelledby="dashboard-title">
    <div className="actions"><div className="dashboard-brand"><img className="dashboard-logo" src={dashboardLogo} alt={tr("Ship logo")} width="64" height="62" /><img className="dashboard-nit-logo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAoYAAADQCAYAAACawqC6AAABY2lDQ1BrQ0dDb2xvclNwYWNlRGlzcGxheVAzAAAokX2QsUvDUBDGv1aloHUQHRwcMolDlJIKuji0FURxCFXB6pS+pqmQxkeSIgU3/4GC/4EKzm4Whzo6OAiik+jm5KTgouV5L4mkInqP435877vjOCA5bnBu9wOoO75bXMorm6UtJfWMBL0gDObxnK6vSv6uP+P9PvTeTstZv///jcGK6TGqn5QZxl0fSKjE+p7PJe8Tj7m0FHFLshXyieRyyOeBZ71YIL4mVljNqBC/EKvlHt3q4brdYNEOcvu06WysyTmUE1jEDjxw2DDQhAId2T/8s4G/gF1yN+FSn4UafOrJkSInmMTLcMAwA5VYQ4ZSk3eO7ncX3U+NtYMnYKEjhLiItZUOcDZHJ2vH2tQ8MDIEXLW54RqB1EeZrFaB11NguASM3lDPtlfNauH26Tww8CjE2ySQOgS6LSE+joToHlPzA3DpfAEDp2ITpJYOWwAAAARjSUNQDA0AAW4D4+8AAADWZVhJZk1NACoAAAAIAAYBEgADAAAAAQABAAABGgAFAAAAAQAAAFYBGwAFAAAAAQAAAF4BKAADAAAAAQACAAABMgACAAAAFAAAAGaHaQAEAAAAAQAAAHoAAAAAAAAAkAAAAAEAAACQAAAAATIwMjY6MTE6MTAgMjE6NTE6MzIAAASQAwACAAAAFAAAALCShgAHAAAAEgAAAMSgAgAEAAAAAQAAAoagAwAEAAAAAQAAANAAAAAAMjAyNjoxMToxMCAyMTo1MTozMgBBU0NJSQAAAFNjcmVlbnNob3Q9FPJPAAAACXBIWXMAABYlAAAWJQFJUiTwAAACyWlUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyIgeDp4bXB0az0iWE1QIENvcmUgNi4wLjAiPgogICA8cmRmOlJERiB4bWxuczpyZGY9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMiPgogICAgICA8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIgogICAgICAgICAgICB4bWxuczpleGlmPSJodHRwOi8vbnMuYWRvYmUuY29tL2V4aWYvMS4wLyIKICAgICAgICAgICAgeG1sbnM6cGhvdG9zaG9wPSJodHRwOi8vbnMuYWRvYmUuY29tL3Bob3Rvc2hvcC8xLjAvIgogICAgICAgICAgICB4bWxuczp4bXA9Imh0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC8iCiAgICAgICAgICAgIHhtbG5zOnRpZmY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vdGlmZi8xLjAvIj4KICAgICAgICAgPGV4aWY6VXNlckNvbW1lbnQ+U2NyZWVuc2hvdDwvZXhpZjpVc2VyQ29tbWVudD4KICAgICAgICAgPHBob3Rvc2hvcDpEYXRlQ3JlYXRlZD4yMDI2LTExLTEwVDIxOjUxOjMyPC9waG90b3Nob3A6RGF0ZUNyZWF0ZWQ+CiAgICAgICAgIDx4bXA6TW9kaWZ5RGF0ZT4yMDI2LTExLTEwVDIxOjUxOjMyPC94bXA6TW9kaWZ5RGF0ZT4KICAgICAgICAgPHRpZmY6T3JpZW50YXRpb24+MTwvdGlmZjpPcmllbnRhdGlvbj4KICAgICAgPC9yZGY6RGVzY3JpcHRpb24+CiAgIDwvcmRmOlJERj4KPC94OnhtcG1ldGE+Co6aaeIAAEAASURBVHgB7L1ndyNJliX4SIIkqLVmUASDITIys1JVVtV0tZhpMX26e3Z65vue/XPzYT/snt3Te850T4vqkql1ZGhBFdRaC1Dsvc/cAAcIkAQJkADjWQTo7uYmr6nrz8yelRzBiBlDwBAwBAwBQ8AQMAQMgTcegdI3HgEDwBAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARMGJoFcEQMAQMAUPAEDAEDAFDQBEwYmgVwRAwBAwBQ8AQMAQMAUNAETBiaBXBEDAEDAFDwBAwBAwBQ0ARiBgOl4/AEaPEn4PDAzk8PJRIWZmUlhpHv/ySsBgNAUPAEDAEDAFDIIyAsZEwGpd0f3R0BFJ4JCurGzI7uyjbO7uXFLNFYwgYAoaAIWAIGAKGQGYETGKYGZu8vdne2ZO1jW1ZXl6W7e1tqa6JSk11Vd7is4ANAUPAEDAEDAFDwBA4CwJGDM+CUo7drKysyfORCdnZ2cYUskh3R2uOY7DgDAFDwBAwBAwBQ8AQyB4Bm0rOHrNz++DawgP8mZ6bly+++lbGJqZkZ3dP9rHO0IwhYAgYAoaAIWAIGAJXjYARw0ssASwtlH3sOnk9PSO/+8MnIIavJXaAfSjGCy+xFCwqQ8AQMAQMAUPAEMiEgBHDTMjkwX5ze0dGJ+bk5diUjE/OyvrWrpSWlYvOJ+chPgvSEDAEDAFDwBAwBAyBbBAwYpgNWhdwy2lkbjh59uq1vBidlJn5JexG3pOSsoiUlFgxXABa82oIGAKGgCFgCBgCOULANp/kCMiTguFMcQzzyLPYhfzF19/Ki5ejciglEsOLGP5Ql6EZQ8AQMAQMAUPAEDAErhoBI4aXUAIkfhu7+zI1tyQ/PnoqE5PTWGlYqj9SwiOQRDOGgCFgCBgChoAhYAhcNQI2h3kJJRDDDpOZuVVsNpnHxpN5WV3fkqOScimNVEhZeaWU2Kknl1AKFoUhYAgYAoaAIWAInIaAEcPTELrgexxwIps42eTZi1F59PSlLC6uQEVNTMAG3U9JoUkMLwizeTcEDAFDwBAwBAyBHCBgxDAHIJ4UxAEmite2tuTb7x/Id/itr2/KAZQZcjMKSSNV1fDejCFgCBgChoAhYAgYAleNgBHDPJYAz0ReWtmAipoZGRmbwLnI87K/TxpYJkdHhJ6/ElthmMcysKANAUPAEDAEDAFD4OwIGDE8O1ZZuzwEMaRammevJmViYlqWl1YhJQQRLCExLHGbTlRVjU0lZw2ueTAEDAFDwBAwBAyBnCNgu5JzDqkLkLuNedTdsxev5KuvvpGl5TXYOAmh7kKm4JBTye6Cv2YMAUPAEDAEDAFDwBC4WgSMGOYJ/1hsX9a3d+XFq1H58eETWVtbR0yUDAbSQUgTSQrNGAKGgCFgCBgChoAhUCgIGDHMU0msrG3J6PSCjL+elbn5eexEdkQwlQyGqGKeUmLBGgKGgCFgCBgChoAhcDYEjBieDaczu9KdxpAGTs4uyNffPQQxnMJOZOotrEAYyUs6bWXhmWE1h4aAIWAIGAKGgCFwCQgkM5VLiPC6R8ENJxAOyquxcfnVb34LpdZTsn/gVNPEp5GvOwiWP0PAEDAEDAFDwBAoSgRMYpjjYtve3ZP51U0ZASF89nxEVlY3IC0sVaU07ui7YDLZxIU5Rt6CMwQMAUPAEDAEDIGLImDE8KIIpvjf3NyRMawrHBmfxpnIMyCFgLgUv0AtDfkgVxumrjVMCcYeDQFDwBAwBAwBQ8AQuHQEbCo5R5BTPU2MeguXluSLb76TVyPjwjOSua6wtKxciSFeQ39hghbqnT7nKBEWjCFgCBgChoAhYAgYAhdAwIjhBcALez3ErpNtLCacmsOmExx9N/56Ug7IFiEpLIXE8AgEkaTwEGfgHcGtEsTgiodwUHZvCBgChoAhYAgYAobAlSBgU8k5gn13LybTC8uYQp7C8XfjsrK2IeWV1SCGERyDdyiHhwdyeOB+GiVI4UHwTJJoxhAwBAwBQ8AQMAQMgatGwIhhjkpge2dHXo1OyPNXY9BbuCg7O3tSFqnUI/AoTXRSQnfSif5VMpiYVs5RMiyYS0JgH6R+e3tPVqG4fHFpGdJhiId1QxGPOnTmqCS0wwiW2Z2Kja1KJW67Uhnk+pFImbS1tUljQ4OUIdzSUNCXlOW8RRPb35fpuWX9mNrHPT+UShQ7StbTRZvWMp3DnNixRGuqq6Wro1WqqyolUlaWk3BPCoTaDbZ2YrK+sYX6tSS7e3uKiZt1YL3g0ZrnqQTn8ZNI6SHquS+fMuBQUV4mTQ110tnWImWsqHkyq+vrsrqyJptbO7IDLFzLYE96sfzkKblvULBBCWiTPJKqqippqK+X+tpqqa2JvkE4XK+sGjHMUXlurG/K9w8eyuMnz2UXHfrhEXYil6Kj5HQyTGkpzkf2gx27Mw76sKP9+Tp4F679vRoEtkH8x6HA/NsfHsrv/vCJbO/GdPf5IZYOsKs8RFlrX6lljkEcZ2PDwZkTW1JyAAJ4KOVlhxItL5W62ir567/6K/nog/elCryk9Fyk4MzRX6pDDvb/9sl38uWDp7K+tqaSdJIO/aDC0otUE5awu/EohSgCm7MjnRp66vORlB0dyO2hPvn7v/tLGeztlNoo2nae8T/AOpTJ+TX58fko6tenMgsl+cRkH8tVSKR5X4oz19MZl7ZMCITtSS7TheDsFMXgPTHnbw8zIyTv5eXlSpKb6mvk5x/cl//6V7/Ec/6IwOjYa/nq2x/k5cgEPiIWBa1DfyidzBnAm2NN7oT8nhhQMb1MaQ65SfrxQF0Ph0VSeFWCulGCttp3o1fee+9deftOv9y92ZObqC2US0fAiOEFIefgtb65K69nluTps1GZmJjGphN2ouiB8HWN1yr1KFURD+xAFkEbdGDh4J7vAeaC2TPvGRCgxHB1a1tGp2bk6x8eyyakh1RLdITBGqUrR768OfJqn+quShAzhJmwZk97iIGf5PBAohUghjVVUtfQhvDL0eH2S1tTvZQjjpMG9kR4hX0XA9kZn5qVB49eyhKkY7H9GJoJsETj4ZrcJKNYBjaA1GEbtvSu+TKdIbbp7DPblR2C9CMd65vbkAyniyuz3/O+ocRwY2tXpmaX5ccnr2R84rV+RHL5yf7Bvt7zozK9YQZPymToXeg2HJaSwrAF7jm/sR+LBcQ9AilqVNpb6qW3q1XtUpzn9HEZS3NeQtPDD09eyih1wwrWbR/hYzs4fz5TZMeIIR1myHOmMIrKPi/V0wfqrwlESA4dKeR1XzZwDGxHd7cM3GhPOLK7okPAiOEFi4xTiLOLm/JibEFevJyS2ekldFpoLmhDhxjUeXWGkkH0SdopBd0uHvTuOndUPvvX7EqCsINBchVTfbMLS5ji2kPhlutApZJhlCklh3ETVISQTfxV+htWHO5qPwABLJXKigjqzmeyvLIlVf/tb6UO0zVlkDpzWrnYDacnSbqWVlZlcRHTpru7rqEAs7B0MJzP09pNJn8aRhYznhz4SkEMl1dX5YCa6tMyjXDKcnSP4t/DeetUf7W8vC4LmGpn50GCSrJM4kyNB9maeHeUpccw3q4qo/5vV+rHy8bGJtJ03pDPlpCdvX1Z2tiWWWAxPb+CUsEHGGZlAMrpAZzByemBvBkusoZKP9yctFBADNs7WzF7sgWpcuzNAOya5rJgiCEHh7X1Df2t4lpZGZXW1japjlZAYpLpy/jqS4XTKk+ev5Rvvv8RAxumwSDgcFPGaGLoLF1D024VnVkmk3VzzBRQwdhzoIjFDmUDxGl1dV1WlpelublRenu7MahRcFr8eaYsi9RtHwV7wMLFTy/Mmv74BKP27Dzd49n/uoFfkYIUehJT15UVz6W351tEeCB3b/VLXXWFSg7PHmZhuiSRI9mmQM5J5RxYJxG8kzhxRn8AE8LYLAwLz6WLrTlp3WgWoWTrlLnnT+tYgItLB8mye8flKOkM36vnNC8vwmvDeDMOLS+kTeNLE1curSiF3wcR5O8AmWA9oQTzTOaMzs4U1nV2BJy0rzlHHrUqoiJwBg2fLgjBQD8HjAXjpeCIIZVCPx8ZlarqOhm+fSStjXXSVBfVhc1lmDrhAmd+Lfsp2PNW5FyUADtGrjV7/PS5fAtiuLq2ieaAwTzofZk23mqHqg+5iLWwwtDmjz/spLVTwO5rTnftkRRC2jEzvShTKNPXExNy5/ZN6erqdngUVjayTg0JAomCThvrvZdeBFfXU7pwWQdQEbRaZNFflqhSdE6XcRA+xDQrpFbQjcnF3eWRiLS0NOHaKOVR6MksYsP8uU8oh6m7dxnKBBfbf6Z39JnpXbbN0LnnXxYir1dgkvKKfCNz7lMzc3oy5Z+pP+ldptwdw1uj5p/MacgU1nnsXVuDlBBt4lCXayAUbVCXE/950lxMfnxxZk/yWRPR+wcB8MqxwD0XEwKW1jACBUMMOQhW1dTJ7v6UfPLZ1zIzvyANjc3S1dkhPd2duHZKN+753NxYC0liRCIgiGVX2C8sr23LyOSSvBx9jVNOJrETeSfR6Wq6Uoa4K0xruNBzeU/J4B7EZtvYcLOJNVEz0yCBwOL162mZmpqWmZl5TA3uQepbIfXN9dhdq8ssc5mE6xUW6ogb9B0PUS4SfImDHYJsb8qTp8+w+L8Em1Ii8tFP7sr7929dLwwKNDfZD5oFmhFLliFgCBgCJyBQOMQQU4vc6l5aFpGpmVn57sEjqGg4kLaOTunBTqf+vj4Z7Lshg/03pLO9SRrrKqWeC/KrquEviik2rHcBS+QUpW7qOCHTF33FL24OEjPQW/jw6SiOwJvGOiCsASql5MZN/7nvcvdt7vjgeb7TL5rS3Pr30zfUyxjD+ieq6OGO0lX8lnE+9BLW/4yOjsvLl6/k1asRmRh/DbslqC2okdu3bqE8uamAhOcaMuTcQq0YEaWwXIxf4lx/Nzk1hffYsQwJehWWWfR1t0s1NgJUVVbkOBUWXDICKAFjh8mQ2JMhcAwB69+PQVJkFoVDDDEEcvdlc0Ot9PUPyOTcCk4PmZJFrNvbjo3LxOsZ+QbqChrqa0EKq6WhrkpuDvTJneEhGYD7np4uDI6VGCgjUoH98/lclE+ChG0l8gJT3r+FKonpuTmIzoPGEF/3Q2khh3JveHe8wRSTyP0Ag+Iulo+sru9At9oaSOCojIAIjo5PyAxOfFlcXJF1rA9dx2L0jY0N2cau3UMsvqtraJSbt29LR1enB8OuJyJAAkIHrvYoQUT9KoGKEq46i2HTyzQ+nvZAEqugV68Fa3Hv3bohA70dJ4ZqLw0BQ8AQyD8C2mPlPxqLIW8IFA4xRF2KYDq5tqZa+gcGZGRqHsfLLenOvL3VDaiuACPBQEmFqtyhyU0pk9NwM7sgva8msHatQ5qaGjDN3CAtIJcNdfXYuVmnRJF64HJpuENuFWsLR6Ca5vHTp1DMuwZBIWgg24MakEId2bkCLW7pX7orrfFLEMfk11f9xHOfYyB1VNS9ubkla6trsgzStwS1Ecsr2CUJEkjpINVokKQsQcnzGjaZ7IM1M09aXrjhHpNaKGUevnNHOru6XKavOnMFHr/WCccMiaSrQb4aoY3Qhsq1Z/bm5MHjp1KDun4AFSbRKJTL4oOpqrK41hwGTcGVCjLvsxqHoMDL60qSB3AS/U1qCjyCqfb2bAjkGwGre/lG+DLCLxhi6DPL6WRKDHvGZ+XR01eyj12t1BLBM4c5YO6BrOxvx5SwbG2P6JnErIqVFeXSDf1JNzDdfGvoptzC1OXw8G3paoxiLVZup9ioX2x8ZkXGJufkNfTYbWMNnS5M91JDTSmIrG7lJzWk7sJkEsi8KAHAtRDNHhK3ho0OswvrMj42BR2NzzBF/FJGICV1EkGQRZxGsA29VVxnuI+pZU4VU/FuGZTfluCkDpWYYiNKDQj67XsoC+xIjkNUiJkuhDSlVAqSI5w14RYo6DvUpgjU4mCTD/XZvcRJO4uLyxJBHa9paJa3BjuLjhgq7MhbSNiuVjrEpOCRVETnGoPO4+k8fpJSmvMHhYVTFxlN4aU5Y1LtxTVBgHXO6t11KMwCJIZRGRzol54XY7pWkAOjykwCRqF6vEg58GITpGQL05UcJLm2cA16ruaw7m9yek4ePx+Rjq9/kM7WBulsaYDqmxZpaW6GVLEJx/VEpbaqHBJKrkc8ezFyFzKnUl/jyLuvvnuEc5FfgxTuYoDm1zsC8mGxv/a7UpkBNWoZ3BfOhcljvnZ290H4uFZwDdP3KzK1iN3EyOcsFHfPzsypVHAeU+YLC/M4/WBf1xjuQVUP/TqdapAOgrBwupM/SgxpX4OjkZqBf1NTNU5GKC5JVkGUEgsI9UqrkYqIWM/wocG1mkjgDk5cWVhakS+/fcACkMM//RnwH5TG2kqpADk3c00R0HrhO5xrmkfLVpEhYPWxyAosY3ILjxhGQQz7erADuU1Jm57NCS33NDotS8lhwLV4PNR+bE9JIaVTm7Pzek7xyNgE7JxC6VacL8spzLfu3ZO7d26rNPFGd6t0Y8ysipRKBQdZkDrlnbxmhMrpq9uA0roxTGF/9uVX2HTyGtOtXG2oOyqO+eSkqoYb1+vEhAeJD1y7+JLtjgWUQwuNCQBqSkDqlOwiT0urWyDUK/JidEyevhyBtPaJPIeEcBHkkFPJVJfCsuBP1aiA9CluYNYHQI2SQp7ny3fM8yHJOlQLNUF3YWtrE07uwNpP44VnKkmtE66gnHvc6yOe9OQUOFCcgS8/kKga6HsczTcP5dAtLa3QF9mqSyjK8d42+pwJcnNkCBgChoAhECBQcMQQXE3qKkukrbFGbvR2qeLg5RXqB3QUyrNCJ0XEwIddzGX6g37DCEgaiEsMRIfHiZGhrGEq+giEcROSxafPX0gjNkK0tTZKV1uTdLS34vB3kMTuLunAIfANkLJUYQOMShLTVBEe3bWyhmOqZnDKyatRrLVbheSGEFKCiYsfzCkthIVXQOvS6tYb0i6eF3qIz5+liTDHVtw8Aj3J2CDC0xQ2oFJmCjtcp2Ua6zTnF1agoBtrCCkxxCkP8wsLcLMC6SBEpMgj0w3uFz+ZlPllTnj1dNpJDmGhRPhQlZQPDvTKzf4eqceOWeOFZylQ4pfZUDLNluA2O5EhsiD4YVKmeiM/+ewLHEAAKfovP9LNKI04y/Y6naucGRl7YwgYAoaAIZALBAqOGJZBAlWNca61oUYG+nqxA3ZLVrAzWQc/XWkVDJycVqN0CpJBTmGSHJaUHqpyZR7HA36I5xLZwiL9vdiK6tc7wNRnKfzU1NZhJ2eL3LjRgx3NN7CzeVhuDvZJR2u1KtOug869KvwqKysRLqVhiAdoc9qOJGocO6QnJ6c0bKYBMeGf0iSkk+nDTwfsoIgC8kcXblSnG4ZIw/vcG677g0DQTfli7R93sm7t7ckG1kPOzq5Bx+Ai9OE9l2c4tWV0ZBzTkcuYFo9hWhxSWHiM7e/pfYTTwwExJPGjJJZHclEiyB3HugIOcTHbfFIc8J6qn6NQvNyPMhzo7ZFarDssd+LT3Gf2GoWotULrULpM8S1rEa4Em0bbAFAHMdzC0oofHvwIJdjb0g6dkZxKrqmughJslJth7/Cyv4aAIWAIGAInIlBwxNCntrGhTu7evgVF14vY/ToWEA9HPbwbJVcYEI9AEnkUHQdJ6jIshx2lhToYYgw9gAQR6/TdD4Rlc31TYlgnt44dtmPjkxhMH0sTdzM310lXR6v0Y5PEQB/0JmKtY3N9pTTUYD0iBuNVSNK+/e6BEqotnO3KXbuUptHoOK1/OHhjoEaaHF3Ek5JYdRb6Q8fqIWSXu1sK+raQx+nZRZnGmstpbJJ5Df1345PTMofd3osLq6oseR1YrOHEFkpDS6B9mlPLXDuIjCFrlMiS+IL+AWCu4yyDmxJOJ2seKaFlbrE9Av72QTwpWSQ55Oq2mmil9AFLKigvLy/Yqqb5K+Q/rCWsVc64O53WxwdQGYh7BB8x/Ajg2br7eztYAjAi/+tf/10O8b4DiuHrocapyDYq+8za1RAwBAwBQ+CSESjY0ZrHflFH4ZNnL0BRKCUBCYkfmk4JCZDCj2utlIoox3JkzAnxnAPdrAIiA1qjUhUyzD0Qxb2DHdmCKpZFTJeSNFVgqrMWCrO5SaUXU8v9/dMyODaDqeY6SF9qpba6WiamZuX7H5/IOMgkzwFWeuTG6aDYggdNnEu1e+Gkim54zw8ZZKhcb7a2tg4dg8syh2nhWaiVmeDO6clZkMMZHE3H00hmQHDXZAOEkNJW+uPmGd5XQCLIFZPcBVsSrCHUKcsAW40jyCmJt1tPyLJBXsEQD6D4Grwc5FwkCjybUYY9He3S3tKM9YcFW9V8jgrn6qV7irv+0XJKJJDUm+Ud/EjFwQy1DA6wGQW7lL9/+AQnBzVK940bcvtmr/R1teqHkqP5iZAK7Y7Cdd+kmEd/z3Ty2ZuwPe3C77wbu74JCKTWkjchz5ZHQyC/CBTsaK3EEBLDzi+/wdF3GPSwZPDwyEmySPKcwTUghpSYJA0POmoGNnhH4sOzlp0NhhX3X68U/HGaOAZJGVWxjE9MytdQpl0JctOGdYgd7W3Si+nQHUzJ/vjkBRb585QThsXhKXWI4nOQPiWIiJEkSu34ThOKa24NSSGlfaNI+yeffyU/QtXP01evQXzXZR3SzX2ontHNOtywAwIH/SZIuks71w4yHwcgd6R5JWB3cW5CHPkWdhTK8sQTZwOXlA5CisgXlJCyjOiO0tVG6Nbj+s0ubDxpwjo3TsebOR0BIIp/gSFLOlZd3EeRLqGogEsUFHUY+jLhZpM9lO88FJB/9f1DKIffl//6t38u7SCGlSjLQp1SZn2L5zuc5+A+aEoeGXf17gK//jHZUa6eGHp+Y8hVSt+8cLIpl3gte/NgylOOtc9iA82mGPKUFgs2NwgULDGkkt5OTu1ik0g7iNnS8poSHJIR1kCdqsVo4nddHhs44IwkRw37Ao48wYMOvf4Rbkh4qJD6kJJEEKijw10439JBdBWStRlMvb6eWdTQZrGRZWebZyIn4g4CDl0YeEJiyPjoPt+GWdzZ2ZV5TL+P4PzmJ09fYt3ggW7GYf5JjCNQEK5SQNz7duyhcch6qPxbppppd+kndUwY2AWvWA6UHLJ4cII11mu2yeCNPpDCWolirVuhEpJEXgrnLoGwqznxlAUFpbYKvSPbAXcPnEHqC4K/g3rM9bB7WFva2tYs1XU1cmfwhnS3NmMTUHZqmuLxX+GNNnvkOYFNKDG0ZD00YwgYAleIQDAYWGO8wjLITdQFSwwrcFpJBda4dYIY3oC0bpdrAiHN4wjgBgeOjKyIlBqmAYOv044iGkTIg/Mcd4owua6OGy0o5eKC/g3oR5yfX9LoKJ3hxg4OzukjdkE7IugTRtf+PhR1Dm9JvPhjnikd3NzEGcY4v1jKKgERRILMIDePlEE5skDCpBtHTksAPYXSjdvQEx5cWeCCMEEKg5dlWOPZhTOuhwYHsD6zBhLfJF+nRWrvT0Ag+QMD+AcV1++Ad14h3cWX0grW0K5gXWz00y9Vcvj3f/cX0oRp/VJUEred6oSI7JUhYAgYAlkjwL7e/7L2bB4KBIGCJYZKJfCnDZKne9BBuLi8KrM4j1epir4kEdGbvEHJ6Vmu3eLGi8ODXSVCOnWq8Z4cN98mSTHVgqkPRnJtPP4+d1lox5q+n378kYzNLsszSA13oZ8mxp05iJ9SVt1N7Obdg0hdPk5OiX/La+qUMKgKg2D4DBF/WC7d0B05dPOm1IAYmjkfAloyrngyBBBg79/SbYA/9UpyY9AhyppS7u+/+0Hamuq5oFTeuT2IXf91qpbpxOB9uHYNEGAN11puiBgChoAhcG0RKFhi6BHnZpA7OGf3x8dPvBWukIx5NhKyzdWtTouCFFLljZJDrr1TcoXpWOyujRPSU8aI+KDrRZe4xqe344nN7WBDvN57r0q+fvhUGrGDmroJY5B6cqMIFwPqejQvZlJyCuukfMRT7V74tGt6A+ah9+6Pd83iUKklpIPlUE3T2dkhAwN9Ug11KWbOh4ArFo9wujBCBeed8cqygLTbLbsolRWqItpch5LxakhvoXQcZ4lXYcd4HdbQlmk7She22aVHIIR5egdmawgYAoZAUSNQ8MSwoaEB5x/3YcdwnQLtu2XPC/1zrkqBpI/TyG43M3dCQyqj08qYjsU7p1g4+9jiXCyeYN6AJsZfZB9mOh/Rioi0YLNHL1TEDAz2y+6zV1DujfWSIGyUFqpKGajY4ZSyMghPDuOB+QT6a/zFiTc69V5Rht3bUezibsQSABxD2FiFM6x1Z8uJfu1lrhBAmQUEUXVM4oOGam242pVnWb96+QrEEArka2vkABup3rt9EysNcnuOeK5yYuEYAoaAIWAIXA0CBU8Ma3HWbldnqzRiGqyqqkqVMPMED5XaYRA8kVcFg2S20CrpxBirpA0PjIvkkMTQRRiQpuy4E3mgM5pohpVtyk53X46NHvwN4FjBt99+S49JW1xaUkXdB5wS51F11POohmkg2c0QrrfX68mJpUSSm1saQeS5g7sF5yPX1hjpyIDsOa19gQTetaL6oMLlg3v851pYb3ik4cICNlCBLFZjer8CEsX2pkYl8STzhWOQZp/NUPqZPubGv7q69F59Cq4u7xazIZAOAbYJ/0v33uyKDYGCJ4bRaBmUT1fq8XVt7e0yg/VS2zuxgBiCrKUMHskFcL5OXHXCISCdfg2C0EEpPs4GlrzE7ZJjDj8519yoAcepLCz1OezxAvdDt4bkl9h/+vTlC6jfGUdmcI5xjKpNSKqBW9wgdaE0uFuuSWTG8MNrp6jmtMxi6h2ko7GpSW7dGhZKes3kAgFXe9KHlO6dq5Csa/ic0Q8aumLt447yFeiw/OKLr1C0h9LS1i4/uTskd/u70wd/qbZBfWOd09/xyJNWNfB1uuwf92Y2hoAhkHcErDHmHeJLjKDgiWEFpkDrcLTajZ4uTI0OYmfyFnQOrugwlxg/clspw5KWcFkcXx8YfnvKfWi8I5fVM5NxVWv+ybFpbayT4b5u7Azuk9GxMZx0sqzTiVx7Fh9RwQJJH7ihhElwAii9C6XGP/tr6FXoltJVEkMeNXjv3h1pgjTKzNUhoHWMZatSbpYvSxrniGPH+jJUPz19PiL/+ptP9KjE6uoaaaqtkrqqq5bwoo5pU2Zdo8ltu3ZhXuQv01NoabpIfsyvIZALBNgmfJsNbkOPuYjBwrhcBMKio8uN+YyxRTCw1WAadwAnONy5e0fq6rnWECQEZ/pyWtSZ3NVCEhz/O2MST3XGQZpp5kWnp3nvkxy/OTWYrBzUQl9hV31U7t4akCGcIFOO532o2uFaQ6dTMBjkgtNkOF3uSGJW0cQdKzHEdGVra6u8df8tEMPm+Du7uSIElMOgXJXxs3yxkx/T/WWRSpmZmZd//Kd/kX//5Gt5MDonSziT3IwhYAgYAhdDIBhX7APqYjBese+ClxiympWBGHbizNfBgQGpw4kaEUi9eJ5vCadH3bEdOYSRMaYaz+JS7c/+fPEQzh4XXYL/4Vi6crl9Z1gmoepnBBsPeAye7rTW3dbBNx7cKSHkHHI863CgRqks7k5PfQXO662uqsF50/VYX1gt0WjBV60gj8V8SZRLvOiCZQH6zNfBC39L/YasBJSK8wCcR4+fSXnlP0vsT38uFRUg9NUVErUNQ8VcKSzthsAlI8DeJdEXXXLkFl0eECiK0ZtSrnZIovohNayHxJDn7sawq/II9vEBMafghENNqfApjzmNNseBUW3MraFBWVjfkM9+/4ksQA/kzvYBzkOmQUaQTSewdNIktYov5GJG/U89nPinMhpVaWFLSz02oFRIZVHUrBOzVGQvUVYsLhqVELrbuB0e+QFwBFJ4AF2GVN5ehi3Kr16NyfTMnDTjXOX2zi6JdDdJRXkUQeSrbQXpsoshcC4Ewn3zuQIwTzlHwI8TvgPKeQQW4CUjUBTDN4coaD6RrsZy6Wpvkmac3rBUsoyj3rCcnuNhan0k4YlTxkLsSC4nTdRR11xRLn1NDZhSvimrWFv26sV4oJOxQveXJKADYpqsQyBHiaH/hQhCQBZ0ql0rKvwAfNLKBhy5dvvWoPR2tEgtahUOrjFTEAik1DVsPCrh6Tcoy31sRAJNlKOtXfnDJ59D3+WW/N1f/rG8fRsn1kBySMm8GUOgMBBgPcZP+/uUOl0YCSzAVCR693wmTkvDiiSfEF962MVBDFHpaipKpKW2AkettUAy1Yxj6jaww3YP58KSnPha6a5sDu4ueWDzzURX+9EfB0nOueJe3+EaeHQFkQgo/uxjOmtJ+TjTu2do2YaYPqR0tlxLyLWG3SCG79y9K3M483lidAKbUEj+SApA/oAdqZ2XMnlS6K8Qy2oaVYIEtySPzJNfK8knum2or5a7w/3S09EsVZH85SldPs3uOAKu6iaXg9ZFknsSPjxQZzs3DB0cxuTpk2eys7mB9tUmNVBKPtzXJTVV5QV8nKHLoeY8OZvHwTCba4GA9lN68hI/VrU2nyNfoXqTpe/zxphlNLlxHp/5ySK4c0Cj5aDA4A/HTx0PrEFmgXpBOi0KYuiRq4D0i7uTO9tbIfl6qcqay8qwk1LJjdZJ/EGl1HrJP66Cet7IJ1eHuXnlUCIgTZFIOQZGjpBU5kGipC6cV9+4QlYIImRcVxWySHOb2oW5NAUpgftEOtN4zolVQ329/PSD92QeO5O//epbTCVuY33ZkRzEYrjfRxKwVpPnKWO9ZknpAVKE9ZtEKsAC21XwzJ9Lu8MRWAEfkkL+mhuq5c6tPukAaTdzWQj4uuRqE0m7M6yw4XoXf+EduGqHJ63aaCC7u/sygw+Hf/33P8gelmnU/M2fQ/rbJHVXuFFZd+4nUpx8hyz5jxS+CJpospucPhHDNDjmNA4LLBMC7Gm4eeqIH/Por6iP0/U/LJWzlv75y8/FcH7/mfKVG/sM+ffj1xki0Zxlmz0fLcqCgoL4mJFtOGdInzm5XASKihhGcYxXf98NudE7LhVQ4rxF4hJUTkoNHU0DfVE7/5zozikXdIMnd+ayg3FgH3GHM37s9/17F7Cv+aFCCVl5/6G3aW6ZqkRaXGp8IJfTgqorgVt3h9zqJ3Y9QGFGlpbXkUUnKaVkkQq8S0udJNGlNkijXlw6eat5CQgj/fFM3gqcttLaXCdDNzqkpcmdUJMGCLPKMwKJWoXyCsrIRcmK7e68m3BS6HQffzbWt+Xx01dSUYnTa6Az9P23b8n9oW4cm4dvhrNV9nCwObpPTrF/Yj30xtv5Z7teZwRYl1n6uKLg2VfFK/d1znaWebuU5sqiQL8Big7DscTd8elS4mdEZvKCQHERQwxYN3HM283R11KDE1HW13cw/nnSxYHC/1hNXccR7zT81xM7E5DCUiyCY+U9hMTsYG9XJWdlIDgqNWNnw/4mB4YpUmpIsWXugs0qZVwrVg9dkD3tzXL/3m3ogYzJ0uKypqyU6kuAheo3ZGLZthPtG0nmtCPTjh8v6Aj0a51v8KocZ0fX11VJe0uj3Ohsksa6QjpFIyuYrq9jlpu2jZOyWKJrdpcWV+XHH5/qBpW9vW0ZHOiSKjBDksNCMmyeOWqihZQtS8spCBRYNTwltdf/NYcF7Vr4dakt0lrldSj1oiKG5dhF2dJQAxJSL00N9bKysiVb25wCpgJfTIMmlUj4yVVa93VJR2A+mErl+kISoqa2FhCcclldX8OU2q4jP0lhJR7O9SXE6MPJSQR3KXdMM/VBcgr+459+KOub2zI9PQtl4ds4YpDTxvxRxQ2maHDj5YYucZy+4dQNXiAfSgxJHDF9UEppYbRKunt6cWxhp1RFK1SCeCmZskhSEGAJhjtlPnsTvvd2x69UYXOIHcurq+vyamRMvv72gbS11Mp9nKk8dKNLWxiX5JoxBC4bAUqmStHnlOgPG6Y0AW7G43LSUsAVXwelcNt3PUFYqp4fjHycvPLTM3zNT4wW6uUgUFTEkPoM66rLQQ6roS+vQWbn12RzexPVEcRF158QNFRQX1+1LScqrK+8KvEisYG0rBKE8EZfr9TjCLcXL57jPNkFPSFE6ziD0zAKuFNgGs9o2tva5Ocf10I9ybw8fvQU3HgRUqJ1kD0cMciOFx3MIcAjYi7jEAlCunqkG1BIDrEuEUrFj/bhBmsyy7BGs7KqGvgNSGd3D3axRhxcZ0yPOcs1Armpp/w4mp9fkO++/1G2t9al9O//s/T0dkoUwXOlqRlD4LIR0LXMR1j/rD8/peFmi3x3f9lpKqz4wu2SiCTEIPlKp4uRcfmfi9UTxHzFa+HmH4GiIob8MCqH5KoJmynu3rmN0xpiMr/0Ms7h/JjlqQ2YjDYPV1HdJglW4kboQuzswpq7W0Ny+/Yw1t81SzWmWp+8eku+e/BYz5JdX8caPAaI+CgsS5ikh4R1NnfabnMQTjZxwm0URK4Vp6H88c8/lCYQ6xevJuQlJEMvX41gx/KCbG5u6U5VXdzNKeQUw53JZdykAjLNzSilmF+MQn/hjb4+VUBehnWfZooXAX4YlGJpAKWCB9ictYDlBiVH+/LJZ9/omty3bg9h13mbVKJqlJnosHgLughTzj68FHWxVGc3qImVNm6t4UV7UnbH2tfrNbs/7iM6Oz+5cs3+2BsnO/U58UTNPXs3+bhSoMBxluOq3uOqz/mPOh/ZsTADBIqLGCLRXOvUVFcnd27fkpHJBXnw8CXpm3YSblcxviZJCCH50rGLUw+4r8SAF8UaxaqqSmzA6JZ7OBHkI0yr/vSjD6SjPiIV2HgxPHxLFWjPzUzJ2NhrVYlDSSRD17pP0CBBO28nQu/OIMWuLXmLS7lWgBjy95P7w3Jz+KY8fzEqD3HyBVXNPH32QqeXt7Z3cX7uIXTcUZ2Ja90O3+AeD5xCLoX0Fhu6paamRnqBZwcIAzeimCkQBFyhnSkxdKqGxBDlyiGXxyeurW3INlTYfPXNAzxDQlwRlSjOVW6vjboPBO8vV9d4QtIHmIuxhmGcEk36yM32ShFgnSzDIpdSSAxJEHV5i5bk8Q/YbBPqjow8my+tg8EfXuLjQgbvYfKWwcnFrZmIYMwjJBzvThpgclb/GQ3iIj/VaWtcWRocd3MWx8XRsRDOgUBREUOfv7q6WpzocVM6H73SRkBCqGvgOM15iE4DP64djIAMcscxK2pvd5sMQwHzu2/fl+GbvZAStkobVKs0N4IwcvMFand/R7384r3bWGf1N/K7P3wuv/vd79EdUdtfqaq0YftzvDCLzigkbmQ7cuJHvcMDm8/lNyGohJR65Pn2jU5IEKtl6Ga/jL2ellcjo9iV+lwePXqGdWYbkCDuAl+XRq4/ixsQRp5GU1NTjd3IjVA63ow1n3VqF3djN1eGAEuKpear3plqGDwdoZM/xBIBDsLs7fldQLVGYxNTEgNRrMO63gq0q5q3hvChVZvT/DHN/KkJEhyucv5VTq6M6EygwB3cntVpTtJmgaRFgIuFyqFKK1KyD4KINdHKPmh7cePbSXJILHX8tPDRIhARl9KwfXBVOy1c/UykwDl1/rwt/eSaHGo8TKxLgG6gZLoimLEpg+QE33ZsvumNT1j6t1nZaj+B8DjWqi5hyGQqKXzAM/6bKWIEipIYVlPq19OBzRTNujt5d/dAdvYoGeQUgyOHVVDS24ydsjyRo6WxHjr2BuT+3Vvy7jvvSF9Pu7TUV6ac7IApakhCbvV14qgw6DaM7crS0qIeF7aIKTUdNNmDaMPin0wt77Ta4P0FLVR7JW93mt/cvOc0IH/RxlpMy9dgWr1LBrDOcqi/R7oh+WsB2ZuampfZmUVZXt5QNSbUc8fOh0a/3ksj0F1YrwrH26Giph4nZbCvNlMYCAS1SxMTvk9NnRaZd4Crm5LiwOKI4RGI4Qo+Evag8/IrbEah5L0Va3xLSrqlAZoB+EGVU6PB+TB9anIXgw85G0YRjL+5S4SFlDUCzVDSfwcf9qxvPd2dYCP46NfNcizReKlmHS49sPqDvqX4DZ6D+s0ZlE2cEDQ2NqYaHagYnvXCNx1NA9xyOtURzUR4JIfpzHkJowbHvlijQDtFG2W85SCGza0NMjDQjXPrcbJVKHXh+BMpC9ue757CSc0Hr5Dm3hrok36sR26A8MZM8SJQlMSwEmplWppqpKMN57u2t0Bx84rs7m2A7LABHql0owmk5607N+WD996V9965J31Q1tveXK9SrkooyuZGlnSmvqZS7vS1y+EvPpSauib5x//1L/Lpp5/DPXY9o0WxPWrDzGXrSpeQS7IjQayNYKq9sUZaq/tloLdDfvGLD+TFyyl5/GREvvj8G3n+7JWs7K8BV5BupIsEEAJH4N8sfV2d0gxSWIVZ5PN2dJeUVYvmjAiwjFnQOsDhD5dTbO3syYMHj7DMYFcaMUgfoT28O9SP8fkNWT7gupZj9OGMkJqzCyIwdHNAmptbZCe2J3tgaZRrH6JDDorl3KFrXVffiQ5d7RKPGsfmzpG8nlqU//E//k9ZWVqOSw21oXAClWnhwEB/iUDdc45rDTdPUs0a43SSUyyximDmqyoqb90blv/jf/976elqPxYrkxbK1rkxS/VIFcDMcylYYi10DTfX10othDdmiheBoiSGZZjPrcaxa60YoAahtHkPevm2cEReIyRYba1NeqzX8GCv3IOUkOf33sRXTCMIHzeYnGYiWCdXW12mBKkciqHX15axEP8IGzVGZGF+Cd7Drf600NK9p/9QGPzkCj+n85JHO3YUKkEE2Y7iV11TJS0tTdB7iLVkjQ3SBoniy6EBrD9clMnJKZl8/Vq2d7ZADA9xMkar3OzrRieANWdkzWaKDgHWPi26UJVkJtwjB14MwPjHeeV1bE4aHZ+U3/zhMyzRiEkdjsxrb4buylqTDuS94H3z0gLzhZYhVu82zeuUYk7jojCt6rBspQr9DHXQssJy7oJ5cdK586U5Exap9nxe3xUo8scYgjTodDLaA4mgThVrkkKgJ/WFIfvzJTO9r6DRgiPq8iau766srIDApEFuY+Zn8Eb3MX95SklcWEKBAfcA8ERU015wDP6isihKYsgKyMWuLSCCwyB/c3Nzsjg/K92drfLh++/KX/zHP5V7Qz3S21or5Wgw/Kriv2wMp8ua66uwXvGPpK6xXf6v//v/QRyL2QRxzC1TwCnpBA9kl5PaDR3zdqkW1HfIhj0IZdU3MC3xzt0hmV/ckLHRGfnssy/lV7/6lczO7oEnxORGV5vc7O9FZ2lfh5daSDmOjDUwGGdSQmaNTUhluDFleXlVfv3r3+I4yi3p6mqRd7Fhy4hhCmy5fHRFoOXAYNl/6IxF3Ia2x01h9SrH05etTRkWrakS/mw95sj9YfkRPpyBP6ZLKbFkIfgpYl9EbhMLn/Js0Fg5ppEUKjElDQM+FSCG1ZgNq6HgRBt0ntPhg0+ZNLgEBHzMds0TAkVJDIkFK187No+8j2niVkgt1lZXZQAbTAZ6u4SnNbRiapTroc47vUl/lIL1tDfIR/cHZGPllzjho0a+hW631ZU1ECN8JtJoA8zUFNA96yt+39K9764D+0zeGO4VGZ8k5p9rVmrRyZS21Ei0rFOqKz+U/hstMjE+IWvrq/LR+/elB2ScX6pmihsB1kytyr6KJmWH5JBK5Ck4xICI6vxqZFz+4f/7R9n5sz+VmupaSOSrIJG3D4Qk2Owhpwj4vimngWYVWImSLyry53niuuYajSYxxlxOCrkMqgQCDx7juq9Tymi7aJc+dl79fVbZM8eGQIBA0RJDpp+E8Cf3KuTdt+4qielsiOr0Vi5Ltx1rGeuwkLes7Oc45SMqi4sL8nJvT7awEJnrXJxxU27heBNyFjZYPnFYDX7qzT+HfRXWPYlCBcSHFbUVkApVYN1KIySyb8k4VPnMzs3LENaYdbQ22jRyYRXbxVLDusmqmWRoiR9Jodb5MmxOmpP5mRmpq62X7t4bMnyjB1NtaCc6UCZ5tgdDoOgRQNWHwccydLiWo54fYJe+tgV8OJ8+G8X2Q3OsYTnrLP/yXPtyrCncR1s7CDYEasgkhy6hWYZozg2BZASKmhjWRiNS1sz1Tdyij1222CqfD1OOcPu7mmT/vbtY9Lsnf4DC308//VKPk6M6D92NgR1yNK7p8y9oI6WKbKi+X1AXCVfukW6dr/jrAr3hfh0IYaHMuhnrOaulDusPdVfqsfwVaAYsWWdAwNfFUKHCirbUa0m5NwfC/SPUdyzw+vyrh9B3uCf//b/8rfyHn74vDVifW8mdSTkzJ4UVSmNSfI6+Jln5B2Ykg7d01lz54ezpkT8zbyIClJIfYq35QQzaGSClY53g2myK2dnFH+djQW3i13XcOBFB/PG8N4iMu6JZH3XzCcPRdDh7J4Q4b+DmzxDAOtFiBoFTxfzl20SwfoNnNEcGu/G1iA0s+EpbxJFhE1OzOHllFc3TN0U/iAXPJZQppg4m4Wfeh5/znZOLhU8SyINPGkAI+TPzBiGAwYjrmTgc6QYA1NvYQQmmlKdwfN6q9PQMYrdym9wd7EBbqZII1/WGx8RzQXVSACe8446E4yO1S8EJ3tRBITVHn9ZCStO5yrH4PbE6HYEYcvr2CPpyWTTuo5gbYVwv7+aF+MYXnLv3TwkULlag9M22qKEEjcxRTiaSv0RMdmcInAeB/LOq86SqQP3UYJPFUG+7xD56F1+LEfnX33wC6eFXkJ5g3yaUauM8MXQJvmNwVydjQSPGY6K9Ju4KNKuWrDcaAV8/eU187BASlcXB+gAVmjWcw9PWNo/N+wrTawdS+Xd/CbUZN6SuEidVXJwZMso30ii2wNmXxBsJQgFl2vXmrjWQALrTRWhLGugk1O6vs0uQw/xmwrVCJsLHm9/4LPQ3AwEjhlmUMzXL19dWySCUYPNYuK3tTUwn78jI+BTOlV3FlyOUnlKdghp2F7xnd0E5i+tAkjt6PFl7VmzsT6EhwJrKyqkyQlx9zXWSCr6hcILSkn0QwnGoMqqAOqgOqDA6ONiT+8N90GmG9VjUX3FNDFt0AodLyFQAHT8qwybOAVLsvRtfUv7ZrrlBQOHG2oIEEcR9ShnwMZkg5ibudKGkRJ3OidkZAudCwIjhOWBrhvJsEkQOkXUNjfIP//QvOEJuRRVAqwpoJYdotlxjyEVKMCSHvOOXplNz4Js1bP2turQ/hkCBIADm56pmZqpB0nIAifnG1gY+kMbkH//136DnckPacIJOhAv187Ps92oAuoJ26pF3n5ahbCMtvnRCtnabJwRY9OzW9bM/qAfuwlJw/9iR+6c8JcOCNQQuBQEjhueAmeoCyipKpQ/qcfjJuIlBMRqtkh8ePpOl5TUlgNqF6Ockug9eUz/71ZXv9s+RCPNiCBQIAqzFnEbe3NrE6RCT8t2DhzilolF++u5def/eTQymWJsaDKYFkuQLJMPa7AXAK16v7MY19aR+7uPe1QQnQfdvSdedQ/b5+couAuYaw3D4wUPYKl+xW7jXHwEjhhco446WBj1rmJKRqppaTCcvycbGuuxhkbLvLlzwqaOiNd8LwG5eCxABLqPYhRqnhcVFefj0Kc5W3oOqI5HhoRtShSUYFVQ0f2q68zmYnhq5OTAEMiLAuqs//lESRmIGisj71PnkOCOk4zwYRMkRREeZECF0M1F5iM+CfOMQMGJ4wSKnRv4bHc3y8bu3ITH5T/LJl9/L19/+AD2HMUyxIXD+1MRvvIVdDYECROAsg9nxulxKfW5YJkHJ4drquoyOTcjnX/8A5edV8uHbt2V4oEc3o+hUXLpcU6LOgfYM9DGd92zszpLDtOFpts/tO22QZlk8CKTlf6y2qBdOjoi8sHqwnugSIr0JLHHJoVESqPVR/wSJIFkNnnMYlwX15iFgxPCCZc5p5VasOSwv74Xyn4iUQjqyuIRzhafnZGV1K36OpOstrNFeEG7zfikInIX8pK/Lh9B1uLW1gxMZFuT7h88hRRSJ4szxpqZGaaquxLFip51XTilMOP708ZwXBg35nEE60hpO23lTYf6KDQG/Kojp1uoT1KEEKQQp0yVDqCWsIvE6lvv64uN35NBHRFIYjpcpNWMInA8BI4bnw+2Yr2ocC3cbqmwOPnxbO4jfffa1fP751xggKUVJNFr7oDsGnVkUHQJ+sMNIhArNaWSezMV1hKVQ9M63+7EjmZlekJ3tmLQ0N+PDKSof378p3e1NRZdbS7AhQAR8rfdokJgpLVPpYOpb7ypPV43bk0LEETwHKcpTpBbsm4KAEcMclTTPFW7CWcq3+rqhEj8isVgM5wlvyNTkjCzML+nXHAdQ/ZRke77kfiRH2bRgDIFjCHBcPIKkkP8oMWfl5jKK9XWoc9rcke9+eIITc3isYhXOmq3EtVIiWHNoxhAoKgTQZ3vJYYiSBeTQdelJwu58Z47tDoSQRv/yj3tUO/tjCJwXASOG50Uug79mkMOfYME9mWC0pk7++Z9/JStYkK9H5/EYI23IbL3GDDNAaNZFhIAq6uDaQBBD1uiSA1RxjJ6s4fv7B7KHIyQfP34qWzvb0treKlW1dXJ/oENqq4wYFlExv/FJJSH0PbYqlcYDSWDAy1DfnQPv5o0HzAAoagSMGOa4+CgJ4W+wuwPnN5fJzvoaTkkpladPXqjk0CkM9pG6Tzw7+NzjYdeiRACjZhnqOukgz5M9PDoQ8EOsr4UMEe+2d3ZlenZOTwk6PIhBfc0HMgBVT6311ZDA2FBalGVuiTYEDIFri4ARwzwVbVdzvbRzUwqmlevqGmVtaU2W5hcxmZxYBcKBtNR/cuYpHRasIZB3BLAjmbvzSyER34GaGp6EAk6IJRVlOrXM01HW1jbkD598Kqtry9LU2qRTyi0khqmJs/aQiog9GwKGgCFwqQgYMcwj3DxkvReL7T9++5asLf6pNOCUlAc/PpT1jTUMnIcYN4+wkRkTExl1eOQxcRa0IXAhBNzUGfkf59MODiElxPWI/PrrAABAAElEQVQIR+CVQHpYynk27EYpxfMRJIiH+1hhi40pM7ML8s//9lvZhRQxWtMg7XUVmgptA1isSLf8OcbIOI5Rx9NTfYIXpvfEIDVDmaI4IeBMXsz+WiDA7xVfNfhp7zeeuAUUiSw6N94l7flZVBr4TXWd8JfNHeMuwSwUpe1e4s6aqfXaqmg2UJrbDAgYMcwATC6s2Wg7muqkGio6DvZLcURYJY7OW5OJyXGQwxUKVDBwopFbY84F3BbGZSKAOsthjlJvDoP7+NDRAYvEMPiHCwzeH7htV4eQKi4trcgXX34j5dEaae+9Je8MtEk9uKGeyMwwEQ6nokscU8yYo9PaTHhoDgdCfxnfhR0eu9fMHLM1izcIAVQcEkRWIL3olbU9MLRMNbpjOTjQMPCX6iTbZ08Gk/xpg3AtL8neHgyBcyBgxPAcoGXrJVpZLnew4F7kHTDBiHz65Rfy+Re/xxpEhpSuN8k2BnNvCFwVAqCGHBn1XHCQQx0ImZZEvS6hHhs8cno5FoP0EDePHz2V2P7/K9v/+U/k/t1bsnMANxjcVAqChsE1iwzhMBhTGaIZQ6CwEIhTwszJQiV27SOzE3tjCBQaAkYML6FEqMqmrbkW4v8eKMGuxLTbjiwuz0hjYyMGPr9T+RISYlEYAjlGgOQNjA7/OQIG9yFS6F/regkQv0OIXA5ADmemZrDucF3asN5wBzPH85AkHkKyWAqpIjdr0ah0Ru/sjyFQaAicgRT6JLtG4p/saggUPAJGDC+xiBpqo/LuUCdUe/xESiuxKaWmCiSR61UuMREWlSGQNwQwWLIy67RWolJzWrgE6wvLuHYC5gAEcAdrDGN7u/LZp1/Iq1djMj83j/OVdyFQj0gZtGXv8cgUTifrlHLeEmwBGwK5Q8BzxUTVz13YFpIhcIkIZCSG++icd9E5z0MH38zMHPSQ7eB4qxhkAbqXFknkFBIX1frWwFS7FhG3id+EcpTSaLyCzpCLpNsU50nv8vqQLu3pIjxjAt0xX5wqw4kQkI6sr2EDClR3HB3uyyff7Mj3ODnFzTkkItY7nZrzK7mSE+BWd8HujGlI9l04T4kcJ6fpuL2zcbi4bCsHgTciRLU/kEmpuqCG+jppbmqARKpVqqujapd2bU5ylPZ0YQRYOqyQ/soAXbkdYrcy71lmR9issrtLyeG0rruN7WE3c2wfEvTADaafi7xaM+Nmrh0Cvlb6Op6cQa314aqf/NqeDIGiQCAjMeTJHcurK/Ljo8fy+0++kJn5BVla2cCwW4bdhRG9HmG93BEkAb6puO7fDc5uAICNs3RgwKEjgs6Hk5R53/5d4FStE+/Oi6aGEE5DPKC0lom3eH1a7AzhdGkfXWGQO+T0mCOGJaX72LAZk+6ebj1D9rdj07KyvI73dOPcudiRAnjXgRSpiRNBuCKOTJ8n1v4Kq7wZl5PcBg9ENH+ZwCYvZrzOkYtbCZ4mhuAQMVfnSqE9rwy/Kmz2Gb7ZL2/fuyMfvf+edHa2ScQUKue24E4MTUsscOFaEevnAfoUSg/L8RHEvZpHWEaxubEh21vb+EgiIcRKi3J0SajwZZFyXYvI9YhmDIHCQUB73cJJjqXEEMgDAhmJYQQdc31dndwaGkJnHZWRiUkZGZ+Ul6OvZXpmUTa2dmSPymyDYZmduXbhJCw8OBWmhFNHZDX46cUN8XjjBwu6Cu79bcC0nC0tz2f80HTRcM4Xe8iXrjxmaoKTHrjjshQDZOkeToLokJa2DqmoqMfReXPy8OETWV2BJBGDYSkkJo4AkfQAJZUcunDjecJNmCyGYs3PLeLzuOYiAp92kkO9j2csETpV/rDy6BXWdKcbFJw1LLhG80AacOJMW0ujDA4OyNBAn/T1dEp/d6c0NdZLRXmAfSLY631HbPCvVDdxgC6jPR6AeJVhmpZqLnif+UMimxIOF5hGmgZXhufCpBobGq6rJd/js1J63FMRNl3pZhN17sLOvZQ3nGZNTvIfl9SQHRN3ip+Qa7t90xBghTlWaWDn60y6d28aRpbfYkMgIzEsx5d7eTlUrdTUSv/Nm9IzMiHNT1/Kzt6BLEG6tYKF4xsb25hedvrLDkGAuIGQC8gPMC1EU1pergORH9jdgJ7cUMIDFO8v2gdnaqaaoOAPyQX5RKpJTlnq2/M+M1Qo/4WUlZ3FwSGn43cByY7qfSM5vNFbI/W1zfIEp6Osra7L1vY23MMPFuK7NCG9JEhXbDQFvr+7SFoQEMuAxpc3n7kxIWxYX0gIuauVeHhDGsn9CeUgfBGoRykDaW5tdtPGP3nnHfnpB+/pc0NNVLAhHO+vHjuf9su4KilEnisrKiRaXS27qE/8RUAM2RYpqaPOweOGOGWDVTiMVL98lxIWCw3WBzxImW9BDB3xQ4ox80CjAsK0adPXef0Tzk04okz2YTd2f70RSKnJQWa9bUrdj1cY3ng31xsfy931QiAjMfTZ5MBcgd68t71Z9fG1tbbIe+9/IKOUHo6MyfOXo1iHuCQrIDQlnmyhk3ckkFcQHA4ICIdNxLWZoOXgwjEgeMLbizcihpUIz+ciXciemjg3Pm0XT0EizsQdQuWArHllDJz8pLSkTCogmR3uaZGbbfVyiMX3n33xrXzx+Ze6vpOSnlJIXU/T6ZaIJ793uR6vWQK+rNydf3L5YHxKFChhomwaWPB3gLWZJDndXR0yNNgnd4aHZKCvC1LCNuntaJOOlgahiqAKcA1PrfOLTOGFzvbX3tkpb92/L4uLCzI7Mwtp9IpsbW66tqj1MRnvfOWC5Yjo0jfMfEVq4RoCV4DA5bSoK8iYRflGIXAGYgg80Ks31dfqdB0Hm5uQII5PTkPS1SWtGIRHx6dkAuonVlY3ZX19W/awfo67bSkFUIkAyGGccGGUcJOjCJf3OtWaf8xTG2xqtHyvY1eqw1wkDQFrsBwddYSk9IvEkEeJlUlHc400VddAglIOm0NZXpiXSeC7uLwCj/TjJC0uhS6h+UjmSVklNvFCzEHk4SDC98lpgBSR9QiWdBOtikp1ba3UVFdAIlgvb93ul3ffui3vvfu29HS3wq4WHzGQJCrGySG9eU9HOGmnQYaHh7GWtVO6utrl0aMnMjWxhzYHNPHDhHJQMU9CR0s+cJC5pE4Kge8YpZliRoAFmFoXrFCTStTgSILDHooXgVOJYThrJHlVkSPpaIhKfWWP9Hc0yUfv3ZGxiRl5PvJavvz2kTx+9goSilXZ3t7RQV3bCk9FCAIKTx2Hw77ce6Qm3Mf5yJnIdPb+/QWu3I3sBkdGQAkq1nvxqhGWQHVNhdwfbJfSg3ckCmnYr37zO/kEqjzczm+IYkNTqamk9gLJOrNXX34syIvyrnhYQa0gIukkhgoYQONUMiWELW2t0j/QLx++97a8e29IbnbVSWdzHc6irnMSQmB50bSdGZBCdoj25qZrsUMb0+3vvntXamreRYoPZWN9E8sVVqAuZkdKoFTa4Z4pM3yf2iASpZfJl9lfFwROKmu+C/+uS54tH4aAIZAdMQReEQ7SFRHs/IxAglglHUct0gpFzV3tbdLYUCc9kE6MTc7L1NSczM3OyCamrqizLG6CvsZdUgeduKtLuAkSEorpuE3o5blvw1PoPpCAHAakkP0rlWA31VfJrf4uSBEjsrO9JltbmzIOSezi8qp2wXTuB+qMaw7Pk4mzFgPCJvE6TxQ+5/ErCJ8LJ54jvAqHfIRNOdgAVV8vra2YHu7skMG+Hhke7JX7925j1/ENaa2NSE0lybWZMAJE0RcpP0g6IdUf6m+XuY9+Av2A+/LD99/Lwtwu9uxw81gC9bA/FrQvmXDYeh8vJh9L3OKYU7O47ghY2V/3Erb8vXkIZEUMU+Hh+sNKjA1dkNq01dfIwECX/Ozn78vTF7Py7feP5LPPPpOJiQnZ3dpQRsGBxtEkDiinSStSY/ODUKr9OZ8vtT9D2n188Ww4DKh7L2xaGmuxEaUK7velFqToH/7nP2OzzyLgIpGipNH5Uz+498FpKAyLFklBehfhWPx9kkNvmfmKoOI+4jdwflIUPrSwe3pBfhgYawFv9Ko7gpxDPtdU1cjwrUH54P335Wcf/1Ru9TZJX1s1dhmXY+MJFCEbJ/ToJl3d+l4UCssL6zNrcR53X31U/vyPfopp+DqZm56UFegnPaDyANQZbvpxHxquNJLqWFLIoQctJsbhyiv0xm4NAUPAEDAEihiBCxFDzwciWCfHtXJNkCJWYtCOYq1cU3VE+jrrZPz1jExMzmK6eVKmp2dkdW1DN1YoyVHgfCggB0p6MOGFwUwpD58Tr+HaP2SPeNin509nDuXMY184Fh867ZAbXDQYRh4Yp5A5OVdlYDv89ffibGV4WllZwIaLI3mO0yFW1zYxgEOPJIPQYBBogBmHdKq0SYzTPi3+6mNNvbr0JFKV8j6ddzpOtdfnVMsgLA+4RhKUM6fGUc5MMPejBnvapbGpERLCFhnElPHgwA1IUHvlJtTP9EOS2gJy04h6ZeYMCKBeQLiPHdmU8gs2OZVIV2O1/GS4V/7mL/9Epf1ff/0tJPrb8fXA/O7w1RPe1CTXC2/r40+tCMmuvSu7FjICVmaFXDqWNkPgKhDI2SjLIaMCg1EFdoM2djfJQGcj1IbclanZZZDCOfnNHz6VL776FkRxSpaX12Qf+mxVUoF+ibIwN+QEA09gR9ITl4mRAF10cV3QBzIWPwCeBfQE2crsWnOQIX2e8DKnmluNXDMJXuTsUkPubG2UpoYaqAPahv65MlnfcFPLMW7GQDwkh4QkzNAceh5L5tFRrtSwT3x2gYScJMLzlppNJjswLh3+6fhVpVEB4HoBY+G6QcLBSznYSwRrLrlX+0Z3u9x/6678p//4Z/LBu29JZyM2nFQyH2ayRYDlgqoDjEG+8dAEQfTdG81S89d/hmn6Mhl59Uz2UL9iFB3ivVcZE47neN0PpIrqyFcCVhp/733T7izmrO7OEpa5MQTyi4DWVlT1M9VaNgltQGdynd+EW+iGQBYI5IwYpsZJSUUVJBCdjTVSE+nA4P4LuXtnEAqyZ+TFq3F59vyFzOE0lTUodOag4sgTKSJbHf6SQbBhaRMkZXDGNbFzNDQfAIOJhxtYht8F8fjLWWOKE9iULsMH7aLkX+aV+WPOjpMuHy+vlMRSYsbpwL29Hfni2x/lx8cvZHMbO0spZzuWOGfh4gT46uCYo3AUyfdhFhB4S+TLhUoPfJXMgb3jUFzqPPCDKeJDqN7RKU7O/2Ka/GifeT/E1Ga19GF3+y1IBW/fuikDkJT2d3dgrWq3tNZVqKQrOZH2dBoCDnr8VRYelEHgqQJMsaOxSj68f0tW/9v/Jp988bV89dV30GvIDzV8rUEirSbZW+Dbl3PwmNZN8M4uhsA1QyDUu12znFl2DIFkBPJIDKl4GFLEmkppwq+1rVFu37kJ6eGiPHr6Shqx0eLlq1GZeD2NjRZbsotdkjGclcpTGTBEKXc71DVnHKgcPXFkxDdPf03OkHpMsYo/Jg1keEhmN3FnJ4aRcJX5LhwuyZb/IWBHCpkQr/QxczBl0P/Y3d4iVZDCxoALT61YxRnLkzh5Zm19h6EpUgnyBkxUfBfkjfealgxYMQ1ww9S4L9vktDhf+jb5BZ2n2mi8tA3eUKmlemVaeE/S4aY3K7GppBJ5qqmqkm7oHXz77i1IB9+Rjz58T7pa6jBlDNGWmYshEJBCN0WfKMNyzCs3RSrlDjbvRKLVEgNhn8ISjyVscFqDqimtS5jm1w80X5ZJKQnaohYuyzoRdpIze7gGCITLNk1ZB039GmT01Cwwq5pdD4m/nurTHBgCxYdA3ohhKhTcpNKINYgVmGZuq78r925h9zLWH754NSWPHz+UZ0+eqiLe9Q2cCgLP+xjYuGuypAy6/cAN/Uo0R3y0ibootIGGWmnwSi8ha3Uc94YXfBd/dkH5v7RO9erfnX7lkEppXWA8KVRpHEJVLeB6UizckQCfHhOlau/eGcJmC6QMg/ankPB8/fWD4PQK6EOEnRvQ8R5EkFO3LmteJumefJISV6bz9PhPBIuBxUlhKN+aAobtyHAEa9xIiksgLeztwe7im4Py9lv35M7QgAx2tUg7jrNrbIRiatQRM7lBQNHPUPQN1VG509smqx+/h/pSJv8O9Ug//vg4KDU2uOCDQZPC+hR+hqVWGx94ujqUzi5Tvnw4md6b/eUjgPJDsYRLXZt5kBD97jhT33H5Kb+0GH0Vt+p7aZBbRJeDwKWNwlzjVAZyEK2LSkNtVLo7m6UH0qL+7m7pbqmR3tZ6SA8nZQonNCwurcgSpphXVrGbmcRCt5+61oenABl/9UD5VuqfeU1nF36f+T419Mwuk99o+pQEBvZxQshnpif40V4j8XaB+zSXCuzAbW9pwiaBQUz3QQYE6eHG+gbWby4BJ2JE4ySrJI5cg4j/Lir25owio8F7TaMmJnDlPPBv2DZ9EHThfyEXJPb4x4GlKloBtTO10tIE1TPNTXJ3eEDuDQ/JW3fvYJMNlKSjPrxx5xmHoMrvLUoxTSFWcqMYfm8N9aNdVsgqdr5vrK/L/Pwy1CRRvZQn+fCs/lkbYOeqBu59oP7qcxF34C3sWqQIhEnhsT4i3McVaf5ylWySZG0Fypyt/ucKVwvn6hC4NGIYziIFXxVgLh3YXNFcXQmJUbP8B+hYGx0bkydPn8tX33wvD588k7XlJUcujnDgrbY8JBftzknkaKGWuAaNMbi4jQ2OmPhX4fgT97lsxC49SZ2ppsxPGQdpjSfZkaZ42hOJynjXCmL18Tt3dddyJVS5/NtvPsExZ48gOcTUHzrqsMLsjIEkvfCJoSWx4HMyliSYYVd0ecx4r/oCD54U4sqpzPq6Wrl/Z1g++uAn8rOPPpCe1jppx9rTqigJYQRrKT0JORayWeQZgU6cIFNbVYm1vh8jplL5zW8/kYnNSUh3eTIPajOLU2sApdKUcLOsUmtE6rOvELyaMQTeJATYFqzev0klfh3zeiXEkE2HH1dcCM9fZSUkSrXYpALJUjOUZLc1N8sQphqfvRyR6bklmVtckWVID7e2Mc0MVThuXHLroHQZon6puV3OGnYwcIVPWcmmuaq07UKlndwxONJ2PEClrll8eZfj9I9yKHUexoaUslIqwcbpMkjs2Pi0rECVDUHlEYM6kHNEp0lOirPL5i/8ezx08wixRtg8qo6bYhiBHn2I9Y+qmxA2PBq7tbVV2ttb5QYUnt+80Yk0Y4PJzQEZhoSqLor1hbbTOJtSOIdb1ngYFt4JdYDEvAHEnFLcbazx3VhbBVEvgYL6WdnDM7eNq5SaDQ1kUdsRpNIubP4N4olf3SutF861t7BrUSGQ/InrJhV8WYc6haLKUy4SSwyCPpb1G/2hbpzUMcjjwysbnXObi1gtDEPgMhG4EmKYmkE9TaUyIj2drThBpQUnW7wlcwtLMjL+Wj6DiptPPv8aevxGZXtjne1QfxRcHB5y0GJogSUGL22OapccS9jeE51kF3l6Yt8AkyZJrt9wr7P62w3C1dnWDJU/WHkZico/bf8aZ1RvgANQpkNyyOAQsSeHp4WeNnGBJ6Y/eM8OkBtiqGeSG0q405hxgKMG5eJWokXgpv9Gt3z80/flz//sl3LvZq+0VpWoWho6DCA5LVX2/oIInFWCXIryGujtlvJolWxvbkHx9b6sLC3KfgwfYpQckhQGdUql8XhIrjK+RP2VCQ9cnNrY4Cfs7YJ5Nu85RCBcdiijxLn2LDCUb/h9DqMtjqBYb4lD+OdTDjvM4pxlg6H3YVdDoJAQKAhi6AEh8aC0qaK8RJpxAkhZWa9UV1Xg9It+qLmZlJGxSXk1OiGT2EU5O7sIYoLOqaRclWtTmsG1d9zJTAkHTXj44hdvMFS5G23UPuZcXH3oLu6TQqQL7/okd5neMemc2KMUjoN2DKps6uoaIGEdg8LiHRXZkbypxDQ1n2kjpmXwQkUDwX2SW0gJiS/JoLqmpJB9Y6ke58eNI51dbTLY3ye3BgegZqdThvo6pa+7WRqiVNpNt6djo4Hbn/MjwDKh7yyhhlpDqAeqlvexVOEgFpNNfIQ9f/lKpnEko+ADjKSAu+KPOOA58RELNBFRuK7g3or6/EVoPg0BQ8AQuEoECooYEgiSB8wu67FwPBquu7NNfvLuPZmYWpCXIxNQkv2NfP/jI+jBi8kadjDv7XN9HaRYfmCCBEslHAgrPJWsIAdu8kdQfCISozJt4k+hcdTzME3XOf4wD72QsNbVQOVIjFO6EagbwYaUmQXZ2sE5uCSGGkk40nQRMYU+3Xyf8qyv3Cqzw8OAGALvUkw/RisrJVoVldraWum70SVvDQ/KTz98X9cSdjRUQE0Rpv3NXD4CvsLh6m9PSgTdlGPKuAHrfe8ODbDhyOrqEj4CYrI4PydHqF+HVHTINYZeCo36F5b96rdYUHV0ElLrzUmx2jtDwBAwBAyBQkSg4IhhKkgYr3TQ4iL56opB6WxtgM67e/J85LU8fDoiPz7BOsTpeexkXnWUBu6VGOqImDw6hWc+9LWPjH78fa6vlK4gfLf+LiTDDBIQTtN5ouaO33fu9KuklWKaL759IN//8BBDOPUG+hDjN4Edn70d0qeDfYAAL3gVJBsPgT2unBzhmjPmohzsfQDrQG/fHsbU/x0Z7uvAaTf10t7aLC2NIIwV6po+zFwRAiy5bOoXzz6P4vjF/p52+as//2NIeUtkYXEByzqoJWBD9vH9gU8DXxM0V+6TgRFpbKg6/EgJG19/wnap974uptrbsyFgCBgChsBlI1DwxJBDBlXd1NVAMoVfZ1sTTsrolps4S7exsVliOPZta2tHZucXVYrFqU04V+OGJDflmbAIWI9zEvp7wuCU8VXqoEeHyXYqPdFYGG8iOr3VhIYsE6/PfMfNA93tzSCGpdidzCm/fVlbW5bZuQWo+1kLDeI+HqYoca/pxaNPJ8f3BClkMpgflycml+c4U2rEeIdvD8kv/+hj+fDtezLQhTOOa8twLq8P+8xZMIe5RoDFpWXqyvKswbN8ufGkGaqF6utrcE73qsxCmfoPD59AEfaIrG/tYZoZq1i1iF2d0LCVfeI5/IHhXuBvyF3ahFh9SQuLWRYhAqzLbAdFmHRLsiEQQqDgiWEorUpnSkE86nCSSiWkGisb27KwEZOJSSjKHhl3gyHapiMvaJ+Y+nTGtVQOaDp2xYlROPQM9/DD5p7ZpPYCdB2y46MGgD8u8iAoPmMyLhuRTuZEYDd3LVTZ3MIGD0hYyyvkd59+Jt99971GTiKoZBAAUO7HaWgn/0M6mQZNbwIjXUIWTyXtg3fAvjTYjBCNVspb94blZx++I/0t1dJQVaYE/oQk2qvLQMAVqVsGiPtkkn+2BJDbl6Ne3B0akur/3iiR8v8pi8vLIIf4YUMKPwy0RrBe8yaJEOqbIKLw/dniNleGQPEi4Pp0ytXNGALFjEBREUMCzbGoHDsZykFEOCqtY5E8j4srw9Sm7palG0gN3YhF14HRW78qCg+hVykP3kfurhgf3RCJSHmDQddJ7ZgI/7tYdJTgkRzeGbwB6SF2ku5hl/LeJjbqQJXN6jrWYGIdJkghJ/qUHOKvSwMSRPZwjLSGUAmwOsJCzoPDGCSzEZDvCHatHmDjSwxT/VQ9FDi6WDbM9wUR0FJgkeKmhGWqO4pxzcIwDPqn6qgojs37GXaX72LT0edffod1vq9lexdHVx7i7Osk/ZOMw9WuLKJKboZpPGaX8jQBmJUhkAMEEt8+2jpciKycbChaiznm8F4tQ1famTEEiguBoiOGYXiXlpblEY7SW1ldBVGhWg3XTh0x5JQXGqWOLE4mpg03aKdqHQ7s1CHKOz7u079Je6Vz31+ogyAttKe0Dr9cmq72JpySUi+Ro12pxjmEv/r1b+TxOiQ9mHLfp+5BTT7SEIpWk6hpBFXkC1jo68Ctd3yAzQix2J5UkZQD26mpeRkBURhorpTGmopcZsPCugACLDuSQlVelBjRsg6xAucql4Pw/+LjD6W1oxubvbZVjdTuzjKOq0T7op4i1Be3IcXFp7JErTeJ6JyKm8TzsbsU9/H3WgnjT3aTFwROAjlTweQlIUUUqMcMZJD1Hy3Nixxcz8n3XHJD5WEw3nkR5dCS+mYjUJTEMAaCswOtKQurkIhNTkO1BpQ7q8GwRN2GqngZFo4FBe9Oap0nvQu8xy90G+4wU5/jDtPcwG1AvDQI3muvwWtuDPUM8ncTSrApLYrtbElFRYU8fTkuq5t70DlYpielcCOBGkSdiD1xlzY1IIMlkEYeYIp+C/ruxsbG5Xl3m7x7t1uamuukEnOQp4SQNlizzDECrPcsCF5IEMPVNYuo+F3FEq2vrpB+nGf9J3/0CwQZkd998hk2paxAPkhSCDkh6pLTBMAb+IG/hM47piOwzCJuc2oIFCYC1sMVZrlYqnKJQHESQ+gvXNnel4WVdegznNMTUXREwvhD6QVP5XAmGB11lMxlgw6H64vDx+mfw1cMr0oCmUr4DdKpo/dJ3sJBZHnf09UpTdAtyDVhB8BkEVjtxKD7sSQCaQ8ixRiejEjyU7roqMdOiSXw3d7altcTE/IKhGFxA8fcYVlNORgINwqZuUoEWKEcGXRSw4unpQprBTpwhOEfQXJYUlYp45OTOBXlQDZxpvI+JIdahVUanVqZrS5cHH0LwRAwBAyBy0WgKInhxuamvBqflemZWdnd2ZH9fSq21kkssB0MTlxXpQSFA9NJg9Np7+GdwcXLBHdx8Qv9Jt64eNLHpV48YQoIorr3EsNwMPG4Ln5TUV6Oo86GIaQsk12cN/3ldw/l8dNXcoA1mdiic0IEGfKBtZtl3JkAU4p7nrayCFUmW1sxlAEsGWR6r/RipogR4IautoaovH27V/72r/9Cfv/Z1/LZZ1/IAXYqc1qZXxqJoseHkFZ6VmzY+rqfNv8gsQmPSS70IyrJxh4MAUPAEDAE8o1A8RLD0TEocwYx3IXUAuOSCgmVFJKuYUBSspVhxFFUg3dpSVnYX8gBRzB9DNmFw8pUWjry+TDd9Bun12jDqTr+y4eJ4GzlbkgOyyoqZeugRPYxDbi8vqV66dbWt4Mofdw+T/75eIo0nXjNK1O/A6nhKlTiLC2ugyRuS2NFFNwws//jIZpNsSDAD4L66nIZxNKBg599gA+BfaiymZbXr6dkHsdXOqXxLHv+WJd8PQjfZ5vbi/jNNi5zbwhcFAFf9y8ajvk3BK4WgeIkhlhT+OrVmMyQGO5BYgGJGBf7KmXx49GJuNIRfp4LJbkN3iXZpXWY5OLsDz6BuQzz5Ngb6mr1qLPS8kopi9bKp198C1U2D+DJ5VWHX03OyWnSaXoQWgJHrnuIP5tYaziKYwr7O5ulu6EXO8ZZDmauKwI10XIZ7oH+0A/uo8WVyr/8+68hNf4U2WW5Y8G9ZtzX8euKguXLEMiEgNX9TMiYffEgUFTEkGvl9jALuri2iXOTJyCpWNR17QG/wSVolMfaZvDG2wf850gleZkKyztOvKecTE2Sv8Au4SzlLhwO75EWXLy8MMVxXh45pdze3Cj9UAw+tLiFjShjyfGcloUk196xyxfXGr58OSI3QRbeG+4UqbRj8JLgumYPPPGmAb+hG5BER8pldXkBxHBeZqBQfXV1I55bKlznN4TbsexajpMqxp24G1eNUiztsXgQeJMK0OfVX1lKvA//2D/yOXzFoxlDoIgQKC5iiCnjtb1DmVmFlOr1a1nGyQzcDHEEHX2qm88LqzggBYWQfjByDZl/jxvYxtcB4m2SI//gQ6dvb3c8JG/DNPCnZFBZYeAfXpWynh6ED+pcV1VYjJiiGMhrqmtxakllot8KhRhfPhmyS71lejU/3IGMwX97e1ueP38mt/taMb34fqpze76mCDQ31OhpRGsr76ke0V///lPZWH+hyzpICiOoa9wEpudr+/bk6/s1xeT6ZSu1Y0r3TLtU++uHRDxHfl24Wvi8+ystec+PIvbx4XGC78wYAsWBQFERwxjWNc0trMr07DxI4Zrs7OyiGYINkmypCa5gOO7O2xdSYTBNl5surr+MoZOaX1mRR48fYyf3bBwQrsd08pyTO7Fjb2HBzm93d0fm5uZlFtLb1c1diVZV45zkkza2xKO2myJGIIIlA/wND/QqAdzA8o5dHJf3+vW0HlEpR6xxrOeu5ugHRRHn15Ke2mddfj9WMGVwrDNMl7JUvNK5MTtDoDARKCpiuIdTNmZAQqZm5oQD0V4Mp3CUULFyaidljTJc3Q4wOG+DxE3OzclXX30lk68n3Gv9quXtGXo6uA32fbsrvFAatLd7KMuxHZlfXJZFbECpr8dpGUYMw/Bfyb2WKJoBZHZnK99zprIfR1O2NtdDp+iGrGKH8urahq473dMzlfHZBukhdV+mldyfM07zZggYAoaAIZA/BIqKGHIH8ih2I09MTGLaEuoxeG6v54Bn4Db5g/GsITOR/hf4iav1OGsY2bvb2dmT13PL8mpkEhKd17KOncSnGabSC2LJHzXVuKFaIOpkpDqSEkzh800J1N+sQBr5/NkzqcESw6baG6cFb+/ziYC2iaCe+faRx/jKcRzj/fu3ZBcVhqfrPPjxsUyMjuPDbd9NqbHOnLhOIZFIptqMIVCwCLAeJ/XZQTvTHtLXY45N0O9plblgi9ESdjICRUMMOR26hanj0fHX8hqnnRxASbMSw5Pzl/Gtb8J0cKz98uUxy4xBZfkCAbNjiYcfv8kynNOdM2RO965vYh0gNpy8fDkqC9gksAWiWFJ2+hF2PmVOVkhSSClhMMiDHJYhH3RzAL2RK1jv+ezZc+nBkXx3bhoxPL108uyCZROu5HmMjmqRbvZ3SyQalY1N6LRE21zDh8I6zugmOXR7lSm5TJeg43a+3uUxyRa0IXAOBHzN5JU/P1D4Zx9k2J23s6shUDwIFAUxZDODUhpsPNlT3YXz8wsgPJimwvnIBzx5wbfDM+Ie310cDFS+eTvvQWA6Xh0ftM4YRYozhpk8MKrETb88U5zm8FFxw59ZkLbPv/pGHj5+IgdQBo65vQvFQryZfpJOxgGqiCnEdXkG4vn23aELhW2ec4kAy4eFlcswj4fF4KP409lQJz//6G3ol9+XlcU5GcNH3CLWnrKNHuLjgRvEmBjWl1Rz3CbVhT0bAsWAAHtEM4ZAcSNQHMQQBGQF69em51dVOfM61jEdYCqZB5wkncl6QlkcG3gQprPDQIUb3ieaNAfTYz4SLhIOT4gx/Crsgff+F3aT+3sOyFz3Nzo5hxNPXmJt4ZTE9mOIyG0O8aniNUGWmY7kvOuOamWDhCV4F1x8GBuQSo6OT8ns4qpsx46gz1AkEpySwhDNXAECLCP9+PCllJ80MJpy1It66Di81dsuu1vDsrqyhB3wlfLgwQ4k1luyDSk1q5B+lAQfJvFUxW/CbTA/abVQDYGLIRCqrEE/rl0i21n4FR58V3mx+My3IXD5CBQFMTw8PJSp6WV58XIGU5bYdLIT07NateVhYXtmk9RSU+gOfbExB9IzjG4c4JyP4E7tYKOPTjqmo1vCYeao07xR8pXUgTA2F2Ma5xe24lGB45ML8vTFpExOz0PP3LrEsIGH+sDLSl3Rkx4zXfFUBNmNR8680qCX09sQ3CUY4NUOf7Z2Ic2dXZDZZWxC2D2S+soSEEPn1f5eNgK+XsVL9VISEEEdqYscyb3BHmlq+iupjkZkfh7LPqYOVK0R2zErXymmnpUgajIpSfdtK7k1xD9CLiX1FokhkBkBR/743rct1mV2cHxmHUYnyM5Qm5x3g6vvIPHKjCFQLAgUCTE8khmoqBkbm5StzR2VEpKUaBu8ENJszIlQVIaoDRmB8pV/F9iVQOSRcH2RiH0o/nqRsNL73cU6r+XtmDx6NiIPHj2XNRyFx3HZ9VTIUDxq3AT5o1X8Kzf+3oWvg7SSw/AL55GKwmOQ4K6jbKbnscllfFpudjZKdXON82x/rwgBV1bhEstnQlh3SA7rqyqkorJZPvrJfdmBOqPf/eELSA6fyDY+HriSgaJ+psl9krgUXVYaz5//wk/h+fNmPrNDIF1dCOzYJaponCHSLuhc+WjGECgSBIqEGB5C9x6IIdYscYdtKaRdpIVHGGDcEHM62ommjIaaeHAe1YoNOGjEuHCQU8N73CQt5E/1HzjN7pKTQDJGuYUBeG5zT354/Fx3iW5vA7cynkrCkdlnLpN3ZhrpiyeRu5C9r1S/dMTdqIcSw0aD6dlFefJ8RJqqhqTz/2/vup8bSa7zA4lIBAIgwZy53Bzudm8VLdvySbItl37zv2o5lEulOpXOsqSSzpJOt3mZI5gzQZD+vtczIACCGSCHZDc5mJmemQ6v09ev33ttgeFRBK6ZvxYZywoHr/dZju4Ep2axlgYcgAgBucXPn9yX3sEBKKRsyNj4hOwtrcoe6iH3WSbn0AcZYe87pSKSybPOrLyfZJvCK6IA6wgcu0jnUu/tj6XANaOA5xf7yPlaga28CeyLPDo6Ahtp6+B8ARDChh5Np5zFkSNouILINpcB9IDJG5W5wyClSwNcHiVZeJCnwVGWsfBHL3hzdqeDM9PrHgzCvT5bPk4T+fz8ErSQx2RqahbyXksA1OC04sNQOCR+mBcxzlCkcnjF+S5NaXGqlZ4ObWCkQeYXFuXtu3dYtl6uHKz1vRUUYEsJASCmIHf4vZcv5Kf//E/S090lQSBGH41f57cln4PcIdqx8uGr3wRuBZ1tJq+GAkYmu7QnPEgJ/GGuxjpLgetKARcheDb9WzCUuwDOF+XXpmCmZmvH2EbTLYcUp50WrPE9cxSDGZNx+LvBuGeFUXxaPGK5D4v9TAin+i2Aw+JwzxnWERESKzPE6emsvHr1XqZoDHx1DVwaclrByQkGVUuU8ofMzfGxu/k1kVV617zhAG6EuKDA8L0sfvZQ8jBtUwfWVYH7ekSarffNpECQ9S1QJy+ePMKOOHGZweRuaXFRdnNZ2cam5/u0fwTnU3lXXpfWN31ofywFPEUB1lMc7MuVMeHcl/Sk9KNzz7ZeG3rY3+tCAc8Dw1XIxk1AgWIJW+DRwDVNXuherCpjiIVkNE63aR5LdLdtum1VByF64nCf6SVeKAA4ho17F21pRIUAKkRX+Rk1pxXI8gvtTDibRMia9srfVAj8VF4EY9hOWt68+yBf/vpLmZ6aglwXl+6YOaYDDzUNJjg360elwvV3z+WJcP0pg1gfCMjy6qp8gHHjmcVVWUO0DVBGoMaqdbeTAqwXyQZqK2fkHz//W4k0ROSXv/wCZmwWVS6VS93axtAI3bp0Oyllc30zKGBr8c0ox9udC88Dw8XFFfk4PK7AME+Ao3Jy4EIVQNVRDbEcjDjvEaQQqBENFgkO0lu/0B88dcGhxkMgZ17g48LyMoLUYU2DJtCrXJlMWPySL/AjvuteV/7mvL4U8F+EiZqP2CHm9atXAGobMO0DI8PYmox5pkwm4y7GakyJm7pK8fL5cU6/R4AEAZsb3DsZ2skY+LlNWlsiIoGQ56vZcdmzzy5AAdarhqBf2lNxefn0kYqAZGdn5PWbd6pQBotKMJDOGmRENwoTqAvEWd1PmQPrLAVOQ4GTesrThGHfsRS4egp4fsTOZucU4KxgGzcfwQ3a3h62YOM+yQQiPhrMgytvkgdgrJjIfItQznzApSwejmghhOEh/6TjgAFODJ+yjBCIUjCo8VFonn98hsSoCQ6EaDR+i+O6mmtyVt9+GJPJySlZWVkGlzWvu8TsQeaFBsEp7+/DEh+BojrSkzQhWLxAkvk9aYFf2dnxYdDPQiZ0UhKDnRINxS4Qsv30JlAgCLnWrkxCdh/cwf7aP5RIJCS/+MUXsg2zmlxRZp3k9IQ7GqkzDdGZQB2mANvf+d1ZvzVpM9On88dqv7QUsBSwFLgOFPAsMOSeqzlgspnsAuwXvpOl5SUjk1TPHU98Etj3FwCNQTRn6ewx+GBJlUomHJAIDImTDJjkUqtzEELug0sJYEhQxfe5JRyXs2kuh/FygNonKuQ3RwxWHOpcTogz7NGnJvUjm83KH/74FZROpjWtBswaIMsICWbrmFQdiE0SCHT5b5JUfG2en/ir3/KHHElwgDC4T0zNyPuPI9LflpJM0gLDE2lYpRdYClqOTjFq2RZxxqsUzZmDoXxrQygoHS1N8vLJA9lcW5PF+QV5PzINTfZFDQ9VE+2E4iGmOmp7OqJNnTkBhQ+UQoW7012c55vThWzfshSwFLAU8BoFvAsMAQrXYCh5GkuSHz5+wFLyKmTl9sQPjpc/EMTyZB0UKnIQYt8+I00JyDj4GK5ZXT1M32DZmJueG38IxRMMUlsSgFCvyW2rC+o4tQtu5R6MYvvqAsp144CngxnAocv1qJQgFxjiZfOYJ/e60gfn9Juenpb//c1vVBvZD2IxV64Nb40ZcdLPZXEq5wWDr541Tg6CyBOX0p2kqvexP0QhCAPo2geaEXJPAJi+ffdevvN06Ngv7cPqU0BhjJYdrk5dhtVPR6UQE7EGeYC9tHfB8ecE6+f//SsoSM0bbjNFPDjxQlvSCQwnY2RxW2cpYClgKWApcGkU8Cww3NiEseRZbIE3N2927ICcHIGXLlfCzAVuIJvEpcuzO2rK1hFhwnFfV0Klfdj3IzjkOBQKBaSxMS3NTUnJZJqlqSkl0VhcFhaX5be/+woydPNGq1IBFIGhmwYDkEyiCp7mod7ih//8gKN31bkhIt1d3fL555/LELgw4zA2PTI+rbJcXIrfhskaVURhjp0k4KRJcXNQOPPBKRyzoK8SGOIg4zQP8DwHOcPhsUnJrmzIBrbIwyYYqqF8iiDtK1WmAKuaV5xpe1hWbsvI9148lYXldVnH3G5sYloWF2jiyJm4FNpIUUX0AOfTK3S06bAUsBSwFKgVBTwLDGmvcGxiEltqZWVjYwMcLHD2wJHapf1CgjlyFxRcEdjgQpVFisnEh8WDCp8ZPy4b15PTR+4EkExdHSwZ4r4eqLABuzY0Nkalr7dL7g4NyIP7d+XO4KAkU2nI7o3IXHYJthQ3Ibu3DHCF8PZwIBqmR9NRSEJZ/AV/N018Xn3X29crieZWmcyuyMhkVn7/xz/J169eY5/kCbUtuAXATVM1lJ1k/vd06Y4ZAHVKgOrp0lecG36vfFeEvzAPYIrBfm55Q1Yh5xjA1oXH7l5YfVLYED1MgRZMtngsrG3Lxm697H75O93VaAdzvl1M0lR7HlWwuBZqe3crnIfzZpNmKWApYClwnSngWWC4CrMn79+/l+z8PEYHo1FL9Qhy28hMoKQfncoFkltVVgquT7m/DjVYqsrndyQcDElDPCIdHa3S2d4mnZ1t0t7WJG0tjdKUjEtTY0JSjY0AigkJ4t3N5oQ8e3RPVlfXodjxVzW3Qc4b03X0MrK+UEhvWTKZgUNeF/EIB+skHQ9LCPbjMo1h6c00yA8+uw/zMesyPbcA+4azMgXFFC45k8ara6uyDnkvKvMo0gatfVCw4TIfnUtHQ+2ylCHpTD0H7Doo7tT7sdyOwsmBu5vHFnkE0BMTM8qxTHQ1S0A1ysvCsLe3mgJ3+jskh/qzvg5bm6iD45jAbGBSaDSVi0nDmuY60weUTmTcZ/ZsKWApYClgKXARCngOGBKA8FhaWZE3MGkxgyVJBV8EUASAlGPj0i/XLAm3cFbwwnGDH+LM5apy5/f7IZsYkEg4DEAYlDC0mdMAfJmmtAz098rAQJ8M9vdJV1eLtEJ7MoLnwbJw2mBy4/GDezC2Pa9p29vD7g3UolQw5cSpbA3G7ubETVh5isz94ZRWfu+0vgEskfOIRQLSmorKYGeTbO/uy9IO5DXnlsE5nFJTNiMjI1gah0mZ7DyA24wsg97cbnAbGj87OICdYaCauShari/Qg3mjI9fW5I+/YLrqhntE7nkEsAnu5ASMkk9BEaW/tVEiWKK37jIoUO1aVbs0d7SkJQTbhlmIPWxvbcrO1qpM57ewr3LOcOS1PaGeMQlutePM0FQ7nCvl9SIa9uXhuZHWjgY2ZEuBs1CAVV6rv1bVg/pasSmcJWD7rqWAQwHvAUP0w5T6m8eWat+8fg1QMQWgsoMdO7AUCcCjsBCgI4edPPJQPtnHQW6VkT8EnwvopA4gkM41JcMl6EgkAnnBDEBgv/R3d0pfR5v0tDdB1qlJGhoasISMAwNUBFvGcdsu6iCXu3gsJg/v3ZWPo1PyP4k49VNkC3YDKSivYxXXqAvfISMeGVNo0ScZ9EkkE5P2eLc87GvG8vwDWd/alfmlZfnw4YMMj4zJ6PikjE3OyfhUVjbxLJ/H4Ax5QeXOotdRrih7H11+BhBEwNTO5pI0y4LL0nlwffZwHQDnkrutjE+MARy2S+5Rfzk57X1NKcD6e7gO1zTKcwQeQBpTEN/4wctHEm/wy+b6IurdloxPcutLNiCuFqBdqQZVUfviI2aPDU+de3Zuj8q7+537Wsm5Es1cP+/TsiQr9uZGUoBccv1zzoWJEftl+tlqeiPL/bIz5TlgmAOoWFzblBkse85CvnAVy5zURvYRhQEQKhAhMMG9D2dYPsOwgTM4CxxC/BBkC4fqJRqNQmEkKolEQuLxhKTTSWlvzchgT4/0Ycm4qw2cwaZGyaQTp6Z5GByvrpaU3OntkHt3BuTt+xGZxF7EbIvKoyB3Q1tm+SClL7g/hfh0KewSWjI5qLQxHfIHJIFdKETiSK/IDjiJazBI3ZlJgi4damJmHFvpjUFLdHZ+Fcv4K5BLXDLLzZDzpOIKObQql8gQ9J9sRfIVAc6VxUjTPqAGxvAcNMbHRkdldKxD1rZy0gjuqh+mhqy7JAqgfNguDIK6pDjPGA25zGFM5LrAOdzdHZCpbz/HMnJe1jfXIOqwAc4hzUUxUMgA82Wcyc1WP/XnM9e5HsfUsWMeuaGUnk2cXqZhaXrt3Y2ngFMlS8XqnYp9CePJjaevzaB4DhhyOXMcmrRTAFxbW1yqNRwrozBBbWSMCRgZyM2q9+Uh16ZDhS5jclgIYZBJxELSA/A2NHQXCiRDMjA4CG5hUpoSUUkB3EVgbFeXls9oCiMIUJOK1mF7rxb5zsvnuvQ6NTmDWF1OBs+HnXITtRUbzmLxGwYcFvtczjW7EeYnCVpF+7vBRW3HwLwr69jDdg37Ub96NyWv343BhuR7mAv6KMOjIyqTmKNGOBwB4j6BIB07IyLBfaNgQhNAYOLCkDGA4cgwuJEdsgzV02Zge0cZ3Hxnf2tMAZYyG0yNo7lg8EylH3WovTktP/6HvwMn2g/bhlMyAgPpm1vLypHm5IZtlvmhqINmyuP5uiBZ7OeWApYClgJXQgHPAcPNzU3smDEKTpxZQibm8BPAAVjRriDxFTmE9ArDYG4sGpRkY1zSqaS0trRKc6ZJUrhua8lIZ1urtLa2SgbXsWgEBnYDEkKA52VaaVrw05pJyYtnj7An8Ij835++humaXRjjxmCl8o9ARBzpdOmLIxe4Z/ywaHQugEH1Z7nz+eU7Rl8PQFcPOgoPuBiW79JIdhB2GlsgU3m/txm2JAdxzMscDBLPweD4PGQT5xfmZR6KQWtQYKFtxzw4uNQWV/lOcHaAG5WzuJXbhRmSeVUqSEHRJ9qavvyM2hg9TwG2gDBkgNtSCfn00X3Z2Pqp/Aqayr/7/VdYXt5WMJiHaIJOwgqA8GrajeeJaRNoKWApYClwAQp4DhhuwdYeuVOTk5OqpUgQFcCAQWUGaiRzNYlLSuQepGFWJtOUgNJIrwxhaff5p89lcHBAUlg2jmJ/1jDeq8XQ0ZROySfRpPz2D19BNjGEdEJhA8usPpjUMaCQsVKDmjIfJg3GOpszotGPqIyHx5yftEWa+tuTeuBKcqD7JpJO+cM370axhP5O3rx9K99gL+ax/LYqmewAHOdVJgx5Aiimgew9gnnQZRWKLSPDH8ERatQlQw9m22OlcDuTw7oXhyzx47uD0t0/iIlFnYyMjMucLEhueVVyuS0QhvLElEwkd9577ed2lpzNtaWApcBNooCngCGVONYhyzb8cRgKCxOQUYNiBzhPHAQS8bgkk0npgFmZdhjHbW9tVs5dK8BGExRB0knIC0K5pLExhuXkOgnUcMzA2CWJkA+yhp3y2YtP5a+v3gHIzqhGLhU1uHRczCFUMS/HqxgUMYnF93zFi46KOGGAvHaY8IkM9UgvzPm8eDAoU9//tm5ZmAUncXpmVjWQs5AL5VZnLDsqolBxYHNjHQou72UAy9Xy6C6yWMPC8SIBbZrORAHoSUkjRGG/9ewxJhs++eKLX8uf//KNrK2sq9a8LhuQA4+GphMshG7aHM/0Y3RnrWN8/6zfMB7rbgMF2KVrt26ryG0o7lufR88AQ3botKVHZZPZuVnZwDkG5RF/EDb5IlFpaW2Rrs52KH0MyuBAn/T3dSswzKTjCgIDl4iwqEBBWbl+KGx89vyZLECzdw5LrfvY4YMGuNWwH7uR8k6E99q7uPWOHrXharoxVOMMRo7AQqGkYxE9pLMF3ByAeGR1eX0LJoVmZXh4VF6DizgyMgqFkwksMa9pGW5vrQMaYu/ksTHQaA5AH1CRq+2XWF7VoMF1DKO8+l2XPARQ4agi9fBOvyRSzQCEq7r7ETXnd1fWWHm0HR00JXLgzYSM/QjdydWrnDruvXvWYPBzEIvrY8+3kwKFmmCq38lEKK9KJ39xujechBTSo1+5nqW+pwvQvmUpUEoBzwDDPBQZFhYWZBHya6FQCEvC/ZJp7ZTO7l7pgiZxBpxBgsAUTMY0UuMYMoMhyMWRu1DJbmFpNmtzRxnG50/2IGf4Z/mGyhbckYV2DbnMhZGpFPywl+Bx0HA5eJW+U5t01iJUpjuCHWP8DUGJtoF7G2+Qh/1dsrS2jmMDdunmZWZ6RkY+fsD1LAwYGw3nTZj3CWGZP6CKBLVImQ2TVUynG2RVH1S3a0cYLit3p6Pyt995qcbT/+3f/xM7Dm0jS/UwjwRRBVV+MqCQbc41T6UTMza1Ix2XoSs5flT2YYHdX+l963fbKFDSnFBVtLaUV5vyl6pIJE58aDvW7NrFiJzIOCHisyrGZYO6vRTwDDDUIkCtjgH4PXv8CCYrRDo6exQUdnX1SGMipEabKV10XuWRahdzOhmTgd426evugOJLMxRmspLb4MDlLHGxrZohmggQ0Ws3UpQMBzzqsyLva3DJnKg8IswDRQLQ9o5H4ZMBON6XbRTe4uKSzGJ5eaSrDUa1x2VmZho0IqdR+69rkMNrnkQH0ChAvKZZoUiIH/KEDwd7VH6V4iXEglPYvQfseTQp7NCD+sTRkBMVmrLa2zsK9J2SCAyvxKGmF8BhefstedHe3BIKaBVhn11UV4prhlaXomfVJosLDjV+bQAmBrctVDs+G97to4BngCGNVKfSaXncENMdSFgU3IYuiF1KeObyLY1bewlDRWDEOQPA+vDegIxNzcnqxh9hfw3AsDCQOBWKvYZ2JHrheN7ME82OUGM8CI1mLj33AxjugEu4BTM3ERgRpyIRjZBbdwkUMCMYIrq+9K4D2MskwvJoALYwf/xD8Ycb5OfgHOag7BQMQikN+3JT6ake8gk6YGJ0VEU1zkCQ7eoB45vfdi+hRtooLAUsBa4BBTwDDDnjZ0cfBHBIJmKeAoBHlSO1o8Nhv9y90yczC9jbeXgMslBrsG+4C4M6xpUAWY4t7kzyho4zivkIDsHpCaEsY9hNhll2d4fhrJYyhtZZCpyGAmw/QQj00gbpk6FeiCSsw/D6grx9+0EmsVOPGlsHCGR7o31TyrDqMhvuqwcKGTgbrHWWApYClgI3nwLeAYagdT1HgWvW/9Jszp3BPlnb3pPfwOYad0LZya3pIKXVh1lSdOjIf2gWOWRds4xeoC0wp9exrV1EQQAAC8hJREFUbC+QZftplSkQwaRxqD2NVYMHsh9okP/4r1/IyIdhXUqmzcw8d+UhQCQwZOvS5qWNrcopscFZClgKWArcbAp4BhheVzJzeTuKJeWWZIPc6e/Bjg1ZcDU+yNYOeRgcmNzBCYMVuA4ctA68DTyEj3U3hALkjipTGGWt5QptWXoYP2ZSr2qYWxO+MriQgJvC6DLNyCcZmKN6ea9bVuceyjI4hx8/fJSZqWltZ7SbSYAokD30YftHgw7Z3spb2FFlAH99t/h9+JHN7UN7JgLltXW3jgJsR+bgcgcObLZgaoKpK2ba79SbmlYRN3Cc2bcUnHNf4ld4aC8sBc5EAQsMz0Suwy9zHAn7YcoFu3oMQUh+FPYMaZQ3h+3lqEBDKMhfde7JGXwOjUGHg7c+XqcAypQcYQVgKGqWtrria3roA/4U3tDXavLj1DMdyBijc1+TuC450GQ0LDzWn97T/bf3d7dleSGrsoY5Gj3FgM3tGZVLj7NOxNyZGBacTXs8rgz4jAQzXEfdj52g0CxWX3JuTXQuFmV/Ya7dNF5+cszqB9OBNLj1jMk4jqSXn8yqx8jsmtpjJvdGjhwEUBrgYUn+i2947RDqwqlyw+W56HDTUPC7cEQ2gFtOAQsMq1QBYtEGefRgSKZmF2CM92vZ2dmGse5tTC6hiQGhOtpZs+7mUYCmkuohA1cP5Si1nqIjN3tqp+PWe7fs3c68tnSgOQsDVpEmgtbaRncloffCluaP/uZTya0twhLAGvbzHpWl7RXIKPux8Q7bHPMNzg64hwcDM7k9AI4CriKeHkUZA35YhqQj3kMZ+mCaicCsamM8gjqdQ+mBU8m01iNfVKzJY9Lpg4aX70hhXUUKpwv+DG/VgZaqOMY6hXRoHQNtFCSeIZzr+Oou5gY5mEjKQ+t9n9rvnIDA1UNpUuWnOSlhKRUam2nr1JQ3kwq+XckVPqj0sIKf4U0a00x4zCqOk0+Fu92yOGuYFaKxXreaAhYYVqn4w+Gg9EEDd2igS7o7W3WbuI2NLXSg6EDYacD0hg4saLNs2rwuwQxVSocN5nIowM6YoJCDszlYoOignXI9PA/gQ3bYPGrrtJ6Z5GhstY+xtvmpFHoTduGJY1k5+8lD2YJCSg72Dbnbzia0lSFmaPLNQuJhhk6cSQm0RZx8ygHkYF7qSkEh30NbJa+IAJHlp+GVflOrO9Qu/TPhM+2IHvFTU5sJ4d9l1CeNlz+gwz62KTQkQHoKHZhJm75yg39YE1RzTunPjLInP6BDKSi8KCGOoqmJ7+Ap0qQN3tk4QAHiReO23992ClhgWKUaEADHKNUQkN62tDzBtm80W5NdWJLcFraGw3Sz3geZJ87w0XuwUevgBU6Aa2KjSsmwwVwSBTg40kQKlWp4rYdRyVb8R3lSLWimhw9xo/23uaFHTd0+5eEIfghoahrT1QROuocQ9SeP70sMBu9p+Jo7J73/OIbzttQFDHhyiI83SQVteTiz3ZELVwYMWUA6updRjLSkv1PWCOBSXB3rF7iE5DoxCbv7uzDbVS8B9DPcEICcKpMnnosd01+Wh+LH57imYs9uPl8SapCTXZDZcBHPEeg1+oRMaIqt1tFsGg4yovfQr+cxGSlMDtHWSksC72mjZ70y/cShLHOyUdG5ZVv+kFxJU3/JtWUVoKk37nDvx8pFAIeJs/w7e28pcHoKWGB4elod+ya5RyHIGrY0peTJ44dq1/AvX7+SXe2f0XrZgtmgyT3UzoJe0KLUzv3YoO1DD1JAAT01YansoNsgEoC5QMMFi+zc6VDuRw4A5o1q/bK60XiLcrqw3OVj2sqGq2rFdZXhMJ8Eh82pBK565CX2LKfoxtLyKiZky1gwpnIAqcDc8xcIhmWg7c0F6fAucvq2tk1TbrzU5ot3eE2gxuOyHOPW5DAHCgZQk+BRSIOTl+PL1+SlkJFzJ94AaZceGiqXU3HoJMSJ5tzBe/xDrQta9GxPeZQByqQemQZg1jJyCVPIh+vBWohr/pcL+x7bJxx8Xwiy6EKXr1n+PHTeksfCFMpCl7SLXrSXlgLnoIAFhucg2nGfpFJJcDEeyV/++gZ9QV5lz/b2KefEzt0cHID29/Dr3N/wPvU4cl3bZxwMcztbks9BXCCfQ+fscFO0s6cxdpZqUckWXdY004ifMnGchPgIDJ201TTOKwycBtVTsQb59mfPsU+5yMfhYcj37sjq+ibGSwB3pA2wXA8mU5eEnfS6Q69zy6cOEDM+5LywrfI9csUoT1bgAB18VNsrZgBlqeWJS+UUquY108qU6QsnpIH1ge+d3zEuGq43NCEeQnhQytnj5EgnH+cP+zp9uQ+u7f4ed93ZA/cWJAD30IA0AsZip7VG6w7rlXFlZVByW3JzEBA+1QnLgQ9KHO+65YnnvN8HNze3nZMcuOYcV6yzFLgIBSwwvAj1KnzbgH2A21JRGYC84b27d2QCWsrZ+WW0bqdz0FknZ/2mY1c5tQrhWC9vUyCM/by7O9vk+9/9lkRjSdnOYcBwZL+Ycpa2AjScXUaBdtdONeA7tXKqLIHBoQN7ed8d7JOW5qZaRXXl4ZKcASxpNiej8uzhHdn5159BAWxR1jZ2MGBj0EaZELIbeIeXCZzJYlGfwwOoAVsmW2yyDL8OAJvyw02p1KXty04Q2tqckE+fDgIM/kzm5hc1Ue6gz3TqEq7xNQk+8hf5vGC9I9Zg3KQ1Fa1yOYjHgHsaj4Tk2YMBCYawznqDHSUTaGT9J5//vfT39StAJ/OYtCBtyKirUJtAdq1BzsOjCuHwlwekxLOyz1x7neRacomb8wbKncYaQnKvr0sSifjB5/bKUuAcFLDA8BxEO+6TUKAeO37US393mzzFkvL2Tk4Wl5bNUEQ5E3TohQM9S/FAdFy49pm3KNCAAbEHe2Rn2jrkWy+/q+DPBYBMKfvysv7cvFPDbLjxkWnJgyKPwBcSC7hPahj5FQZtAApMXw92S/9AN2yIimxuk0toxmOeeagDKU6iBgEhHc+8pMmaAAgadjWT9WltfxQYZuKSSMfl/v0hyPeZ+AxAIwfTpO/EVJyU2RMDMC/QcDiPcMiHbS3rINMJbiG0dIETJYr6FYIt15vsICUkzVB2+pef/Ei2wJrmki1BYSBo9usmbQ65w5ju0Cvn8XCBqB90x46xAOkEhygLVNgwgGIMh3WWAhehgAWGF6HeMd92d7TJD777mYyPj8mbV68wm0QHQsO7PDBiU06InQsFul0uwDHB2UceowABfZClihYUdhBE8dBw1Hhc/E4tslSIl4MSbnivehi1iMxjYRIIUyGFSgJh3Li05lmvC8Q5OuHlrygNHU3ceoBDP8Kl32U48uDIhA4CjLm4g6CAzi1bc3fCbxXSawApl5PZd2FJO4SfALivCDtAmpwIt09Io8cf+5lDlH89CiWG2Rb5zqxvpIUWSfGssNZ5QYSMk7RHccge+iDaVWR6CGC5CmWdpcBFKGCB4UWod8y3rZkm+RS9yK+/bJF4LCwbm5ABgcVryqQox9D91u3p3Xt7vhYUwHigHTCYw+idr0WSb3wiOSBycFQgXNWe7fIHWsZIDhAHeurNXL0ro4Gmqczv6hNZsxQQgGFKj3273Sg8lHfb/7iFYs9VooAnupwq5cVTwUTDAWnHMtCDO/3y6OF9SaUbwcnwY8ZtWnF+b1fNDASxFlDQMvRUDmxiLAUsBSwFLAUsBSwFbhsFLDCsUYkHobIWiwTl7kCffPL0sSSTSQBAzDIdNn+BUeihiWeNSGGDtRSwFLAUsBSwFLAUuCYUsMCwhgVFTuDgQL+8+OSZpJKNiIlmamg8g7IpjozhLs0LFETja5gaG7SlgKWApYClgKWApYClwPEUsMDwePpc6CmZgc3JhAx0t8udgR5pb2+DFhnFmAEQwTLUfU+hfGKNXF+IzPZjSwFLAUsBSwFLAUuBKlHAAsMqEbJSMFQyaYTiSVdrWu7fHZT+/l6YewgCGIJrCC4hLdXnrVZyJdJZP0sBSwFLAUsBSwFLgSugwP8DlPeYnED8Z4IAAAAASUVORK5CYII=" alt="NIT – Naval Interior Team" width="150" height="48" /><h2 id="dashboard-title">{tr("Dashboard · Progress reports")}</h2></div><button onClick={exportExcel} disabled={exporting}>{exporting ? tr("Creating Excel file…") : tr("Export to Excel (.xlsx)")}</button></div>
    {exportError && <p role="alert">{exportError}</p>}
    <WeeklyProgress data={data} now={now} project={project} owner={owner} />
    <p>{reports.length}{tr(" entries · newest first · time zone: ")}{Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
    <details className="schedule-help"><summary>{tr("How the schedule status works")}</summary><p>{tr("Green means on schedule, yellow means a tight schedule, red means at risk and gray means no reliable forecast. Summary tasks display the most critical status among their active subtasks.")}</p><p>{tr("The forecast uses the last confirmed progress and elapsed time since the planned start, assuming a steady rate. It uses calendar days and excludes work calendars and dependencies. Each entry shows the current task status. Excel photo links expire one hour after export.")}</p></details>
    {!reports.length ? <p>{tr("No progress reports yet.")}</p> : <div className="dashboard-scroll" tabIndex="0" role="region" aria-label={tr("Progress report list")}><table>
      <thead><tr><th>{tr("Date / time")}</th><th>{tr("Location / project area")}</th><th>{tr("Task")}</th><th>{tr("Progress (%)")}</th><th>{tr("Current schedule status")}</th><th>{tr("Comment")}</th><th>{tr("Resource")}</th><th>{tr("Photos")}</th></tr></thead>
      <tbody>{reports.map(report => {
        const task = tasks.get(report.task_id)
        const photos = data.media.filter(m => m.progress_update_id === report.id && m.media_type === 'photo')
        return <tr key={report.id}>
          <td><time dateTime={report.created_at}>{new Date(report.created_at).toLocaleString(getIntlLocale())}</time></td>
          <td>{projectArea(task, data.tasks, project)}</td><td>{task ? `${task.wbs || ''} ${task.name}`.trim() : tr("Task unavailable")}</td>
          <td>{report.percent_complete} %</td><td><ScheduleSignal task={task} report={latestByTask.get(report.task_id)} now={now} status={statuses.get(report.task_id)} /></td><td className="comment">{report.comment || '–'}</td>
          <td>{resources.get(report.resource_id)?.name || tr("Unavailable")}</td>
          <td>{photos.length ? photos.map((item, index) => <PhotoLink key={item.id} item={item} index={index} />) : tr("No photo")}</td>
        </tr>
      })}</tbody>
    </table></div>}
  </section>
}

// Fetch every permitted report, including projects with more than one API page.
async function pagedRows(queryFactory) {
  const rows = []
  const size = 500
  for (let start = 0; ; start += size) {
    const page = checked(await queryFactory().range(start, start+size-1))
    rows.push(...page)
    if(page.length<size) return rows
  }
}
async function allProjectRows(table, projectId, order = 'created_at') {
  return pagedRows(()=>supabase.from(table).select('*').eq('project_id',projectId).order(order).order('id'))
}
async function taskLinks(tasks) {
  const links=[]
  for(let i=0;i<tasks.length;i+=100){
    const ids=tasks.slice(i,i+100).map(t=>t.id)
    links.push(...await pagedRows(()=>supabase.from('task_resources').select('task_id,resource_id').in('task_id',ids).order('task_id').order('resource_id')))
  }
  return links
}

export default function ServerApp() {
  const language = useSyncExternalStore(subscribeLanguage, getLanguage)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(timer)
  }, [])
  const [session, setSession] = useState(null)
  const [loginSent, setLoginSent] = useState(false)
  const [ready, setReady] = useState(false)
  const [email, setEmail] = useState('')
  const [projects, setProjects] = useState([])
  const [projectId, setProjectId] = useState('')
  const [module, setModule] = useState(null)
  const [compact] = useState(() => window.matchMedia('(max-width: 600px)').matches)
  const [resourceFilter, setResourceFilter] = useState('')
  const [requestedMode, setRequestedMode] = useState(() => new URLSearchParams(location.search).get('view'))
  const [loadedProject, setLoadedProject] = useState('')
  const [data, setData] = useState({ tasks: [], resources: [], links: [], reports: [], media: [] })
  const [expanded, setExpanded] = useState({})
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const currentUser = useRef(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState([])
  const [syncMessage, setSyncMessage] = useState('')
  const [syncBusy, setSyncBusy] = useState(false)
  const reloadRef = useRef(null)
  const syncing = useRef(false)
  const vaultRef = useRef(null)
  const [unlocked, setUnlocked] = useState(false)
  const [hasVault, setHasVault] = useState(false)
  const [fieldPending, setFieldPending] = useState(0)
  const [vaultBusy, setVaultBusy] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [vaultMessage, setVaultMessage] = useState('')
  const [offlineReady, setOfflineReady] = useState(null)
  const project = projects.find(p => p.id === projectId)
  const owner = Boolean(project && project.owner_user_id === session?.user.id)
  const role = owner ? 'pm' : project?.membershipRole || 'resource'
  const portfolioProjects = useMemo(() => projects.filter(p => p.membershipRole === 'managing'), [projects])
  const mode = workspaceMode(role, requestedMode, compact)
  const field = mode === 'field'
  const navigation = workspaceNavigation(role, mode, portfolioProjects.length > 0)
  const activeModule = navigation.some(([key]) => key === module) ? module : defaultWorkspaceModule(role, mode)
  function selectWorkspace(next, confirmSwitch = true) {
    if (confirmSwitch && field && !window.confirm(tr("Switch to Project Control? Unsaved form entries will be lost."))) return
    const url = new URL(location.href)
    url.searchParams.set('view', next)
    history.replaceState(null, '', url)
    setRequestedMode(next)
    setModule(null)
    setExpanded({})
  }

  useEffect(() => {
    if (!supabase) { setReady(true); return }
    let active = true
    const callback = new URLSearchParams(location.hash.replace(/^#/, ''))
    const callbackError = callback.get('error_code') || callback.get('error')
    if (callbackError) {
      setError(callbackError === 'otp_expired' || callbackError === 'access_denied'
        ? tr("This sign-in link has expired or was already used. Request a new link and open the latest email.")
        : tr("Could not sign in using the email link. Request a new one."))
    }
    function updateSession(value) {
      if (!active) return
      if (currentUser.current !== (value?.user.id || null)) {
        currentUser.current = value?.user.id || null
        setLoginSent(false)
        vaultRef.current = null; setUnlocked(false); setHasVault(false); setFieldPending(0); setPassphrase(''); setConfirmation(''); setVaultMessage(''); setOfflineReady(null)
        setPending([]); setSyncMessage('')
        generation.current++; setData({ tasks: [], resources: [], links: [], reports: [], media: [] }); setProjects([]); setProjectId(''); setLoadedProject(''); setModule(null)
      }
      setSession(value); setReady(true)
    }
    const { data: listener } = supabase.auth.onAuthStateChange((_event, value) => updateSession(value))
    supabase.auth.getSession().then(({ data, error }) => { if (active) { if (error) setError(error.message); updateSession(data.session) } })
    return () => { active = false; listener.subscription.unsubscribe() }
  }, [])

  useEffect(() => {
    if (!session) return
    let active = true
    async function loadProjects() {
      try {
        const [projectRows, memberRows] = await Promise.all([
          supabase.from('projects').select('id,name,owner_user_id').order('name'),
          supabase.from('project_memberships').select('project_id,role').eq('user_id',session.user.id)
        ])
        if (!active) return
        const memberships = new Map(checked(memberRows).map(m=>[m.project_id,m.role]))
        const rows = checked(projectRows).map(p=>({...p,membershipRole:memberships.get(p.id)}))
        setProjects(rows);setProjectId(previous=>rows.some(p=>p.id===previous)?previous:rows[0]?.id||'')
      } catch(e) { if(active){if (!navigator.onLine || /fetch|network|load failed/i.test(e.message || '')) return; setProjects([]);setProjectId('');setError(e.message)} }
    }
    loadProjects()
    return () => { active = false }
  }, [session?.user.id])

  async function reload() {
    if (!projectId) return
    const current = ++generation.current
    const [tasks,resources,reports,media,areaRows] = await Promise.all([
      allProjectRows('tasks',projectId,'project_task_uid'),
      allProjectRows('resources',projectId,'project_resource_uid'),
      allProjectRows('progress_updates',projectId),
      allProjectRows('media',projectId),
      pagedRows(()=>supabase.rpc('get_task_project_areas',{p_project_id:projectId}).order('task_id')),
    ])
    if (current !== generation.current) return
    const links=await taskLinks(tasks)
    if (current !== generation.current) return
    const areas = new Map(areaRows.map(row=>[row.task_id,row.project_area]))
    // A delayed upload must not overwrite a newer field observation in the charts.
    const chronologicalReports = reports.map(report => ({...report, server_received_at: report.created_at, created_at: report.client_created_at || report.created_at}))
    const refreshed={tasks:tasks.map(task=>({...task,project_area:areas.get(task.id)})),resources,links,reports:chronologicalReports,media}
    setData(refreshed);setLoadedProject(projectId)
    return refreshed
  }
  useEffect(() => { reloadRef.current = reload })
  async function openOffline(e) {
    e.preventDefault()
    const user = currentUser.current
    if (!user || (!hasVault && passphrase !== confirmation)) { setVaultMessage(tr("The passphrases do not match.")); return }
    setVaultBusy(true); setVaultMessage('')
    try {
      const vault = await unlockVault(user,passphrase)
      const count = await vaultCount(user)
      if (currentUser.current !== user) return
      vaultRef.current=vault; setUnlocked(true); setHasVault(true); setFieldPending(count)
      setVaultMessage(tr("Offline storage unlocked."))
      if (navigator.onLine && project && canReport(role)) await prepareOfflineProject(vault)
      else if (!navigator.onLine) setVaultMessage(tr("Offline storage unlocked. Prepare the project once while online to enable offline restart."))
    } catch (e) { if (currentUser.current===user) setVaultMessage(e.message) }
    finally { setVaultBusy(false); setPassphrase(''); setConfirmation('') }
  }
  async function activateVault(user, password) {
    const vault = await unlockVault(user,password)
    if (currentUser.current !== user) throw new Error(tr("The signed-in account changed."))
    vaultRef.current = vault
    setUnlocked(true)
    setHasVault(true)
    if (navigator.onLine && project && canReport(role)) await prepareOfflineProject(vault)
  }
  async function saveOffline(item) {
    const vault=vaultRef.current
    const guard=()=>vaultRef.current===vault && currentUser.current===item.user
    await queueFieldReport(vault,item,guard)
    const count=await vaultCount(item.user)
    if (guard()) { setFieldPending(count); setVaultMessage(tr("Report saved locally and pending upload.")); }
  }
  async function prepareOfflineProject(vault=vaultRef.current) {
    const user=session?.user, selected=project
    if (!vault || !user || !selected || !navigator.onLine || !canReport(role)) return
    const initialGeneration=generation.current
    const identityCurrent=()=>currentUser.current===user.id && vaultRef.current===vault
    setVaultBusy(true);setOfflineReady({projectId:selected.id,state:'loading'});setVaultMessage(tr("Preparing project and app for offline startup…"))
    try {
      await verifyOfflineShell()
      if (!identityCurrent() || generation.current!==initialGeneration) throw new Error(tr("The project or account changed. Prepare the current project again."))
      const currentData=await reload()
      if (!currentData || !identityCurrent()) throw new Error(tr("The project or account changed."))
      const currentGeneration=generation.current
      const guard=()=>identityCurrent() && generation.current===currentGeneration
      const prepared=await prepareFieldSnapshot(vault,user.email,selected,currentData,role,guard)
      await verifyOfflineShell()
      if (guard()) {setOfflineReady({projectId:selected.id,state:'ready',expiresAt:prepared.expiresAt});setVaultMessage(tr("After restarting, select “Open offline project” and enter your email and offline passphrase."))}
    } catch(e){if(identityCurrent()){setOfflineReady({projectId:selected.id,state:'error'});setVaultMessage(e.message)}} finally {setVaultBusy(false)}
  }
  async function synchronizeField() {
    const vault=vaultRef.current
    if (!vault || syncing.current || !navigator.onLine) return
    const guard=()=>vaultRef.current===vault && currentUser.current===vault.user
    syncing.current=true; setSyncBusy(true)
    try {
      const result=await syncFieldReports(supabase,vault,guard)
      const count=await vaultCount(vault.user)
      if (!guard()) return
      setFieldPending(count)
      setVaultMessage(result.errors.length ? `${result.sent}${tr(" uploaded. Pending reports remain saved: ")}${result.errors.join(' · ')}` : `${result.sent}${tr(" reports uploaded successfully.")}`)
      if (result.sent) await reloadRef.current?.().catch(()=>{if(guard())setVaultMessage(tr("Upload complete. Refresh the view."))})
    } catch(e) { if (guard()) setVaultMessage(e.message) }
    finally { syncing.current=false; setSyncBusy(false) }
  }
  useEffect(() => {
    const user=session?.user.id
    if (!user || !globalThis.indexedDB) return
    let active=true
    Promise.all([vaultExists(user),vaultCount(user)]).then(([exists,count])=>{if(active){setHasVault(exists);setFieldPending(count)}}).catch(e=>{if(active)setVaultMessage(`${tr("Offline storage unavailable: ")}${e.message}`)})
    return ()=>{active=false}
  },[session?.user.id])
  async function synchronize() {
    const user = currentUser.current
    if (!user || syncing.current || !navigator.onLine) return
    syncing.current = true; setSyncBusy(true)
    try {
      const result = await syncReports(supabase, user, () => currentUser.current === user)
      if (currentUser.current !== user) return
      setPending(await pendingReports(user))
      if (result.errors.length) setSyncMessage(result.errors.join(' · '))
      else setSyncMessage(result.sent ? `${result.sent}${tr(" reports from the previous version saved on the server.")}` : tr("No reports from the previous version were uploaded."))
      if (result.sent) await reloadRef.current?.().catch(e => setSyncMessage(`${tr("Upload complete. Could not refresh the view: ")}${e.message}`))
    } catch(e) { if(currentUser.current === user) setSyncMessage(e.message) }
    finally { syncing.current = false; setSyncBusy(false) }
  }
  useEffect(() => {
    const user = session?.user.id
    let active = true
    const refresh = async () => {
      if (!user) return
      try { const items=await pendingReports(user); if(active) setPending(items) }
      catch(e) { if(active) setSyncMessage(`${tr("Local storage unavailable: ")}${e.message}`) }
    }
    const connected = () => setOnline(navigator.onLine)
    window.addEventListener('online', connected); window.addEventListener('offline', connected)
    void refresh() // Only inspect legacy pending reports; never transmit automatically.
    return () => { active=false; window.removeEventListener('online',connected); window.removeEventListener('offline',connected) }
  }, [session?.user.id])
  useEffect(() => {
    setData({ tasks: [], resources: [], links: [], reports: [], media: [] }); setLoadedProject(''); setExpanded({}); setResourceFilter(''); if (session && projectId) setError('')
    reload().catch(e => setError(e.message))
    return () => { generation.current++ }
  }, [projectId, session?.user.id, role])

  async function signIn(e) {
    e.preventDefault(); setBusy(true); setError(''); setMessage(''); setLoginSent(false)
    try {
      checked(await supabase.auth.signInWithOtp({ email: email.trim().toLowerCase(), options: { shouldCreateUser: false, emailRedirectTo: `${location.origin}${import.meta.env.BASE_URL}` } }))
      setLoginSent(true)
      setMessage(tr("Open the new sign-in link in your email inbox."))
    } catch (e) {
      const registrationDenied = e.code === 'signup_disabled' ||
        e.message === 'Signups not allowed for otp'
      setError(registrationDenied ? 'Ihre E-Mail Adresse ist nicht registriert.' : e.message)
    } finally {
      setBusy(false)
    }
  }
  const visibleTasks = tasksForResource(data.tasks, data.links, owner ? resourceFilter : '')
  const rows = taskOutline(visibleTasks, expanded)
  const statuses = scheduleStatuses(data.tasks, data.reports, now)
  return <main className={`server-app ${field ? 'field-workspace' : 'control-workspace'}`}>
    <header>
      <h1 className="app-brand">
        <img src={`${import.meta.env.BASE_URL}mpc-180.png`} alt="" width="40" height="40" />
        <span>Maritime Project Control</span>
      </h1>
      <div className="header-actions"><LanguagePicker language={language} />{session && <button disabled={syncBusy} onClick={async () => { if((pending.length || fieldPending) && !window.confirm(tr("Pending reports will stay on this device. Sign in later with the same account to sync them. Sign out now?"))) return; const { error } = await supabase.auth.signOut({ scope: 'local' }); if (error) setError(error.message) }}>{tr("Sign out")}</button>}</div>
    </header>
    <p className="intro">{project && field ? tr("Work on tasks, report progress and attach files.") : tr("Projects, progress reports and attachments are stored on the server.")}</p>
    {error && <p role="alert" className="error">{error}</p>}
    {!supabase ? <p role="alert">{tr("The server connection is not configured. Contact the project administrator.")}</p> : !ready && online ? <p>{tr("Checking sign-in…")}</p> : !session ? <><OfflineStart online={online}/>{online && <form className="login" onSubmit={signIn}><h2>{tr("Sign in online")}</h2><label>{tr("Email address")}<input type="email" required value={email} disabled={busy} onChange={e => { setEmail(e.target.value); setLoginSent(false); setMessage('') }} autoComplete="email" /></label><button disabled={busy} style={linkButtonStyle(loginSent)}>{busy ? tr("Sending sign-in link…") : loginSent ? tr("✓ Sign-in link sent") : tr("Send sign-in link")}</button><p role="status">{message}</p></form>}</> : <>
      <p>{tr("Signed in as ")}<strong>{session.user.email}</strong></p>
      {(field || owner || fieldPending > 0) && <section className="sync-panel" aria-label={tr("Encrypted offline storage")}>
        <strong>{tr("Offline reporting · ")}{fieldPending}{tr(" pending")}</strong>
        {unlocked ? <><p>{tr("Storage unlocked. Reports are saved locally only when you choose to save them.")}</p><div className="actions"><button type="button" disabled={!online || syncBusy || !fieldPending} onClick={()=>void synchronizeField()}>{tr("Sync now")}</button><button type="button" disabled={syncBusy || vaultBusy} onClick={()=>{vaultRef.current=null;setUnlocked(false);setOfflineReady(null);setVaultMessage(tr("Offline storage locked."))}}>{tr("Lock storage")}</button></div></> : <details><summary>{hasVault ? tr("Unlock offline storage") : tr("Enable offline reporting")}</summary><p>{tr("Use a trusted device. When you enable or unlock storage online, the selected project is encrypted and prepared for offline startup automatically. Keep your passphrase safe.")}</p><form onSubmit={openOffline}><label>{tr("Separate offline passphrase")}<input type="password" autoComplete={hasVault?'current-password':'new-password'} minLength={12} required value={passphrase} onChange={e=>setPassphrase(e.target.value)}/></label>{!hasVault && <label>{tr("Repeat passphrase")}<input type="password" autoComplete="new-password" minLength={12} required value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label>}<button disabled={vaultBusy || (online && !project)}>{vaultBusy?tr("Preparing…"):hasVault?tr("Unlock and prepare"):tr("Enable and prepare")}</button></form></details>}
        {canReport(role) && project && <p role="status" className={`offline-readiness ${offlineReady?.projectId===projectId && offlineReady.state==='ready' && now.getTime()<offlineReady.expiresAt?'offline-ready':''}`}><strong>{offlineReady?.projectId===projectId && offlineReady.state==='ready' && now.getTime()<offlineReady.expiresAt?`${tr("🟢 Ready to open offline: ")}${project.name}${tr(" (until ")}${new Date(offlineReady.expiresAt).toLocaleString(getIntlLocale())})`:offlineReady?.projectId===projectId && offlineReady.state==='loading'?tr("🟡 Preparing offline startup…"):tr("🔴 Offline startup unconfirmed")}</strong></p>}
        {unlocked && canReport(role) && <div className="actions"><button type="button" disabled={!online || vaultBusy || syncBusy || loadedProject!==projectId} onClick={()=>void prepareOfflineProject()}>{tr("Refresh / recheck offline project")}</button><button type="button" disabled={vaultBusy || syncBusy} onClick={async()=>{try{await forgetFieldSnapshot(session.user.email,session.user.id);setOfflineReady(null);setVaultMessage(tr("Offline project removed. Pending reports are preserved."))}catch(e){setVaultMessage(e.message)}}}>{tr("Remove offline project")}</button></div>}
        {vaultMessage && <p role="status">{vaultMessage}</p>}
      </section>}
      <section className="sync-panel" aria-label={tr("Server connection")}><div role="status"><strong>{online ? tr("Online") : tr("Offline")}</strong> · {syncBusy ? tr("Uploading") : pending.length ? `${pending.length}${tr(" reports pending")}` : tr("Server storage")}</div>{!online && <p>{tr("Tasks already loaded remain available in memory. Reports are encrypted and stored locally only when you choose to save them.")}</p>}{pending.length > 0 && <><p>{tr("Reports from an earlier app version need a one-time manual upload. These unencrypted reports sync separately from newly encrypted reports.")}</p><details><summary>{tr("Pending reports (")}{pending.length})</summary><ul>{pending.map(item=><li key={item.id}>{item.taskName} · {item.payload.percent_complete} % · {new Date(item.payload.client_created_at).toLocaleString(getIntlLocale())} · {item.files.length}{tr(" attachments")}</li>)}</ul></details><button disabled={!online || syncBusy} onClick={()=>void synchronize()}>{tr("Upload earlier reports")}</button></>}{syncMessage && <p role="alert">{syncMessage}</p>}</section>
      <ProjectCreation key={session.user.id} userId={session.user.id} online={online} onCreated={(created, userId) => {
        if (currentUser.current !== userId) return
        setProjects(previous => [...previous, created].sort((a, b) => a.name.localeCompare(b.name)))
        setLoadedProject('')
        setProjectId(created.id)
        if (field) selectWorkspace('control', false)
        setModule('schedule')
      }} />
      {!projects.length ? <p>{tr("Your account has no assigned project. Contact the project manager.")}</p> : <>
        <div className="project-bar"><label>{tr("Project")}<select disabled={!online} value={projectId} onChange={e => {setLoadedProject('');setProjectId(e.target.value);setModule(null)}}>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button disabled={!online} onClick={() => reload().catch(e => setError(e.message))}>{tr("Refresh")}</button><span>{tr(roles[role])}</span></div>
        {role === 'pm' && <div className="workspace-switch" aria-label={tr("Workspace")}><button type="button" aria-pressed={field} disabled={syncBusy} onClick={() => !field && selectWorkspace('field')}>{tr("Field reporting")}</button><button type="button" aria-pressed={!field} disabled={syncBusy} onClick={() => field && selectWorkspace('control')}>{tr("Project Control")}</button></div>}
        <nav className="module-nav" aria-label={tr("App modules")}>{navigation.map(([key,label])=><button key={key} type="button" disabled={!online && key!=='progress'} aria-pressed={activeModule===key} onClick={()=>setModule(key)}>{label}</button>)}</nav>
        {activeModule==='portfolio' && <Portfolio projects={portfolioProjects} now={now} selectProject={(id,target='dashboard')=>{setLoadedProject(id===projectId?loadedProject:'');setProjectId(id);setModule(target)}} />}
        {activeModule!=='portfolio' && loadedProject!==projectId && <p>{tr("Loading project data…")}</p>}
        {activeModule!=='portfolio' && loadedProject===projectId && <>
        {activeModule==='admin' && canReadAdmin(role) && <RoleAdmin key={projectId+role} project={project} readOnly={!owner} />}
        {activeModule==='admin' && canReadAdmin(role) && !owner && <ReadOnlyResources data={data} />}
        {activeModule==='admin' && owner && <details className="panel"><summary>{tr("Manage users and resources")}</summary><p>{tr("Assignments apply to this project only. Resource users can see only their assigned tasks.")}</p><div className="resource-grid">{data.resources.map(r => <ResourceEditor key={`${projectId}:${r.id}:${r.auth_user_id}`} resource={r} project={project} reload={reload} />)}</div></details>}
        {activeModule==='schedule' && owner && <PlanImport key={projectId} project={project} reload={reload} />}
        {activeModule==='schedule' && <ScheduleHistory data={data} />}
        {activeModule==='dashboard' && <ManagementDashboard data={data} now={now} />}
        {activeModule==='management-report' && canReadAdmin(role) && <ManagementReport project={project} data={data} now={now} />}
        {activeModule==='drawings' && <DrawingRevisions key={projectId + ':' + role} projectId={projectId} tasks={data.tasks} owner={owner} online={online} />}
        {activeModule==='quality' && <Quality key={projectId} project={project} data={data} role={role} />}
        {activeModule==='reporting' && <WeeklyReport project={project} data={data} now={now} />}
        {activeModule==='finance' && canFinance(role) && <Finance key={projectId+role} project={project} role={role} />}
        {activeModule==='reporting' && <ProgressDashboard key={projectId} data={data} now={now} statuses={statuses} project={project} owner={role!=='resource'} />}
        {activeModule==='progress' && <section><h2>{role!=='resource' ? tr("Project tasks") : tr("My tasks")}</h2>
          {owner && <label className="resource-view-filter">{tr("Resource view")}<select value={resourceFilter} onChange={e => setResourceFilter(e.target.value)}><option value="">{tr("All resources")}</option>{data.resources.map(resource => <option key={resource.id} value={resource.id}>{resource.name}</option>)}</select></label>}
          {!visibleTasks.length && <p>{tr("No assigned tasks.")}</p>}
          {rows.map(({ task, depth, hasChildren, open }) => {
            const reports = data.reports.filter(r => r.task_id === task.id)
            const latest = latestReport(reports)
            return <article className="task" key={task.id} style={{ marginLeft: `${Math.min(depth, 3) * 12}px` }}>
              <h3>{hasChildren ? <button className="outline-toggle" aria-label={`${open ? tr("Collapse task:") : tr("Expand task:")} ${task.name}`} aria-expanded={open} onClick={() => setExpanded(previous => ({ ...previous, [task.id]: !(previous[task.id] ?? depth === 0) }))}><span aria-hidden="true">{open ? '−' : '+'}</span> {task.wbs} {task.name}</button> : <>{task.wbs} {task.name}</>} {!task.active && tr("(no longer in the plan)")}</h3>
              <p>{date(task.plan_start)} – {date(task.plan_finish)} · {latest ? `${latest.percent_complete}${tr(" % reported")}` : tr("No progress report yet")}</p>
              {!field && <ScheduleSignal task={task} report={latest} now={now} status={statuses.get(task.id)} />}
              <p>{data.resources.filter(r => data.links.some(l => l.task_id === task.id && l.resource_id === r.id)).map(r => r.name).join(', ')}</p>
              {!task.is_summary && !hasChildren && !data.tasks.some(child => child.parent_task_uid === task.project_task_uid && child.id !== task.id) && <details><summary>{field ? tr("Report progress / attach files") : tr("View reports and attachments")}</summary>{field && canReport(role) && <Report key={task.id} task={task} resources={data.resources} links={data.links} user={session.user} owner={owner} reload={reload} online={online} isCurrentUser={() => currentUser.current === session.user.id} saveOffline={saveOffline} unlocked={unlocked} hasVault={hasVault} activateVault={activateVault} />}
                {reports.map(r => <div className="history" key={r.id}><strong>{r.percent_complete} %</strong> · {new Date(r.created_at).toLocaleString(getIntlLocale())} · {data.resources.find(x => x.id === r.resource_id)?.name}<p className="comment">{r.comment}</p>{data.media.filter(m => m.progress_update_id === r.id).map(m => <Attachment key={m.id} item={m} />)}</div>)}
              </details>}
            </article>
          })}
        </section>}
        </>}
      </>}
    </>}
  </main>
}
