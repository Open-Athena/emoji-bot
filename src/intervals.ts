/** Inclusive [oldest, latest] ranges of Slack message timestamps (fixed-width `ssssssssss.uuuuuu`, so strings sort numerically). */
export interface Interval { oldest: string, latest: string }

export function toTs(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`invalid timestamp seconds: ${seconds}`)
  const [whole, frac = ''] = seconds.toFixed(6).split('.')
  return `${whole.padStart(10, '0')}.${frac}`
}

export function normalizeTs(ts: string): string {
  const m = ts.match(/^(\d+)\.(\d{1,6})$/)
  if (!m) throw new Error(`invalid Slack ts: ${ts}`)
  return `${m[1].padStart(10, '0')}.${m[2].padEnd(6, '0')}`
}

/** Union of intervals; overlapping or touching ranges merge. */
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.oldest.localeCompare(b.oldest))
  const out: Interval[] = []
  for (const iv of sorted) {
    const last = out[out.length - 1]
    if (last && iv.oldest <= last.latest) {
      if (iv.latest > last.latest) last.latest = iv.latest
    } else out.push({ ...iv })
  }
  return out
}

/** Parts of `range` not covered, newest first. Degenerate (single-point) remainders at covered boundaries are dropped. */
export function gaps(range: Interval, covered: Interval[]): Interval[] {
  const out: Interval[] = []
  let cursor = range.latest
  for (const c of mergeIntervals(covered).reverse()) {
    if (c.latest < range.oldest) break
    if (c.oldest > cursor) continue
    if (c.latest < cursor) out.push({ oldest: c.latest > range.oldest ? c.latest : range.oldest, latest: cursor })
    if (c.oldest < cursor) cursor = c.oldest
    if (cursor <= range.oldest) break
  }
  if (cursor > range.oldest) out.push({ oldest: range.oldest, latest: cursor })
  return out.filter(g => g.oldest < g.latest)
}
