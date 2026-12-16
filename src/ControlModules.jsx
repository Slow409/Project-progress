import { tr, getIntlLocale } from './locale.js'
import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'
import { metrics, managementSummary } from './controlMetrics.js'

import { sortTasksByWbs } from './taskOutline.js'

const DAY = 86400000
const date = value => value ? new Date(value).toLocaleDateString(getIntlLocale()) : '–'
const pct = value => value == null ? '–' : Math.round(value) + ' %'
export const roles = { pm: 'Project Manager', controlling: 'Controlling', observer: 'Observer', managing: 'Managing Level', resource: 'Resource' }
export const canFinance = role => role === 'pm' || role === 'controlling'
export const canReport = role => role === 'pm' || role === 'resource'
export const canReadAdmin = role => ['pm','observer','managing'].includes(role)
const money = value => value == null ? '–' : Number(value).toLocaleString(getIntlLocale(), { style: 'currency', currency: 'EUR' })
const legacyRoleErrors = new Map([
  ['Nur der Projektmanager kann Rollen zuweisen', tr("Only the project manager can assign roles.")],
  ['Ungültige Rolle', tr("Invalid role.")],
  ['Für diese E-Mail besteht noch kein Benutzerkonto', tr("No user account exists for this email address.")],
  ['Die Eigentümerrolle bleibt bestehen', tr("The project owner role cannot be changed here.")],
  ['Nur PM', tr("Only the project manager can perform this action.")],
])

const checked = result => {
  if (result.error) {
    const message = legacyRoleErrors.get(result.error.message)
    throw message ? new Error(message, { cause: result.error }) : result.error
  }
  return result.data || []
}

export function ManagementDashboard({ data, now }) {
  const m = metrics(data.tasks,data.reports,now)
  return <section className="module-panel"><h2>{tr("Management dashboard")}</h2><p>{tr("Tasks are weighted equally. An additional work-hours metric is available when Microsoft Project work estimates cover every task.")}</p><div className="kpi-grid">
    {[[tr("Planned (tasks due)"),pct(m.target)],[tr("Actual (reported progress)"),pct(m.actual)],[tr("Actual (weighted by work hours)"),pct(m.weighted)],[tr("Change from last week"),m.actual == null ? '–' : (m.actual-m.previous).toFixed(1)+tr(" pp")],[tr("Completed"),m.done+' / '+m.rows.length],[tr("Schedule risks"),m.risk.length],[tr("Forecast (independent of the critical path)"),date(m.forecast)]].map(([label,value])=><div className="kpi" key={label}><small>{label}</small><strong>{value}</strong></div>)}
  </div><h3>{tr("Early warnings")}</h3><p>{m.stale.length}{tr(" active tasks with no report in the last seven days.")}</p><ul>{m.risk.slice(0,5).map(r=><li key={r.task.id}>{r.task.wbs} {r.task.name} · {r.status?.label || tr("Overdue")}</li>)}</ul><details><summary>{tr("Missing progress reports")}</summary><ul>{m.stale.map(r=><li key={r.task.id}>{r.task.wbs} {r.task.name}{tr(" · last report ")}{date(r.report?.created_at)}</li>)}</ul></details></section>
}
export function ScheduleHistory({ data }) {
  const tasks = sortTasksByWbs(data.tasks.filter(task => !task.is_summary))
  return <section className="module-panel"><h2>{tr("Baseline and schedule changes")}</h2><p>{tr("Baseline values come from Microsoft Project. Missing baselines stay blank.")}</p><div className="dashboard-scroll"><table><thead><tr><th>{tr("Task")}</th><th>{tr("Baseline finish")}</th><th>{tr("Planned finish")}</th><th>{tr("Variance")}</th><th>{tr("Change history")}</th></tr></thead><tbody>{tasks.map(t=><tr key={t.id}><td>{t.wbs} {t.name}</td><td>{date(t.baseline_finish)}</td><td>{date(t.plan_finish)}</td><td>{t.baseline_finish && t.plan_finish ? Math.round((Date.parse(t.plan_finish)-Date.parse(t.baseline_finish))/DAY)+tr(" days") : '–'}</td><td><details><summary>{(t.plan_change_comments || []).length}{tr(" changes")}</summary>{(t.plan_change_comments || []).map((c,i)=><p key={i}>{date(c.changed_at)}{tr(": Start ")}{date(c.previous_start)} → {date(c.new_start)}{tr(" · Duration ")}{c.previous_duration || '–'} → {c.new_duration || '–'}{tr(" · Finish ")}{date(c.previous_finish)} → {date(c.new_finish)}</p>)}</details></td></tr>)}</tbody></table></div></section>
}
export function Portfolio({ projects, now, selectProject }) {
  const [rows,setRows]=useState([]),[error,setError]=useState('')
  useEffect(()=>{let active=true;setRows([]);setError('');Promise.all(projects.map(async p=>{
    const [tasks,reports]=await Promise.all(['tasks','progress_updates'].map(async table=>{
      const out=[];for(let offset=0;;offset+=500){const items=checked(await supabase.from(table).select('*').eq('project_id',p.id).order('id').range(offset,offset+499));out.push(...items);if(items.length<500)return out}
    }));return {project:p, tasks,reports}
  })).then(r=>{if(active)setRows(r)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[projects])
  return <section className="module-panel"><h2>{tr("Managing Level · Project portfolio")}</h2><p>{tr("Shows explicitly shared projects only. Financial data is excluded.")}</p>{error&&<p role="alert">{error}</p>}<div className="dashboard-scroll"><table><thead><tr><th>{tr("Project")}</th><th>{tr("Planned")}</th><th>{tr("Actual")}</th><th>{tr("Risks")}</th><th>{tr("Forecast")}</th><th>{tr("Report")}</th></tr></thead><tbody>{rows.map(({project,tasks,reports})=>{const m=metrics(tasks,reports,now);return <tr key={project.id}><td><button onClick={()=>selectProject(project.id)}>{project.name}</button></td><td>{pct(m.target)}</td><td>{pct(m.actual)}</td><td>{m.risk.length}</td><td>{date(m.forecast)}</td><td><button onClick={()=>selectProject(project.id,'management-report')}>{tr("Management Report")}</button></td></tr>})}</tbody></table></div></section>
}
export function Finance({ project, role }) {
  const [rows,setRows]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [form,setForm]=useState({snapshot_date:new Date().toISOString().slice(0,10),budget:'',planned_value:'',earned_value:'',actual_cost:''})
  async function load(){setRows(checked(await supabase.from('project_financials').select('*').eq('project_id',project.id).order('snapshot_date',{ascending:false})))}
  useEffect(()=>{setRows([]);setError('');if(canFinance(role))load().catch(e=>setError(e.message))},[project.id,role])
  async function save(e){e.preventDefault();setBusy(true);setError('');try{const values=Object.fromEntries(Object.entries(form).map(([k,v])=>[k,k==='snapshot_date'?v:Number(v)]));if(Object.entries(values).some(([k,v])=>k!=='snapshot_date'&&(!Number.isFinite(v)||v<0)))throw new Error(tr("Invalid financial value"));checked(await supabase.from('project_financials').upsert({project_id:project.id,...values},{onConflict:'project_id,snapshot_date'}));await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  if(!canFinance(role))return null
  const row=rows[0],ratio=(a,b)=>Number(b)>0?(Number(a)/Number(b)).toFixed(2):'–'
  return <section className="module-panel"><h2>{tr("Controlling · Earned Value")}</h2><p>{tr("Confidential project data for PM and Controlling only. Enter EUR values for each reporting date.")}</p>{error&&<p role="alert">{error}</p>}{row&&<div className="kpi-grid">{[[tr("Budget (BAC)"),money(row.budget)],[tr("Planned value (PV)"),money(row.planned_value)],[tr("Earned value (EV)"),money(row.earned_value)],[tr("Actual cost (AC)"),money(row.actual_cost)],['SPI',ratio(row.earned_value,row.planned_value)],['CPI',ratio(row.earned_value,row.actual_cost)]].map(([k,v])=><div className="kpi" key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>}<form onSubmit={save}><label>{tr("Reporting date")}<input type="date" required value={form.snapshot_date} onChange={e=>setForm({...form,snapshot_date:e.target.value})}/></label>{[['budget',tr("Budget (BAC)")],['planned_value',tr("Planned value (PV)")],['earned_value',tr("Earned value (EV)")],['actual_cost',tr("Actual cost (AC)")]].map(([key,label])=><label key={key}>{label}<input type="number" min="0" step=".01" required value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}<button disabled={busy}>{tr("Save snapshot")}</button></form><h3>{tr("History")}</h3><div className="dashboard-scroll"><table><thead><tr><th>{tr("Reporting date")}</th><th>BAC</th><th>PV</th><th>EV</th><th>AC</th><th>SPI</th><th>CPI</th></tr></thead><tbody>{rows.map(r=><tr key={r.snapshot_date}><td>{date(r.snapshot_date)}</td><td>{money(r.budget)}</td><td>{money(r.planned_value)}</td><td>{money(r.earned_value)}</td><td>{money(r.actual_cost)}</td><td>{ratio(r.earned_value,r.planned_value)}</td><td>{ratio(r.earned_value,r.actual_cost)}</td></tr>)}</tbody></table></div></section>
}
export function RoleAdmin({ project, readOnly=false }) {
  const [rows,setRows]=useState([]),[email,setEmail]=useState(''),[role,setRole]=useState('observer'),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  async function load(){setRows(checked(await supabase.from('project_memberships').select('*').eq('project_id',project.id)))}
  useEffect(()=>{setRows([]);setError('');load().catch(e=>setError(e.message))},[project.id])
  async function grant(e){e.preventDefault();setBusy(true);setError('');try{checked(await supabase.rpc('assign_project_role',{p_project_id:project.id,p_email:email.trim().toLowerCase(),p_role:role}));setEmail('');await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  async function revoke(userId){setBusy(true);try{checked(await supabase.from('project_memberships').delete().eq('project_id',project.id).eq('user_id',userId));await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  return <section className="module-panel"><h2>{readOnly?tr("Project roles · Read-only view"):tr("Manage project roles")}</h2><p>{readOnly?tr("View all role assignments."):tr("Only existing email accounts can be assigned a role.")}{tr("  Revoking a role restores any existing resource-based access. Read-only roles grant access to this project only. Managing Level includes explicitly shared projects only.")}</p>{error&&<p role="alert">{error}</p>}{!readOnly&&<form onSubmit={grant}><label>{tr("Email")}<input type="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label><label>{tr("Role")}<select value={role} onChange={e=>setRole(e.target.value)}>{['observer','managing','controlling'].map(r=><option key={r} value={r}>{tr(roles[r])}</option>)}</select></label><button disabled={busy}>{tr("Assign role")}</button></form>}<ul>{rows.map(r=><li key={r.user_id}>{r.email} · {tr(roles[r.role])} {!readOnly&&<button disabled={busy} onClick={()=>revoke(r.user_id)}>{tr("Revoke role")}</button>}</li>)}</ul></section>
}
export function WeeklyReport({project,data,now}) {
  const m=metrics(data.tasks,data.reports,now)
  const latest=data.reports.filter(r=>Date.parse(r.created_at)>=+now-7*DAY).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
  return <section className="module-panel weekly-print"><h2>{tr("Weekly report · ")}{project.name}</h2><p>{tr("As of: ")}{date(now)}{tr(" · Period: last seven days")}</p><p>{tr("Reported progress ")}{pct(m.actual)}{tr(", tasks due ")}{pct(m.target)}. {m.done}{tr(" of ")}{m.rows.length}{tr(" tasks completed. ")}{m.risk.length}{tr(" schedule risks, ")}{m.stale.length}{tr(" tasks without recent reports.")}</p><h3>{tr("Risks")}</h3><ul>{m.risk.map(r=><li key={r.task.id}>{r.task.wbs} {r.task.name}</li>)}</ul><h3>{tr("Progress reports")}</h3><ul>{latest.map(r=><li key={r.id}>{date(r.created_at)} · {data.tasks.find(t=>t.id===r.task_id)?.name} · {r.percent_complete}% · {r.comment}</li>)}</ul><button className="no-print" onClick={()=>window.print()}>{tr("Print report / save as PDF")}</button></section>
}

export function Quality({project,data,role}) {
  const [issues,setIssues]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [form,setForm]=useState({task_id:'',title:'',description:'',due_date:''})
  const tasks=data.tasks.filter(t=>t.active!==false&&!t.is_summary)
  const statusLabel={open:tr("Open"),in_progress:tr("In progress"),closed:tr("Done")}
  async function load(){setIssues(checked(await supabase.from('project_issues').select('*').eq('project_id',project.id).order('created_at',{ascending:false})))}
  useEffect(()=>{load().catch(e=>setError(e.message))},[project.id])
  async function add(e){e.preventDefault();setBusy(true);setError('');try{checked(await supabase.from('project_issues').insert({...form,project_id:project.id,due_date:form.due_date||null}));setForm({task_id:'',title:'',description:'',due_date:''});await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  async function update(id,status){setBusy(true);try{checked(await supabase.from('project_issues').update({status}).eq('id',id));await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  return <section className="module-panel"><h2>{tr("Quality · Issues and actions")}</h2>{error&&<p role="alert">{error}</p>}<p>{issues.filter(i=>i.status!==tr("closed")).length}{tr(" open actions · ")}{issues.filter(i=>i.status===tr("closed")).length}{tr(" closed")}</p>{canReport(role)&&<form onSubmit={add}><label>{tr("Task")}<select required value={form.task_id} onChange={e=>setForm({...form,task_id:e.target.value})}><option value="">{tr("Select a task")}</option>{tasks.map(t=><option key={t.id} value={t.id}>{t.wbs} {t.name}</option>)}</select></label><label>{tr("Issue")}<input required maxLength={200} value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label><label>{tr("Description")}<textarea maxLength={5000} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label><label>{tr("Due by")}<input type="date" value={form.due_date} onChange={e=>setForm({...form,due_date:e.target.value})}/></label><button disabled={busy}>{tr("Add issue")}</button></form>}<div className="dashboard-scroll"><table><thead><tr><th>{tr("Task")}</th><th>{tr("Issue")}</th><th>{tr("Due")}</th><th>{tr("Status / action")}</th></tr></thead><tbody>{issues.map(i=><tr key={i.id}><td>{data.tasks.find(t=>t.id===i.task_id)?.name||'–'}</td><td><strong>{i.title}</strong><p>{i.description}</p></td><td>{date(i.due_date)}</td><td>{role==='pm'?<select aria-label={tr("Status")} disabled={busy} value={i.status} onChange={e=>update(i.id,e.target.value)}>{Object.entries(statusLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>:statusLabel[i.status]}</td></tr>)}</tbody></table></div></section>
}

export function ManagementReport({project,data,now}) {
  const r=managementSummary(data.tasks,data.reports,now)
  return <section className="module-panel weekly-print management-extract">
    <h2>{tr("Management Report · ")}{project.name}</h2>
    <p>{tr("As of ")}{date(now)}{tr(" · Summary · Excludes financial data")}</p>
    <div className="kpi-grid">
      {[[tr("Planned · tasks due"),pct(r.target)],[tr("Actual · reported progress"),pct(r.actual)],[tr("Change from last week"),r.weeklyDelta==null?'–':(r.weeklyDelta>0?'+':'')+r.weeklyDelta.toFixed(1)+tr(" pp")],[tr("Completed"),r.done+' / '+r.total],[tr("Schedule risks"),r.risks],[tr("Missing reports (7 days)"),r.stale]].map(([label,value])=><div className="kpi" key={label}><small>{label}</small><strong>{value}</strong></div>)}
    </div>
    <h3>{tr("Schedule forecast")}</h3><p>{tr("Planned finish: ")}{date(r.plannedFinish)}{tr(" · Forecast finish: ")}{date(r.forecast)}{tr(" · Variance: ")}{r.deviation==null?'–':(r.deviation>0?'+':'')+r.deviation+tr(" calendar days")}</p>
    <p className="small">{tr("This estimate excludes work calendars and the critical path. A project finish date is shown only when the required forecasts are available.")}</p>
    <h3>{tr("Critical project areas · Up to 5")}</h3>
    {r.criticalAreas.length?<div className="dashboard-scroll"><table><thead><tr><th>{tr("Area")}</th><th>{tr("Actual")}</th><th>{tr("Risks")}</th><th>{tr("Missing reports")}</th></tr></thead><tbody>{r.criticalAreas.map(a=><tr key={a.name}><td>{a.name}</td><td>{pct(a.progress)}</td><td>{a.risks}</td><td>{a.stale}</td></tr>)}</tbody></table></div>:<p>{tr("No critical areas identified in the available data.")}</p>}
    <h3>{tr("Key risks · Up to 5")}</h3>
    {r.topRisks.length?<ul>{r.topRisks.map(t=><li key={t.id}>{t.wbs} {t.name}{tr(" · planned finish ")}{date(t.finish)} · {t.status||tr("Overdue")}</li>)}</ul>:<p>{tr("No schedule risks identified.")}</p>}
    <h3>{tr("Action required")}</h3><ul>{r.risks>0&&<li>{r.risks}{tr(" at-risk or overdue tasks to review with the people responsible.")}</li>}{r.stale>0&&<li>{tr("For ")}{r.stale}{tr(" tasks, request updated progress reports.")}</li>}{r.risks===0&&r.stale===0&&<li>{tr("Continue regular monitoring.")}</li>}</ul>
    <button className="no-print" onClick={()=>window.print()}>{tr("Print management report / save as PDF")}</button>
  </section>
}
export function ReadOnlyResources({data}) {
  return <section className="module-panel"><h2>{tr("Users and resources · Read-only view")}</h2><p>{tr("View assignments and access status. Only the PM can make changes.")}</p><div className="dashboard-scroll"><table><thead><tr><th>{tr("Resource")}</th><th>{tr("User")}</th><th>{tr("Access")}</th><th>{tr("Assigned tasks")}</th></tr></thead><tbody>{data.resources.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.auth_email||r.email||(r.auth_user_id?tr("Linked"):tr("Not linked"))}</td><td>{r.access_enabled?tr("Enabled"):tr("Disabled")}</td><td>{data.links.filter(l=>l.resource_id===r.id).length}</td></tr>)}</tbody></table></div></section>
}
