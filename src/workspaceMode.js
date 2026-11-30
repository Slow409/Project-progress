// Presentation only. Supabase remains the authority for all access and writes.
export function workspaceMode(role, requested) {
  if (role === 'resource') return 'field'
  if (role === 'pm' && requested === 'field') return 'field'
  return 'control'
}

export function workspaceNavigation(role, mode, hasPortfolio) {
  if (workspaceMode(role, mode) === 'field') return [['progress', 'Aufgaben']]
  return [
    ['dashboard', 'Dashboard'], ['schedule', 'Terminplanung'],
    ['progress', 'Aufgaben & Belege'], ['quality', 'Qualität'], ['reporting', 'Reporting'],
    ...(['pm', 'controlling'].includes(role) ? [['finance', 'Controlling']] : []),
    ...(['pm', 'observer', 'managing'].includes(role) ? [['management-report', 'Management Report'], ['admin', 'Administration']] : []),
    ...(hasPortfolio ? [['portfolio', 'Managing Level']] : []),
  ]
}
