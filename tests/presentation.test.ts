import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { names, who } from '../src/formats'
import { parsePresentation } from '../src/presentation'
import { weekStart } from '../src/rollup'

test('presentation is explicit, scoped, and preserves unknown labels', () => {
  const a = parsePresentation({ contributorNames: { UALICE: 'Alice' }, avatarAliases: { 'alice-example': 'alice' } })
  const b = parsePresentation({ contributorNames: { UALICE: 'Different Workspace' } })
  assert.deepEqual([who('UALICE', 'Original', false, a), who('UALICE', 'Original', false, b), who('UALICE', 'Original', false)],
    ['Alice', 'Different Workspace', 'Original'])
  assert.equal(who('UALICE', 'Original', false, { contributorNames: { UALICE: '<@USER> & <!here>' } }), '&lt;@USER&gt; &amp; &lt;!here&gt;')
  assert.equal(names([{ name: 'alice-example' }, { name: 'constructor' }] as Parameters<typeof names>[0], a), ':alice: :constructor:')
})

test('invalid avatar shortcodes cannot inject mentions or arbitrary message content', () => {
  assert.throws(() => parsePresentation({ avatarEmoji: { UALICE: '<@USER>' } }), { message: 'invalid presentation.avatarEmoji entry: UALICE' })
  assert.throws(() => parsePresentation({ contributorNames: [] }), { message: 'invalid presentation.contributorNames' })
  assert.deepEqual(parsePresentation(), {})
  assert.deepEqual(parsePresentation({ threadReplies: 'person-day' }), { threadReplies: 'person-day' })
  assert.throws(() => parsePresentation({ threadReplies: 'person-week' }), { message: 'invalid presentation.threadReplies' })
})

test('week boundaries are configurable and preserve the original Friday convention', () => {
  const ts = Date.parse('2026-10-11T12:00:00Z') / 1000
  assert.deepEqual([weekStart(ts), weekStart(ts, 1), weekStart(ts, 0)],
    ['2026-10-09', '2026-10-05', '2026-10-11'].map(d => Date.parse(d) / 1000))
  assert.throws(() => weekStart(ts, 7), { message: 'weekStartsOn must be 0 (Sunday) through 6 (Saturday)' })
})
