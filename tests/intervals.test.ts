import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { gaps, mergeIntervals, normalizeTs, toTs } from '../src/intervals'

const iv = (oldest: number, latest: number) => ({ oldest: toTs(oldest), latest: toTs(latest) })

test('timestamps are fixed-width so string order is numeric order', () => {
  assert.equal(toTs(1729700000.5), '1729700000.500000')
  assert.equal(toTs(5), '0000000005.000000')
  assert.equal(normalizeTs('1729700000.12'), '1729700000.120000')
  assert.throws(() => normalizeTs('abc'), /invalid Slack ts/)
})

test('merge unions overlapping and touching ranges', () => {
  assert.deepEqual(mergeIntervals([iv(50, 60), iv(10, 20), iv(20, 30), iv(55, 70), iv(40, 45)]),
    [iv(10, 30), iv(40, 45), iv(50, 70)])
})

test('gaps are the uncovered parts of a range, newest first', () => {
  assert.deepEqual(gaps(iv(0, 100), []), [iv(0, 100)])
  assert.deepEqual(gaps(iv(0, 100), [iv(0, 100)]), [])
  assert.deepEqual(gaps(iv(0, 100), [iv(-0, 200)]), [])
  assert.deepEqual(gaps(iv(0, 100), [iv(90, 150), iv(40, 60), iv(-0, 10)]), [iv(60, 90), iv(10, 40)])
  assert.deepEqual(gaps(iv(20, 100), [iv(0, 30), iv(70, 80), iv(120, 130)]), [iv(80, 100), iv(30, 70)])
  assert.deepEqual(gaps(iv(20, 100), [iv(101, 130), iv(0, 19)]), [iv(20, 100)])
})
