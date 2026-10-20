import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { auditAvatars, candidateNames, resolveEmoji } from '../cli/avatar-audit'
import type { AdminEmoji, SlackUser } from '../src/types'

const user: SlackUser = {
  id: 'U1', deleted: false, is_bot: false,
  profile: { real_name: 'Ryan Williams', display_name: 'rw', avatar_hash: 'hash', image_192: 'https://asset/avatar' },
}
const emoji = (name: string, alias = ''): AdminEmoji => ({
  name, is_alias: alias ? 1 : 0, alias_for: alias, url: `https://asset/${name}`,
  created: 1, team_id: 'T', user_id: 'U', user_display_name: 'Someone', can_delete: false, synonyms: [],
})

test('discovers first/full/display names and explicit overrides', () => {
  assert.deepEqual(candidateNames(user, 'custom-name'), ['customname', 'rw', 'ryanwilliams', 'ryan'])
})

test('resolves aliases and rejects cycles and missing targets', () => {
  const target = emoji('ryan')
  const alias = emoji('rw', 'ryan')
  const inventory = new Map([target, alias].map(e => [e.name, e]))
  assert.deepEqual(resolveEmoji(alias, inventory), target)
  assert.equal(resolveEmoji(emoji('cycle', 'cycle'), new Map([['cycle', emoji('cycle', 'cycle')]])), undefined)
  assert.equal(resolveEmoji(emoji('unknown', 'absent'), inventory), undefined)
})

test('verifies identical assets only; different bytes remain unverified, not stale', async () => {
  const report = await auditAvatars([user], [emoji('ryan'), emoji('rw', 'ryan')], {}, [],
    async () => new Response('same'))
  assert.deepEqual(report.summary, {
    'verified-current': 1, 'candidate-unverified': 0, ambiguous: 0, missing: 0, stale: 0,
  })
  assert.deepEqual(report.users[0].candidates.map(c => [c.name, c.comparison, c.resolvedName]), [
    ['ryan', 'verified-current', 'ryan'], ['rw', 'verified-current', 'ryan'],
  ])
  const different = await auditAvatars([user], [emoji('ryan')], {}, [],
    async url => new Response(String(url)))
  assert.equal(different.users[0].status, 'candidate-unverified')
  assert.equal(different.users[0].candidates[0].evidence, 'different-bytes-not-proof-of-staleness')
})

test('filters active humans, reports ambiguous names and missing candidates', async () => {
  const users = [user, { ...user, id: 'bot', is_bot: true }, { ...user, id: 'deleted', deleted: true }]
  const report = await auditAvatars(users, [emoji('ryan'), emoji('ryan-williams')], {}, ['RYAN'],
    async url => new Response(String(url)))
  assert.deepEqual(report.users.map(u => [u.id, u.status]), [['U1', 'ambiguous']])
  const missing = await auditAvatars([user], [], {}, [], async () => new Response('avatar'))
  assert.deepEqual(missing.users.map(u => [u.id, u.status]), [['U1', 'missing']])
  assert.deepEqual((await auditAvatars(users, [], {}, ['nobody'])).users, [])
})
