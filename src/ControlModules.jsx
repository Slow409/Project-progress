import { useEffect, useState } from 'react'
import { supabase } from './lib/supabase'
import { metrics, managementSummary } from './controlMetrics.js'

const DAY = 86400000
const date = value => value ? new Date(value).toLocaleDateString('en-GB') : '–'
const pct = value => value == null ? '–' : Math.round(value) + ' %'
export const roles = { pm: 'Project Manager', controlling: 'Controlling', observer: 'Observer', managing: 'Managing Level', resource: 'Resource' }
export const canFinance = role => role === 'pm' || role === 'controlling'
export const canReport = role => role === 'pm' || role === 'resource'
export const canReadAdmin = role => ['pm','observer','managing'].includes(role)
const money = value => value == null ? '–' : Number(value).toLocaleString('en-GB', { style: 'currency', currency: 'EUR' })
const legacyRoleErrors = new Map([
  ['Nur der Projektmanager kann Rollen zuweisen', 'Only the project manager can assign roles.'],
  ['Ungültige Rolle', 'Invalid role.'],
  ['Für diese E-Mail besteht noch kein Benutzerkonto', 'No user account exists for this email address.'],
  ['Die Eigentümerrolle bleibt bestehen', 'The project owner role cannot be changed here.'],
  ['Nur PM', 'Only the project manager can perform this action.'],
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
  return <section className="module-panel"><h2>Management dashboard</h2><p>Tasks are weighted equally. An additional work-hours metric is available when Microsoft Project work estimates cover every task.</p><div className="kpi-grid">
    {[['Planned (tasks due)',pct(m.target)],['Actual (reported progress)',pct(m.actual)],['Actual (weighted by work hours)',pct(m.weighted)],['Change from last week',m.actual == null ? '–' : (m.actual-m.previous).toFixed(1)+' pp'],['Completed',m.done+' / '+m.rows.length],['Schedule risks',m.risk.length],['Forecast (independent of the critical path)',date(m.forecast)]].map(([label,value])=><div className="kpi" key={label}><small>{label}</small><strong>{value}</strong></div>)}
  </div><h3>Early warnings</h3><p>{m.stale.length} active tasks with no report in the last seven days.</p><ul>{m.risk.slice(0,5).map(r=><li key={r.task.id}>{r.task.wbs} {r.task.name} · {r.status?.label || 'Overdue'}</li>)}</ul><details><summary>Missing progress reports</summary><ul>{m.stale.map(r=><li key={r.task.id}>{r.task.wbs} {r.task.name} · last report {date(r.report?.created_at)}</li>)}</ul></details></section>
}
export function ScheduleHistory({ data }) {
  return <section className="module-panel"><h2>Baseline and schedule changes</h2><p>Baseline values come from Microsoft Project. Missing baselines stay blank.</p><div className="dashboard-scroll"><table><thead><tr><th>Task</th><th>Baseline finish</th><th>Planned finish</th><th>Variance</th><th>Change history</th></tr></thead><tbody>{data.tasks.filter(t=>!t.is_summary).map(t=><tr key={t.id}><td>{t.wbs} {t.name}</td><td>{date(t.baseline_finish)}</td><td>{date(t.plan_finish)}</td><td>{t.baseline_finish && t.plan_finish ? Math.round((Date.parse(t.plan_finish)-Date.parse(t.baseline_finish))/DAY)+' days' : '–'}</td><td><details><summary>{(t.plan_change_comments || []).length} changes</summary>{(t.plan_change_comments || []).map((c,i)=><p key={i}>{date(c.changed_at)}: Start {date(c.previous_start)} → {date(c.new_start)} · Duration {c.previous_duration || '–'} → {c.new_duration || '–'} · Finish {date(c.previous_finish)} → {date(c.new_finish)}</p>)}</details></td></tr>)}</tbody></table></div></section>
}
export function Portfolio({ projects, now, selectProject }) {
  const [rows,setRows]=useState([]),[error,setError]=useState('')
  useEffect(()=>{let active=true;setRows([]);setError('');Promise.all(projects.map(async p=>{
    const [tasks,reports]=await Promise.all(['tasks','progress_updates'].map(async table=>{
      const out=[];for(let offset=0;;offset+=500){const items=checked(await supabase.from(table).select('*').eq('project_id',p.id).order('id').range(offset,offset+499));out.push(...items);if(items.length<500)return out}
    }));return {project:p, tasks,reports}
  })).then(r=>{if(active)setRows(r)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[projects])
  return <section className="module-panel"><h2>Managing Level · Project portfolio</h2><p>Shows explicitly shared projects only. Financial data is excluded.</p>{error&&<p role="alert">{error}</p>}<div className="dashboard-scroll"><table><thead><tr><th>Project</th><th>Planned</th><th>Actual</th><th>Risks</th><th>Forecast</th><th>Report</th></tr></thead><tbody>{rows.map(({project,tasks,reports})=>{const m=metrics(tasks,reports,now);return <tr key={project.id}><td><button onClick={()=>selectProject(project.id)}>{project.name}</button></td><td>{pct(m.target)}</td><td>{pct(m.actual)}</td><td>{m.risk.length}</td><td>{date(m.forecast)}</td><td><button onClick={()=>selectProject(project.id,'management-report')}>Management Report</button></td></tr>})}</tbody></table></div></section>
}
export function Finance({ project, role }) {
  const [rows,setRows]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [form,setForm]=useState({snapshot_date:new Date().toISOString().slice(0,10),budget:'',planned_value:'',earned_value:'',actual_cost:''})
  async function load(){setRows(checked(await supabase.from('project_financials').select('*').eq('project_id',project.id).order('snapshot_date',{ascending:false})))}
  useEffect(()=>{setRows([]);setError('');if(canFinance(role))load().catch(e=>setError(e.message))},[project.id,role])
  async function save(e){e.preventDefault();setBusy(true);setError('');try{const values=Object.fromEntries(Object.entries(form).map(([k,v])=>[k,k==='snapshot_date'?v:Number(v)]));if(Object.entries(values).some(([k,v])=>k!=='snapshot_date'&&(!Number.isFinite(v)||v<0)))throw new Error('Invalid financial value');checked(await supabase.from('project_financials').upsert({project_id:project.id,...values},{onConflict:'project_id,snapshot_date'}));await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  if(!canFinance(role))return null
  const row=rows[0],ratio=(a,b)=>Number(b)>0?(Number(a)/Number(b)).toFixed(2):'–'
  return <section className="module-panel"><h2>Controlling · Earned Value</h2><p>Confidential project data for PM and Controlling only. Enter EUR values for each reporting date.</p>{error&&<p role="alert">{error}</p>}{row&&<div className="kpi-grid">{[['Budget (BAC)',money(row.budget)],['Planned value (PV)',money(row.planned_value)],['Earned value (EV)',money(row.earned_value)],['Actual cost (AC)',money(row.actual_cost)],['SPI',ratio(row.earned_value,row.planned_value)],['CPI',ratio(row.earned_value,row.actual_cost)]].map(([k,v])=><div className="kpi" key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>}<form onSubmit={save}><label>Reporting date<input type="date" required value={form.snapshot_date} onChange={e=>setForm({...form,snapshot_date:e.target.value})}/></label>{[['budget','Budget (BAC)'],['planned_value','Planned value (PV)'],['earned_value','Earned value (EV)'],['actual_cost','Actual cost (AC)']].map(([key,label])=><label key={key}>{label}<input type="number" min="0" step=".01" required value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}<button disabled={busy}>Save snapshot</button></form><h3>History</h3><div className="dashboard-scroll"><table><thead><tr><th>Reporting date</th><th>BAC</th><th>PV</th><th>EV</th><th>AC</th><th>SPI</th><th>CPI</th></tr></thead><tbody>{rows.map(r=><tr key={r.snapshot_date}><td>{date(r.snapshot_date)}</td><td>{money(r.budget)}</td><td>{money(r.planned_value)}</td><td>{money(r.earned_value)}</td><td>{money(r.actual_cost)}</td><td>{ratio(r.earned_value,r.planned_value)}</td><td>{ratio(r.earned_value,r.actual_cost)}</td></tr>)}</tbody></table></div></section>
}
export function RoleAdmin({ project, readOnly=false }) {
  const [rows,setRows]=useState([]),[email,setEmail]=useState(''),[role,setRole]=useState('observer'),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  async function load(){setRows(checked(await supabase.from('project_memberships').select('*').eq('project_id',project.id)))}
  useEffect(()=>{setRows([]);setError('');load().catch(e=>setError(e.message))},[project.id])
  async function grant(e){e.preventDefault();setBusy(true);setError('');try{checked(await supabase.rpc('assign_project_role',{p_project_id:project.id,p_email:email.trim().toLowerCase(),p_role:role}));setEmail('');await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  async function revoke(userId){setBusy(true);try{checked(await supabase.from('project_memberships').delete().eq('project_id',project.id).eq('user_id',userId));await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  return <section className="module-panel"><h2>{readOnly?'Project roles · Read-only view':'Manage project roles'}</h2><p>{readOnly?'View all role assignments.':'Only existing email accounts can be assigned a role.'}  Revoking a role restores any existing resource-based access. Read-only roles grant access to this project only. Managing Level includes explicitly shared projects only.</p>{error&&<p role="alert">{error}</p>}{!readOnly&&<form onSubmit={grant}><label>Email<input type="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Role<select value={role} onChange={e=>setRole(e.target.value)}>{['observer','managing','controlling'].map(r=><option key={r} value={r}>{roles[r]}</option>)}</select></label><button disabled={busy}>Assign role</button></form>}<ul>{rows.map(r=><li key={r.user_id}>{r.email} · {roles[r.role]} {!readOnly&&<button disabled={busy} onClick={()=>revoke(r.user_id)}>Revoke role</button>}</li>)}</ul></section>
}
export function WeeklyReport({project,data,now}) {
  const m=metrics(data.tasks,data.reports,now)
  const latest=data.reports.filter(r=>Date.parse(r.created_at)>=+now-7*DAY).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
  return <section className="module-panel weekly-print"><h2>Weekly report · {project.name}</h2><p>As of: {date(now)} · Period: last seven days</p><p>Reported progress {pct(m.actual)}, tasks due {pct(m.target)}. {m.done} of {m.rows.length} tasks completed. {m.risk.length} schedule risks, {m.stale.length} tasks without recent reports.</p><h3>Risks</h3><ul>{m.risk.map(r=><li key={r.task.id}>{r.task.wbs} {r.task.name}</li>)}</ul><h3>Progress reports</h3><ul>{latest.map(r=><li key={r.id}>{date(r.created_at)} · {data.tasks.find(t=>t.id===r.task_id)?.name} · {r.percent_complete}% · {r.comment}</li>)}</ul><button className="no-print" onClick={()=>window.print()}>Print report / save as PDF</button></section>
}

export function Quality({project,data,role}) {
  const [issues,setIssues]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [form,setForm]=useState({task_id:'',title:'',description:'',due_date:''})
  const tasks=data.tasks.filter(t=>t.active!==false&&!t.is_summary)
  const statusLabel={open:'Open',in_progress:'In progress',closed:'Done'}
  async function load(){setIssues(checked(await supabase.from('project_issues').select('*').eq('project_id',project.id).order('created_at',{ascending:false})))}
  useEffect(()=>{load().catch(e=>setError(e.message))},[project.id])
  async function add(e){e.preventDefault();setBusy(true);setError('');try{checked(await supabase.from('project_issues').insert({...form,project_id:project.id,due_date:form.due_date||null}));setForm({task_id:'',title:'',description:'',due_date:''});await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  async function update(id,status){setBusy(true);try{checked(await supabase.from('project_issues').update({status}).eq('id',id));await load()}catch(e){setError(e.message)}finally{setBusy(false)}}
  return <section className="module-panel"><h2>Quality · Issues and actions</h2>{error&&<p role="alert">{error}</p>}<p>{issues.filter(i=>i.status!=='closed').length} open actions · {issues.filter(i=>i.status==='closed').length} closed</p>{canReport(role)&&<form onSubmit={add}><label>Task<select required value={form.task_id} onChange={e=>setForm({...form,task_id:e.target.value})}><option value="">Select a task</option>{tasks.map(t=><option key={t.id} value={t.id}>{t.wbs} {t.name}</option>)}</select></label><label>Issue<input required maxLength={200} value={form.title} onChange={e=>setForm({...form,title:e.target.value})}/></label><label>Description<textarea maxLength={5000} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label><label>Due by<input type="date" value={form.due_date} onChange={e=>setForm({...form,due_date:e.target.value})}/></label><button disabled={busy}>Add issue</button></form>}<div className="dashboard-scroll"><table><thead><tr><th>Task</th><th>Issue</th><th>Due</th><th>Status / action</th></tr></thead><tbody>{issues.map(i=><tr key={i.id}><td>{data.tasks.find(t=>t.id===i.task_id)?.name||'–'}</td><td><strong>{i.title}</strong><p>{i.description}</p></td><td>{date(i.due_date)}</td><td>{role==='pm'?<select aria-label="Status" disabled={busy} value={i.status} onChange={e=>update(i.id,e.target.value)}>{Object.entries(statusLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>:statusLabel[i.status]}</td></tr>)}</tbody></table></div></section>
}

export function ManagementReport({project,data,now}) {
  const r=managementSummary(data.tasks,data.reports,now)
  return <section className="module-panel weekly-print management-extract">
    <h2>Management Report · {project.name}</h2>
    <p>As of {date(now)} · Summary · Excludes financial data</p>
    <div className="kpi-grid">
      {[['Planned · tasks due',pct(r.target)],['Actual · reported progress',pct(r.actual)],['Change from last week',r.weeklyDelta==null?'–':(r.weeklyDelta>0?'+':'')+r.weeklyDelta.toFixed(1)+' pp'],['Completed',r.done+' / '+r.total],['Schedule risks',r.risks],['Missing reports (7 days)',r.stale]].map(([label,value])=><div className="kpi" key={label}><small>{label}</small><strong>{value}</strong></div>)}
    </div>
    <h3>Schedule forecast</h3><p>Planned finish: {date(r.plannedFinish)} · Forecast finish: {date(r.forecast)} · Variance: {r.deviation==null?'–':(r.deviation>0?'+':'')+r.deviation+' calendar days'}</p>
    <p className="small">This estimate excludes work calendars and the critical path. A project finish date is shown only when the required forecasts are available.</p>
    <h3>Critical project areas · Up to 5</h3>
    {r.criticalAreas.length?<div className="dashboard-scroll"><table><thead><tr><th>Area</th><th>Actual</th><th>Risks</th><th>Missing reports</th></tr></thead><tbody>{r.criticalAreas.map(a=><tr key={a.name}><td>{a.name}</td><td>{pct(a.progress)}</td><td>{a.risks}</td><td>{a.stale}</td></tr>)}</tbody></table></div>:<p>No critical areas identified in the available data.</p>}
    <h3>Key risks · Up to 5</h3>
    {r.topRisks.length?<ul>{r.topRisks.map(t=><li key={t.id}>{t.wbs} {t.name} · planned finish {date(t.finish)} · {t.status||'Overdue'}</li>)}</ul>:<p>No schedule risks identified.</p>}
    <h3>Action required</h3><ul>{r.risks>0&&<li>{r.risks} at-risk or overdue tasks to review with the people responsible.</li>}{r.stale>0&&<li>For {r.stale} tasks, request updated progress reports.</li>}{r.risks===0&&r.stale===0&&<li>Continue regular monitoring.</li>}</ul>
    <button className="no-print" onClick={()=>window.print()}>Print management report / save as PDF</button>
  </section>
}
export function ReadOnlyResources({data}) {
  return <section className="module-panel"><h2>Users and resources · Read-only view</h2><p>View assignments and access status. Only the PM can make changes.</p><div className="dashboard-scroll"><table><thead><tr><th>Resource</th><th>User</th><th>Access</th><th>Assigned tasks</th></tr></thead><tbody>{data.resources.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.auth_email||r.email||(r.auth_user_id?'Linked':'Not linked')}</td><td>{r.access_enabled?'Enabled':'Disabled'}</td><td>{data.links.filter(l=>l.resource_id===r.id).length}</td></tr>)}</tbody></table></div></section>
}
