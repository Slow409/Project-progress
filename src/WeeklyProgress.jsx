import { useMemo, useState } from 'react'
import { progressScopes, weeklyProgress } from './weeklyProgress.js'

const segments = [
  { key: 'done', label: 'Done', color: '#329961' },
  { key: 'active', label: 'In progress', color: '#e7bc32' },
  { key: 'late', label: 'Overdue', color: '#d45850' },
  { key: 'pending', label: 'Not started / no report', color: '#b7c1cb' },
]
const percent = value => value == null ? '–' : `${Math.round(value)} %`
export default function WeeklyProgress({ data, project, owner, now }) {
  const [scopeId, setScopeId] = useState('all')
  const [selected, setSelected] = useState(null)
  const scopes = useMemo(() => progressScopes(data.tasks, project, owner), [data.tasks, project, owner])
  const scope = scopes.find(s => s.id === scopeId) || scopes[0]
  const chart = useMemo(() => weeklyProgress(scope.tasks, data.reports, now), [scope, data.reports, now])
  const weeks = chart.weeks
  const width = Math.max(680, weeks.length * 46 + 120), height = 380
  const left = 58, right = width - 58, top = 44, bottom = 302
  const maxCount = Math.max(4, ...weeks.map(w => w.done + w.active + w.late + w.pending))
  const ceiling = Math.ceil(maxCount / 4) * 4
  const x = i => left + (i + .5) * (right - left) / Math.max(1, weeks.length)
  const y = value => bottom - value / ceiling * (bottom - top)
  const py = value => bottom - value / 100 * (bottom - top)
  const points = key => weeks.map((w, i) => w[key] == null ? null : `${x(i)},${py(w[key])}`).filter(Boolean).join(' ')
  const detail = weeks.find(w => w.key === selected) || weeks.find(w => w.current) || weeks[0]
  return <section className="weekly-progress" aria-labelledby="weekly-title">
    <h3 id="weekly-title">Weekly progress and S-curve</h3>
    <label>Report for<select value={scope.id} onChange={e => { setScopeId(e.target.value); setSelected(null) }}>{scopes.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
    <p>{chart.total} active tasks · as of: {now.toLocaleString('en-GB', { timeZone: 'Europe/Berlin' })} (Berlin)</p>
    {!owner && <p>This report includes only the tasks shared with you.</p>}
    {chart.omitted > 0 && <p role="status">{chart.omitted} tasks with no valid planned finish are excluded from the chart.</p>}
    {chart.error && <p role="alert">{chart.error}</p>}
    {!weeks.length ? <p>This area has no tasks with a valid planned finish date.</p> : <>
      <div className="weekly-legend">{segments.map(s => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}<span><i className="weekly-plan" />Cumulative planned</span><span><i className="weekly-actual" />Cumulative actual</span></div>
      <div className="weekly-scroll" tabIndex="0" role="region" aria-label="Weekly overview. Scroll horizontally if needed.">
        <svg className="weekly-chart" viewBox={`0 0 ${width} ${height}`} style={{ minWidth: width }} role="img" aria-label={`${scope.label}: Tasks by planned finish week. Stacked columns show current status. Lines show cumulative planned and actual progress.`}>
          <text x={left} y="18">Tasks per week</text><text x={right} y="18" textAnchor="end">Cumulative (%)</text>
          {[0, 1, 2, 3, 4].map(i => <g key={i}><line x1={left} x2={right} y1={y(i * ceiling / 4)} y2={y(i * ceiling / 4)} className="weekly-grid" /><text x={left - 10} y={y(i * ceiling / 4) + 4} textAnchor="end">{i * ceiling / 4}</text><text x={right + 8} y={py(i * 25) + 4}>{i * 25} %</text></g>)}
          {weeks.map((week, i) => {
            let sum = 0
            return <g key={week.key}>
              {week.current && <rect x={x(i) - (right - left) / weeks.length / 2} y={top} width={(right - left) / weeks.length} height={bottom - top} fill="#edf2f7" />}
              {segments.map(s => { const base = sum; sum += week[s.key]; return <rect key={s.key} x={x(i) - 13} y={y(sum)} width="26" height={y(base) - y(sum)} fill={s.color} /> })}
              {(i % Math.max(1, Math.ceil(weeks.length / 16)) === 0 || i === weeks.length - 1) && <text x={x(i)} y={bottom + 22} textAnchor="middle"><tspan x={x(i)}>{week.label.split(' / ')[0]}</tspan><tspan x={x(i)} dy="15">{week.label.split(' / ')[1]}</tspan></text>}
            </g>
          })}
          <polyline points={points('plan')} fill="none" stroke="#2874b2" strokeWidth="3" strokeDasharray="7 4" />
          <polyline points={points('actual')} fill="none" stroke="#754ab4" strokeWidth="3" />
          {weeks.map((week, i) => <g key={week.key}>{week.actual !== null && <circle cx={x(i)} cy={py(week.actual)} r="3" fill="#754ab4" />}<rect x={x(i) - (right - left) / weeks.length / 2} y={top} width={(right - left) / weeks.length} height={bottom - top} fill="transparent" className="weekly-hit" role="button" tabIndex="0" aria-label={`${week.label}: ${week.done} erledigt, ${week.active} in progress, ${week.late} overdue, ${week.pending} open, planned ${percent(week.plan)}, actual ${percent(week.actual)}`} onClick={() => setSelected(week.key)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(week.key) } }}><title>{`${week.label}: ${week.done} done · ${week.active} in progress · ${week.late} overdue · planned ${percent(week.plan)} · actual ${percent(week.actual)}`}</title></rect></g>)}
          <text x={(left + right) / 2} y={height - 8} textAnchor="middle">Planned finish · week / year</text>
        </svg>
      </div>
      {detail && <p className="weekly-detail" aria-live="polite"><strong>{detail.label}{detail.current ? ' · current week' : ''}</strong>: {detail.done} done · {detail.active} in progress · {detail.late} overdue · {detail.pending} open | planned {percent(detail.plan)} · actual {percent(detail.actual)}</p>}
      <details><summary>Weekly data table</summary><div className="dashboard-scroll"><table><thead><tr><th>Week</th><th>Done</th><th>In progress</th><th>Overdue</th><th>Open / no report</th><th>Cumulative planned</th><th>Cumulative actual</th></tr></thead><tbody>{weeks.map(w => <tr key={w.key}><td>{w.label}</td><td>{w.done}</td><td>{w.active}</td><td>{w.late}</td><td>{w.pending}</td><td>{percent(w.plan)}</td><td>{percent(w.actual)}</td></tr>)}</tbody></table></div></details>
      <details className="schedule-help"><summary>How the chart is calculated</summary><p>Each column contains the tasks scheduled to finish that week. Current status is green at 100%, red when the planned finish has passed and progress is below 100%, yellow when partial progress was reported and the task is still on schedule, and gray when no start was reported. Overdue tasks stay red while in progress.</p><p>The planned curve counts tasks due by each week’s end. The actual curve uses each task’s latest report by that date, including partial progress. The current week uses progress reported to date. Future actual values are left blank. Tasks with no historical report count as 0%.</p><p>Tasks are weighted equally and summary tasks are excluded from the count. The curves use the current plan and tasks with valid planned finish dates. They exclude older plan versions and work-hours weighting. The schedule status also considers forecast risk. Red in this weekly view means already overdue.</p></details>
    </>}
  </section>
}
