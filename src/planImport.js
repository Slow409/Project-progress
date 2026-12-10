import { tr } from './locale.js'
export function parseProjectXml(xml, fileName) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error(tr("XML with document type or entity declarations is unsupported."))
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error(tr("The XML file is damaged or incomplete."))
  const root = doc.documentElement
  if (!root || root.localName !== 'Project' || root.namespaceURI !== 'http://schemas.microsoft.com/project') throw new Error(tr("Select an XML file from Microsoft Project. Export MPP files as XML first."))
  const nodes = (parent, name) => Array.from(parent?.childNodes || []).filter((node) => node.nodeType === 1 && node.localName === name)
  const field = (parent, name) => nodes(parent, name)[0]?.textContent?.trim() || ''
  const group = (name, item) => nodes(nodes(root, name)[0], item)
  const date = (value) => /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''
  const hours = value => {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(value || '')
    if (!m || !m.slice(1).some(Boolean)) return null
    const total = Number(m[1]||0)*24 + Number(m[2]||0) + Number(m[3]||0)/60 + Number(m[4]||0)/3600
    return Number.isFinite(total) && total >= 0 ? total : null
  }
  const resources = group('Resources', 'Resource').filter((node) => field(node, 'UID') !== '0' && field(node, 'Name') && field(node, 'IsNull') !== '1').map((node) => ({ uid: field(node, 'UID'), name: field(node, 'Name') }))
  const assignments = group('Assignments', 'Assignment').map((node) => ({ taskUid: field(node, 'TaskUID'), resourceUid: field(node, 'ResourceUID'), units: field(node, 'Units'), work: field(node, 'Work') }))
  const seen = new Set()
  const tasks = group('Tasks', 'Task').filter((node) => field(node, 'UID') !== '0' && field(node, 'IsNull') !== '1').map((node) => {
    const uid = field(node, 'UID')
    if (!uid || seen.has(uid)) throw new Error(tr("A task UID is missing or duplicated. Export the plan again from Microsoft Project."))
    seen.add(uid)
    const percent = Number(field(node, 'PercentComplete') || '0')
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error(tr("The project plan contains an invalid progress value."))
    const baseline = nodes(node,'Baseline').find(b=>field(b,'Number')==='0')
    return { baselineStart: date(field(baseline,'Start')), baselineFinish: date(field(baseline,'Finish')), workHours: hours(field(node,'Work')), msProjectUid: uid, text: field(node, 'Name') || `${tr("Task ")}${uid}`, wbs: field(node, 'WBS') || field(node, 'OutlineNumber'), outlineLevel: Number(field(node, 'OutlineLevel')) || 1,
      isSummary: field(node, 'Summary') === '1', isMilestone: field(node, 'Milestone') === '1', planStart: date(field(node, 'Start')), planFinish: date(field(node, 'Finish')), planDuration: field(node, 'Duration'),
      dueDate: date(field(node, 'Finish')), importedProgress: percent, resourceNames: resources.filter((resource) => assignments.some((assignment) => assignment.taskUid === uid && assignment.resourceUid === resource.uid)).map((resource) => resource.name),
      predecessorUids: nodes(node, 'PredecessorLink').map((link) => field(link, 'PredecessorUID')) }
  })
  if (!tasks.length) throw new Error(tr("The file contains no importable tasks."))
  const starts = tasks.map((task) => task.planStart).filter(Boolean).sort()
  const finishes = tasks.map((task) => task.planFinish).filter(Boolean).sort()
  return { name: field(root, 'Title') || field(root, 'Name') || fileName.replace(/\.xml$/i, ''), sourceGuid: field(root, 'GUID').replace(/[{}]/g, '').toLowerCase(), fileName, resources, assignments, tasks,
    startDate: starts[0] || date(field(root, 'StartDate')), endDate: finishes[finishes.length - 1] || date(field(root, 'FinishDate')) }
}

