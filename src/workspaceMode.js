import { tr } from './locale.js'
// Presentation only. Supabase remains the authority for all access and writes.
export function workspaceMode(role, requested, compact = false) {
  if (role === 'resource') return 'field'
  if (role === 'pm' && (requested === 'field' || (requested !== 'control' && compact))) return 'field'
  return 'control'
}

export function workspaceNavigation(role, mode, hasPortfolio) {
  if (workspaceMode(role, mode) === 'field') return [['progress', tr("Tasks")], ['drawings', tr("Drawing revisions")]]
  return [
    ['dashboard', tr("Dashboard")], ['schedule', tr("Scheduling")],
    ['progress', tr("Tasks & attachments")], ['quality', tr("Quality")], ['drawings', tr("Drawing revisions")], ['reporting', tr("Reporting")],
    ...(['pm', 'controlling'].includes(role) ? [['finance', tr("Controlling")]] : []),
    ...(['pm', 'observer', 'managing'].includes(role) ? [['management-report', tr("Management Report")], ['admin', tr("Administration")]] : []),
    ...(hasPortfolio ? [['portfolio', tr("Managing Level")]] : []),
  ]
}

export function defaultWorkspaceModule(role, mode) {
  if (mode === 'field') return 'progress'
  return role === 'controlling' ? 'finance' : 'dashboard'
}

// Keep matching tasks and their ancestors so the project hierarchy stays intact.
export function tasksForResource(tasks, links, resourceId) {
  if (!resourceId) return tasks
  const byUid = new Map(tasks.map(task => [task.project_task_uid, task]))
  const ids = new Set(links.filter(link => link.resource_id === resourceId).map(link => link.task_id))
  for (const task of tasks) {
    if (!ids.has(task.id)) continue
    let parent = byUid.get(task.parent_task_uid)
    while (parent && !ids.has(parent.id)) {
      ids.add(parent.id)
      parent = byUid.get(parent.parent_task_uid)
    }
  }
  return tasks.filter(task => ids.has(task.id))
}
