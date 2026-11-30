import test from 'node:test'
import assert from 'node:assert/strict'
import { workspaceMode, workspaceNavigation } from '../src/workspaceMode.js'

test('Field is restricted to PM and resource', () => {
  assert.equal(workspaceMode('pm', 'field'), 'field')
  assert.equal(workspaceMode('pm', null), 'control')
  assert.equal(workspaceMode('resource', 'control'), 'field')
  for (const role of ['observer', 'managing', 'controlling']) assert.equal(workspaceMode(role, 'field'), 'control')
})

test('Field never displays control or finance modules', () => {
  for (const role of ['pm', 'resource']) assert.deepEqual(workspaceNavigation(role, 'field', true), [['progress', 'Aufgaben']])
})

test('Control retains role-specific financial visibility', () => {
  for (const role of ['pm', 'controlling', 'observer', 'managing', 'resource']) {
    const keys = workspaceNavigation(role, 'control', false).map(([key]) => key)
    assert.equal(keys.includes('finance'), ['pm', 'controlling'].includes(role))
  }
})
