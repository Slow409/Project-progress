import test from 'node:test'
import assert from 'node:assert/strict'
import { workspaceMode, workspaceNavigation, defaultWorkspaceModule, tasksForResource } from '../src/workspaceMode.js'

test('Field is restricted to PM and resource', () => {
  assert.equal(workspaceMode('pm', 'field'), 'field')
  assert.equal(workspaceMode('pm', null), 'control')
  assert.equal(workspaceMode('resource', 'control'), 'field')
  for (const role of ['observer', 'managing', 'controlling']) assert.equal(workspaceMode(role, 'field'), 'control')
})

test('Field never displays control or finance modules', () => {
  for (const role of ['pm', 'resource']) assert.deepEqual(workspaceNavigation(role, 'field', true), [['progress', 'Tasks'], ['drawings', 'Drawing revisions']])
})

test('Control retains role-specific financial visibility', () => {
  for (const role of ['pm', 'controlling', 'observer', 'managing', 'resource']) {
    const keys = workspaceNavigation(role, 'control', false).map(([key]) => key)
    assert.equal(keys.includes('finance'), ['pm', 'controlling'].includes(role))
  }
})

test('PM starts in compact mode on smartphones unless explicitly overridden', () => {
  assert.equal(workspaceMode('pm', null, true), 'field')
  assert.equal(workspaceMode('pm', 'control', true), 'control')
  assert.equal(workspaceMode('pm', null, false), 'control')
  assert.equal(workspaceMode('managing', null, true), 'control')
  assert.equal(defaultWorkspaceModule('controlling', 'control'), 'finance')
  assert.equal(defaultWorkspaceModule('resource', 'field'), 'progress')
})
test('Resource filter preserves ancestors and excludes unrelated tasks', () => {
  const tasks = [
    {id:'root',project_task_uid:1},
    {id:'a',project_task_uid:2,parent_task_uid:1},
    {id:'b',project_task_uid:3,parent_task_uid:2},
    {id:'c',project_task_uid:4,parent_task_uid:1},
  ]
  const links = [{task_id:'b',resource_id:'r1'},{task_id:'c',resource_id:'r2'}]
  assert.deepEqual(tasksForResource(tasks,links,'r1').map(t=>t.id), ['root','a','b'])
  assert.deepEqual(tasksForResource(tasks,links,''), tasks)
  assert.deepEqual(tasksForResource(tasks,links,'missing'), [])
})
