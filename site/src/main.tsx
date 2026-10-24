import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { AuthGate, SignInPanel, useWhoami } from '@open-athena/auth/react'
import { ArrowLeft, ArrowUpRight, BarChart3, ChevronDown, ChevronRight, Grid2X2, Hash, ListFilter, LogOut, MessageSquare, Search, Smile, X } from 'lucide-react'
import { useFloating, useHover, useFocus, useInteractions, FloatingPortal } from '@floating-ui/react'
import { keepPreviousData } from '@tanstack/react-query'
import { parseFilters, usageMessages, usageReport } from '../../src/usage'
import { byUser } from '../../src/formats'
import type { AdminEmoji } from '../../src/types'
import type { SiteData, UsageData, UsageMessage } from './types'
import { demoCatalog, demoData, demoRows, demoSymbols } from './demo'
import './style.scss'

const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 30_000 } } })
const isDemo = location.pathname === '/demo'
const initial = new URLSearchParams(location.search)

function Tooltip({ label, children }: { label: string, children: React.ReactElement }) {
  const [open, setOpen] = useState(false)
  const { refs, floatingStyles, context } = useFloating({ open, onOpenChange: setOpen, placement: 'top' })
  const { getReferenceProps, getFloatingProps } = useInteractions([useHover(context), useFocus(context)])
  return <><span ref={refs.setReference} {...getReferenceProps()}>{children}</span>{open && <FloatingPortal><span className="tooltip" ref={refs.setFloating} style={floatingStyles} {...getFloatingProps()}>{label}</span></FloatingPortal>}</>
}

function Emoji({ name, size = 'normal' }: { name: string, size?: 'normal' | 'large' }) {
  return <Tooltip label={`:${name}:`}><span className={`emoji ${size}`}>
    {isDemo ? demoSymbols[name] ?? '◻' : <img src={`/api/emoji?name=${encodeURIComponent(name)}`} alt={`:${name}:`} loading="lazy" />}
  </span></Tooltip>
}

const USAGE_KEYS = ['since', 'until', 'channels', 'excludeChannels', 'users', 'excludeUsers', 'authors', 'excludeAuthors']

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (response.status === 401) { client.clear(); location.reload(); throw new Error('Sign-in expired') }
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.json() as Promise<T>
}

/** Demo usage applies the same report code to fixture rows; date bounds mirror the server's. */
function demoFiltered(qs: string) {
  const p = new URLSearchParams(qs)
  const lo = p.get('since') ? Date.parse(`${p.get('since')}T00:00:00Z`) / 1000 : 0
  const hi = p.get('until') ? Date.parse(`${p.get('until')}T00:00:00Z`) / 1000 + 86400 : Infinity
  const inRange = (r: { ts: string }) => Number(r.ts) >= lo && Number(r.ts) < hi
  return { rows: { reactions: demoRows.reactions.filter(inRange), inline: demoRows.inline.filter(inRange) }, filters: parseFilters(p) }
}
function demoUsage(qs: string): UsageData {
  const { rows, filters } = demoFiltered(qs)
  return { report: usageReport(rows, demoCatalog, filters),
    channels: [{ id: 'CGENERAL', name: 'general', shared: false, messages: 6, coverage: [{ oldest: '1792108800.000000', latest: '1792627200.000000' }] },
      { id: 'CRESEARCH', name: 'research', shared: false, messages: 4, coverage: [{ oldest: '1792108800.000000', latest: '1792627200.000000' }] }],
    collection: { lastRun: null, pendingThreads: 0, jobs: [] } }
}
function demoMessages(qs: string, emoji: string): UsageMessage[] {
  const { rows, filters } = demoFiltered(qs)
  return usageMessages(rows, demoCatalog, filters, emoji)
}

function collectionSummary(usage: UsageData): string {
  const covered = usage.channels.filter(c => c.coverage.length).length
  const pending = usage.collection.jobs.filter(j => !j.done)
  return `Collected from ${covered} of ${usage.channels.length} public channels.` +
    (pending.length || usage.collection.pendingThreads ? ` Collection in progress (${pending.reduce((n, j) => n + j.remainingGaps, 0)} history gaps, ${usage.collection.pendingThreads} threads pending).` : '')
}

function Workspace({ data }: { data: SiteData }) {
  const [params, setParams] = useState(initial)
  const [openWeek, setOpenWeek] = useState<string | null>(data.weeks[0]?.date ?? null)
  const [filterOpen, setFilterOpen] = useState(false)
  const view = params.get('view') ?? 'feed'
  const search = params.get('q') ?? ''
  const selected = params.get('emoji')
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value); else next.delete(key)
    history.replaceState(null, '', `${location.pathname}?${next}`)
    setParams(next)
  }
  const values = (key: string) => (params.get(key) ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const usageQs = new URLSearchParams(USAGE_KEYS.flatMap(k => params.get(k) ? [[k, params.get(k)!]] : [])).toString()
  const usageQuery = useQuery({ queryKey: ['private', 'usage', usageQs], enabled: !isDemo && (view === 'usage' || !!selected),
    queryFn: () => getJson<UsageData>(`/api/usage?${usageQs}`), placeholderData: keepPreviousData })
  const messagesQuery = useQuery({ queryKey: ['private', 'usage-messages', selected, usageQs], enabled: !isDemo && !!selected,
    queryFn: () => getJson<UsageMessage[]>(`/api/usage/messages?${usageQs}&emoji=${encodeURIComponent(selected!)}`) })
  const usage = isDemo ? demoUsage(usageQs) : usageQuery.data
  const selectedMessages = isDemo ? (selected ? demoMessages(usageQs, selected) : undefined) : messagesQuery.data
  const report = usage?.report
  const channelName = (id: string) => usage?.channels.find(c => c.id === id)?.name ?? id
  const dateMatches = (ts: number) => (!params.get('since') || ts >= Date.parse(`${params.get('since')}T00:00:00Z`) / 1000) &&
    (!params.get('until') || ts < Date.parse(`${params.get('until')}T00:00:00Z`) / 1000 + 86400)
  const names = data.presentation.contributorNames ?? {}
  const label = (id: string, fallback?: string) => names[id] ?? fallback ?? id
  const matches = (e: AdminEmoji) => `${e.name} ${label(e.user_id, e.user_display_name)}`.toLowerCase().includes(search.toLowerCase()) &&
    (!params.get('creator') || e.user_id === params.get('creator')) && dateMatches(e.created)
  const current = new Map(data.catalog.map(e => [e.name, e]))
  const selectedEmoji = data.catalog.find(e => e.name === selected)
  const link = (ts?: string) => ts && !isDemo ? `https://${data.teamDomain}.slack.com/archives/${data.channel}/p${ts.replace('.', '')}` : undefined
  const roster = (rows: AdminEmoji[]) => byUser(rows).map(([id, es]) => <div className="contributor" key={id}>
    {data.presentation.avatarEmoji?.[id] ? <Emoji name={data.presentation.avatarEmoji[id]} /> : <span className="initial">{label(id, es[0].user_display_name).slice(0, 1)}</span>}
    <button className="person" onClick={() => set('creator', id)}>{label(id, es[0].user_display_name)}</button><span className="dash">—</span>
    <span className="emoji-run">{[...new Map(es.filter(e => current.has(e.name)).map(e => [e.name, e])).values()].map(e => <button className="emoji-button" key={e.name} onClick={() => set('emoji', e.name)}><Emoji name={e.name} /></button>)}</span>
  </div>)
  return <div className="workspace">
    <header><a className="brand" href={isDemo ? '/demo' : '/'}><Smile size={23} /><strong>Emoji</strong><span>Workspace</span></a><div className="header-right"><span className="status"><span />{isDemo ? 'Synthetic demo' : data.teamDomain}</span>{!isDemo && <Tooltip label="Sign out"><button className="icon" aria-label="Sign out" onClick={async () => { await fetch('/api/auth/logout', { method: 'POST' }); client.clear(); location.reload() }}><LogOut size={17} /></button></Tooltip>}</div></header>
    <aside className="sidebar"><div className="nav-label">Workspace</div>{[
      ['feed', MessageSquare, 'Emoji feed'], ['usage', BarChart3, 'Usage'], ['catalog', Grid2X2, 'Catalog'],
    ].map(([key, Icon, title]) => { const Glyph = Icon as typeof Smile; return <button key={key as string} className={`nav-item ${view === key ? 'active' : ''}`} onClick={() => set('view', key as string)}><Glyph size={18} />{title as string}{key === 'catalog' && <small>{data.catalog.length}</small>}</button> })}
      <div className="sidebar-bottom"><span>Inventory observed</span><strong>{data.observedAt ?? 'Unavailable'}</strong><span>{usage ? `${usage.channels.filter(c => c.coverage.length).length} of ${usage.channels.length} channels collected` : ''}</span></div>
    </aside>
    <main><div className="page-title"><div><h1>{view === 'feed' ? 'Emoji feed' : view === 'usage' ? 'Usage' : 'Emoji catalog'}</h1><p>{view === 'feed' ? 'Weekly additions and daily threads' : view === 'usage' ? 'Custom emoji reactions and inline use · grouped by message date' : `${data.catalog.length} custom emoji and aliases`}</p></div><button className={`filter-toggle ${filterOpen ? 'chosen' : ''}`} onClick={() => setFilterOpen(!filterOpen)}><ListFilter size={16} />Filters</button></div>
      <div className="toolbar"><label className="search"><Search size={17} /><input aria-label="Search emoji or contributors" placeholder="Search emoji or contributors" value={search} onChange={e => set('q', e.target.value)} />{search && <button className="icon" aria-label="Clear search" onClick={() => set('q', '')}><X size={15} /></button>}</label>
        <select aria-label={view === 'usage' ? 'Reactor' : 'Contributor'} value={params.get(view === 'usage' ? 'users' : 'creator') ?? ''} onChange={e => set(view === 'usage' ? 'users' : 'creator', e.target.value)}><option value="">{view === 'usage' ? 'All reactors' : 'All contributors'}</option>{(view === 'usage' ? Object.entries(names) : byUser(data.catalog).map(([id, es]) => [id, label(id, es[0].user_display_name)])).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
      </div>
      {filterOpen && <section className="filters"><label>From<input type="date" value={params.get('since') ?? ''} onChange={e => set('since', e.target.value)} /></label><label>Through<input type="date" value={params.get('until') ?? ''} onChange={e => set('until', e.target.value)} /></label>{view === 'usage' && [['channels', 'Include channels'], ['excludeChannels', 'Exclude channels'], ['users', 'Include reactors'], ['excludeUsers', 'Exclude reactors'], ['authors', 'Include target authors'], ['excludeAuthors', 'Exclude target authors']].map(([key, title]) => <label key={key}>{title}<input value={params.get(key) ?? ''} placeholder="IDs, comma-separated" onChange={e => set(key, e.target.value)} /></label>)}</section>}
      {view === 'feed' && <div className="feed">{data.weeks.map(week => {
        const rows = week.emoji.filter(matches)
        if (!rows.length) return null
        return <section className="week" key={week.date}><div className="week-head"><div className="bot-avatar">🤖</div><div><h2>Week of {new Date(`${week.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}<span className="app-badge">APP</span></h2><span>{rows.length} observed uploads{rows.some(e => e.is_alias) ? ` · ${rows.filter(e => e.is_alias).length} aliases` : ''}</span></div>{link(week.ts) && <a className="icon slack-link" aria-label="Open weekly post in Slack" href={link(week.ts)} target="_blank" rel="noreferrer"><ArrowUpRight size={16} /></a>}</div>
          <div className="week-body">{roster(rows)}<button className="thread-toggle" onClick={() => setOpenWeek(openWeek === week.date ? null : week.date)}>{openWeek === week.date ? <ChevronDown size={15} /> : <ChevronRight size={15} />}{week.days.length} daily replies</button>
          {openWeek === week.date && <div className="replies">{week.days.map(day => <div className="reply" key={day.date}><div className="reply-date">{day.date}{link(day.ts) && <a href={link(day.ts)} target="_blank" rel="noreferrer"><ArrowUpRight size={13} /></a>}</div>{roster(day.emoji.filter(matches))}</div>)}</div>}</div></section>
      })}</div>}
      {view === 'catalog' && <div className="catalog">{data.catalog.filter(matches).map(e => <button className="catalog-item" key={e.name} onClick={() => set('emoji', e.name)}><Emoji name={e.name} size="large" /><code>:{e.name}:</code><span>{label(e.user_id, e.user_display_name)}</span>{!!e.is_alias && <small>alias</small>}</button>)}</div>}
      {view === 'usage' && (report ? <><div className="usage-summary"><strong>{report.leaderboard.reduce((n, r) => n + r.reactions, 0)}</strong><span>{report.metric}</span><strong>{report.leaderboard.reduce((n, r) => n + r.inline, 0)}</strong><span>inline uses</span><span>{report.unattributedReactions} reactions without actor attribution</span></div>
        <div className="chart" aria-label="Reactions and inline uses by message date">{report.byMessageDate.map(d => { const max = Math.max(1, ...report.byMessageDate.map(x => x.reactions + x.inline)); return <div key={d.date}><span>{d.reactions + d.inline}</span><i className="inline-bar" style={{ height: `${d.inline / max * 100}px` }} /><i style={{ height: `${Math.max(2, d.reactions / max * 100)}px` }} /><small>{d.date.slice(5)}</small></div> })}</div>
        <table><thead><tr><th>Emoji</th><th>Reactions</th><th>Inline</th><th>Messages</th><th>Known actors</th></tr></thead><tbody>{report.leaderboard.filter(r => !search || r.emoji.includes(search)).map(r => <tr key={`${r.emoji}:${r.asset}`}><td><button className="table-emoji" onClick={() => set('emoji', r.emoji)}><Emoji name={r.emoji} /><code>:{r.emoji}:</code></button></td><td>{r.reactions}</td><td>{r.inline}</td><td>{r.messages}</td><td>{r.knownActors}</td></tr>)}</tbody></table>
        <p className="coverage">{report.actorCoverage} {usage && collectionSummary(usage)}</p></>
        : <div className="empty"><BarChart3 size={32} /><h2>{usageQuery.isError ? 'Usage unavailable' : 'Loading usage…'}</h2></div>)}
    </main>
    {selected && <aside className="detail"><div className="detail-header"><strong>Emoji details</strong><button className="icon" aria-label="Close details" onClick={() => set('emoji', '')}><X size={18} /></button></div><Emoji name={selected} size="large" /><h2>:{selected}:</h2>{selectedEmoji && <dl><dt>Added by</dt><dd>{label(selectedEmoji.user_id, selectedEmoji.user_display_name)}</dd><dt>Added</dt><dd>{new Date(selectedEmoji.created * 1000).toLocaleDateString()}</dd><dt>Aliases</dt><dd>{selectedEmoji.synonyms.filter(n => n !== selected).join(', ') || 'None'}</dd></dl>}<h3>Used on messages</h3>{selectedMessages?.map(r => <a className="message-ref" key={`${r.channel}:${r.ts}`} href={isDemo ? undefined : `https://${data.teamDomain}.slack.com/archives/${r.channel}/p${r.ts.replace('.', '')}`} target="_blank" rel="noreferrer"><Hash size={14} /><span>{channelName(r.channel)}<small>{new Date(Number(r.ts) * 1000).toLocaleDateString()}{r.reactions ? ` · ${r.reactions} reactions` : ''}{r.inline ? ` · ${r.inline} inline` : ''}</small></span><ArrowUpRight size={14} /></a>)}{selectedMessages?.length === 0 && <p className="coverage">No collected uses.</p>}</aside>}
  </div>
}

function PrivateWorkspace() {
  const { data, error, isPending } = useQuery({ queryKey: ['private', 'dataset'], queryFn: async () => {
    const response = await fetch('/api/data')
    if (response.status === 401) { client.clear(); location.reload(); throw new Error('Sign-in expired') }
    if (!response.ok) throw new Error('Workspace data is unavailable')
    return response.json() as Promise<SiteData>
  } })
  if (isPending) return <div className="loading">Loading workspace…</div>
  if (error) return <div className="loading" role="alert">{error.message}<button onClick={() => client.invalidateQueries({ queryKey: ['private'] })}>Retry</button></div>
  return <Workspace data={data!} />
}

function AuthWorkspace() {
  const { error, refresh } = useWhoami()
  if (error) return <div className="sign-in" role="alert"><Smile size={36} /><h1>Workspace unavailable</h1><p>The authentication service is not available.</p><button onClick={refresh}>Retry</button><br /><a href="/demo">View synthetic demo</a></div>
  return <AuthGate loading={<div className="loading">Checking access…</div>} signIn={refresh => <div className="sign-in"><Smile size={36} /><h1>Emoji Workspace</h1><SignInPanel title="Sign in to your workspace" googleUrl="/api/auth/google" oneTap={import.meta.env.VITE_GOOGLE_CLIENT_ID ? { clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID } : undefined} onSignedIn={() => { refresh(); client.invalidateQueries({ queryKey: ['private'] }) }} classNames={{ root: 'auth-panel', title: 'auth-title', divider: 'auth-divider' }} requestAccess={{ classNames: { form: 'access-form', field: 'access-field', label: 'access-label', input: 'access-input', button: 'access-button', message: 'access-message' } }} /><a href="/demo">View synthetic demo</a></div>}><PrivateWorkspace /></AuthGate>
}

function App() {
  return <QueryClientProvider client={client}>{isDemo ? <Workspace data={demoData} /> : <AuthWorkspace />}</QueryClientProvider>
}

createRoot(document.getElementById('root')!).render(<App />)
