import assert from 'node:assert/strict'
import test from 'node:test'
import { getIntlLocale, getLanguage, setLanguage, subscribeLanguage, tr } from '../src/locale.js'
import { workspaceNavigation } from '../src/workspaceMode.js'
import { scheduleStatus } from '../src/scheduleStatus.js'

test('language changes update visible labels while workspace IDs remain stable', t => {
  t.after(() => setLanguage('en'))
  const changes = []
  const unsubscribe = subscribeLanguage(() => changes.push(getLanguage()))
  t.after(unsubscribe)

  assert.equal(getLanguage(), 'en')
  assert.deepEqual(workspaceNavigation('resource', 'field', false), [['progress', 'Tasks'], ['drawings', 'Drawing revisions']])

  setLanguage('de')
  assert.equal(getIntlLocale(), 'de-DE')
  assert.deepEqual(workspaceNavigation('resource', 'field', false), [['progress', 'Aufgaben'], ['drawings', 'Zeichnungsrevisionen']])
  assert.equal(scheduleStatus(null).label, 'Vorgang nicht verfügbar')

  setLanguage('fi')
  assert.equal(getIntlLocale(), 'fi-FI')
  assert.deepEqual(workspaceNavigation('resource', 'field', false), [['progress', 'Tehtävät'], ['drawings', 'Piirustusrevisiot']])
  assert.equal(scheduleStatus(null).label, 'Tehtävä ei ole käytettävissä')
  assert.equal(tr(' Sign out '), ' Kirjaudu ulos ')

  setLanguage('fr')
  setLanguage('fi')
  assert.deepEqual(changes, ['de', 'fi'])
})
