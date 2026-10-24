import { useMemo, useState, type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'

export interface PickOption { id: string, label: string, hint?: string, badge?: string, icon?: ReactNode }

/**
 * Type-ahead adder for one tag-filter dimension. Enter adds the highlighted match as "only", Shift+Enter as "exclude";
 * picked entries leave the suggestions (they're shown and removed as chips elsewhere).
 */
export function Picker({ label, options, selected, onPick, placeholder }: {
  label: string
  options: PickOption[]
  selected: Map<string, string>
  onPick: (id: string, state: 'in' | 'out') => void
  placeholder?: string
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase().replace(/^[#:@]/, '').replace(/:$/, '')
    if (!needle) return []
    const starts = (o: PickOption) => o.label.toLowerCase().replace(/^[#:]/, '').startsWith(needle) || !!o.hint?.toLowerCase().replace(/^@/, '').startsWith(needle)
    return options.filter(o => selected.get(o.id) !== 'in' && selected.get(o.id) !== 'out' &&
      (o.label.toLowerCase().includes(needle) || o.hint?.toLowerCase().includes(needle) || o.id.toLowerCase() === needle))
      .sort((a, b) => Number(starts(b)) - Number(starts(a)) || a.label.localeCompare(b.label))
      .slice(0, 8)
  }, [query, options, selected])
  const pick = (o: PickOption, state: 'in' | 'out') => {
    onPick(o.id, state)
    setQuery('')
    setHighlight(0)
  }
  return <div className="picker">
    <input aria-label={label} placeholder={placeholder ?? label} value={query} role="combobox" aria-expanded={open && matches.length > 0}
      onChange={e => { setQuery(e.target.value); setHighlight(0); setOpen(true) }}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(h => Math.min(h + 1, matches.length - 1)) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight(h => Math.max(h - 1, 0)) }
        else if (e.key === 'Enter' && matches[highlight]) { e.preventDefault(); pick(matches[highlight], e.shiftKey ? 'out' : 'in') }
        else if (e.key === 'Escape') setQuery('')
      }} />
    {open && matches.length > 0 && <ul className="picker-list" role="listbox">{matches.map((o, i) =>
      <li key={o.id} role="option" aria-selected={i === highlight} className={i === highlight ? 'highlight' : ''}
        onMouseEnter={() => setHighlight(i)} onMouseDown={e => e.preventDefault()}>
        <span className="picker-label">{o.icon}{o.label}{o.badge && <span className="app-badge">{o.badge}</span>}{o.hint && <small>{o.hint}</small>}</span>
        <button className="icon small" aria-label={`Only ${o.label}`} onClick={() => pick(o, 'in')}><Plus size={13} /></button>
        <button className="icon small" aria-label={`Exclude ${o.label}`} onClick={() => pick(o, 'out')}><Minus size={13} /></button>
      </li>)}</ul>}
  </div>
}
