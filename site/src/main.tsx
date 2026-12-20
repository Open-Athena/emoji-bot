import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { AuthGate, OA_BRAND, OaSignInButton, SignInPanel, useWhoami } from '@open-athena/auth/react'
import '@open-athena/auth/react/ui.css'
import { ArrowLeft, ArrowUpRight, BarChart3, ChevronDown, ChevronRight, Grid2X2, Hash, ListFilter, LogOut, MessageSquare, Minus, Plus, Search, Smile, X } from 'lucide-react'
import { boolParam, defStringParam, enumParam, stringParam, tagFilterParam, useUrlStates, type TagFilters } from 'use-prms'
import { useFloating, useHover, useFocus, useInteractions, FloatingPortal } from '@floating-ui/react'
import { keepPreviousData } from '@tanstack/react-query'
import { FILTER_KEYS, parseFilters, usageMessages, usageReport } from '../../src/usage'
import { byUser } from '../../src/formats'
import type { AdminEmoji } from '../../src/types'
import type { SiteData, UsageData, UsageMessage, WorkspaceUser } from './types'
import { Picker, type PickOption } from './Picker'
import { demoCatalog, demoData, demoRows, demoSymbols } from './demo'
import './style.scss'

const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 30_000 } } })
const isDemo = location.pathname === '/demo'

const CLICK_BUCKETS = 10

/** Per-emoji histogram of reaction tallies: bar k is how many messages carried it with k clicks (last bar is k or more). */
function Clicks({ hist }: { hist: [number, number][] }) {
  if (!hist.length) return null
  const bars = Array.from({ length: CLICK_BUCKETS }, () => 0)
  for (const [k, n] of hist) bars[Math.min(k, CLICK_BUCKETS) - 1] += n
  const max = Math.max(...bars)
  return <span className="clicks" aria-label="Messages by reaction count">{bars.map((n, i) => {
    const k = i + 1 === CLICK_BUCKETS ? `${CLICK_BUCKETS}+` : `${i + 1}`
    return <Tooltip key={i} label={`${n} message${n === 1 ? '' : 's'} with ${k} click${k === '1' ? '' : 's'}`}>
      <i style={{ height: n ? `${Math.max(2, n / max * 20)}px` : 0 }} /></Tooltip>
  })}</span>
}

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

const urlSpec = {
  view: enumParam('feed', ['feed', 'usage', 'catalog'] as const),
  q: defStringParam(''), emoji: stringParam(), creator: stringParam(), since: stringParam(), until: stringParam(),
  ch: tagFilterParam<string>(), who: tagFilterParam<string>(), by: tagFilterParam<string>(), em: tagFilterParam<string>(),
  bots: boolParam,
}
type Dim = keyof typeof FILTER_KEYS
const DIMS = Object.keys(FILTER_KEYS) as Dim[]
type Scalar = 'view' | 'q' | 'emoji' | 'creator' | 'since' | 'until'
/** The server reads the same tag-filter syntax (`a -b`). */
const tokens = (m: TagFilters<string>) => [...m].filter(([, state]) => state !== 'off').map(([k, state]) => (state === 'out' ? `-${k}` : k)).join(' ')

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
  return { report: usageReport(rows, { catalog: demoCatalog, bots: new Set(['UBOT']) }, filters),
    users: { UALICE: { name: 'Alice', bot: false }, USAM: { name: 'Sam', bot: false }, UBOT: { name: 'Robot', bot: true } },
    channels: [{ id: 'CGENERAL', name: 'general', shared: false, messages: 6, coverage: [{ oldest: '1792108800.000000', latest: '1792627200.000000' }] },
      { id: 'CRESEARCH', name: 'research', shared: false, messages: 4, coverage: [{ oldest: '1792108800.000000', latest: '1792627200.000000' }] }],
    collection: { lastRun: null, pendingThreads: 0, jobs: [] } }
}
function demoMessages(qs: string, emoji: string): UsageMessage[] {
  const { rows, filters } = demoFiltered(qs)
  return usageMessages(rows, { catalog: demoCatalog, bots: new Set(['UBOT']) }, filters, emoji)
}

const DEMO_USERS: WorkspaceUser[] = [{ id: 'UALICE', name: 'Alice', handle: 'alice', bot: false },
  { id: 'USAM', name: 'Sam', handle: 'sam', bot: false }, { id: 'UBOT', name: 'Robot', handle: 'robot', bot: true }]

function collectionSummary(usage: UsageData): string {
  const covered = usage.channels.filter(c => c.coverage.length).length
  const pending = usage.collection.jobs.filter(j => !j.done)
  return `Collected from ${covered} of ${usage.channels.length} public channels.` +
    (pending.length || usage.collection.pendingThreads ? ` Collection in progress (${pending.reduce((n, j) => n + j.remainingGaps, 0)} history gaps, ${usage.collection.pendingThreads} threads pending).` : '')
}

function Workspace({ data }: { data: SiteData }) {
  const { values: u, setValues } = useUrlStates(urlSpec)
  const [openWeek, setOpenWeek] = useState<string | null>(data.weeks[0]?.date ?? null)
  const [filterOpen, setFilterOpen] = useState(false)
  const { view, q: search, emoji: selected } = u
  const set = (key: Scalar, value: string) => setValues({ [key]: value || undefined })
  const toggle = (dim: Dim, id: string, state: 'in' | 'out') => {
    const next = new Map(u[dim])
    if (next.get(id) === state) next.delete(id); else next.set(id, state)
    setValues({ [dim]: next })
  }
  const usageQs = new URLSearchParams([
    ...(['since', 'until'] as const).flatMap(k => u[k] ? [[k, u[k]!]] : []),
    ...DIMS.flatMap(d => tokens(u[d]) ? [[d, tokens(u[d])]] : []),
    ...(u.bots ? [['bots', '']] : []),
  ]).toString()
  const usageQuery = useQuery({ queryKey: ['private', 'usage', usageQs], enabled: !isDemo && (view === 'usage' || !!selected),
    queryFn: () => getJson<UsageData>(`/api/usage?${usageQs}`), placeholderData: keepPreviousData })
  const messagesQuery = useQuery({ queryKey: ['private', 'usage-messages', selected, usageQs], enabled: !isDemo && !!selected,
    queryFn: () => getJson<UsageMessage[]>(`/api/usage/messages?${usageQs}&emoji=${encodeURIComponent(selected!)}`) })
  const usersQuery = useQuery({ queryKey: ['private', 'users'], enabled: !isDemo && view === 'usage', staleTime: 3_600_000,
    queryFn: () => getJson<WorkspaceUser[]>('/api/users') })
  const usage = isDemo ? demoUsage(usageQs) : usageQuery.data
  const workspaceUsers = isDemo ? DEMO_USERS : usersQuery.data ?? []
  const selectedMessages = isDemo ? (selected ? demoMessages(usageQs, selected) : undefined) : messagesQuery.data
  const report = usage?.report
  const channelName = (id: string) => usage?.channels.find(c => c.id === id)?.name ?? id
  const dateMatches = (ts: number) => (!u.since || ts >= Date.parse(`${u.since}T00:00:00Z`) / 1000) &&
    (!u.until || ts < Date.parse(`${u.until}T00:00:00Z`) / 1000 + 86400)
  const names = data.presentation.contributorNames ?? {}
  const label = (id: string, fallback?: string) => names[id] ?? fallback ?? id
  const personName = (id: string) => usage?.users[id]?.name ?? workspaceUsers.find(w => w.id === id)?.name ?? names[id] ?? id
  const peopleOptions: PickOption[] = workspaceUsers.map(w => ({ id: w.id, label: w.name, hint: `@${w.handle}`, badge: w.bot ? 'BOT' : undefined }))
  const pickerOptions: Record<Dim, PickOption[]> = {
    who: peopleOptions, by: peopleOptions,
    ch: (usage?.channels ?? []).map(c => ({ id: c.id, label: `#${c.name}`, badge: c.shared ? 'SHARED' : undefined })),
    em: data.catalog.filter(e => !e.is_alias && !e.unavailable).map(e => ({ id: e.name, label: `:${e.name}:`, icon: <Emoji name={e.name} /> })),
  }
  const chipLabel = (dim: Dim, id: string) => dim === 'ch' ? `#${channelName(id)}` : dim === 'em' ? `:${id}:` : personName(id)
  const chips = DIMS.flatMap(d => [...u[d]].flatMap(([id, state]) => state === 'off' ? [] : [{ d, id, state }]))
  const incex = (dim: Dim, id: string) => <span className="incex">{(['in', 'out'] as const).map(state =>
    <Tooltip key={state} label={state === 'in' ? `Only ${chipLabel(dim, id)}` : `Exclude ${chipLabel(dim, id)}`}>
      <button className={`icon small ${u[dim].get(id) === state ? 'on' : ''}`} aria-label={state === 'in' ? 'Only this' : 'Exclude'}
        onClick={e => { e.stopPropagation(); toggle(dim, id, state) }}>{state === 'in' ? <Plus size={13} /> : <Minus size={13} />}</button>
    </Tooltip>)}</span>
  const matches = (e: AdminEmoji) => `${e.name} ${label(e.user_id, e.user_display_name)}`.toLowerCase().includes(search.toLowerCase()) &&
    (!u.creator || e.user_id === u.creator) && dateMatches(e.created)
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
        {view === 'usage'
          ? <label className="bots-toggle"><input type="checkbox" checked={!u.bots} onChange={e => setValues({ bots: !e.target.checked })} />Hide bots</label>
          : <select aria-label="Contributor" value={u.creator ?? ''} onChange={e => set('creator', e.target.value)}><option value="">All contributors</option>{byUser(data.catalog).map(([id, es]) => <option key={id} value={id}>{label(id, es[0].user_display_name)}</option>)}</select>}
      </div>
      {filterOpen && <section className="filters"><label>From<input type="date" value={u.since ?? ''} onChange={e => set('since', e.target.value)} /></label><label>Through<input type="date" value={u.until ?? ''} onChange={e => set('until', e.target.value)} /></label></section>}
      {view === 'usage' && <div className="pickers">{DIMS.map(d => <Picker key={d} label={FILTER_KEYS[d]} options={pickerOptions[d]} selected={u[d]}
        placeholder={`${FILTER_KEYS[d]}…`} onPick={(id, state) => toggle(d, id, state)} />)}</div>}
      {view === 'usage' && !!chips.length && <div className="chips">{chips.map(c => <span className={`chip ${c.state}`} key={`${c.d}:${c.id}`}>
        {FILTER_KEYS[c.d]}: {c.state === 'out' ? 'not ' : ''}{chipLabel(c.d, c.id)}
        <button className="icon small" aria-label="Remove filter" onClick={() => toggle(c.d, c.id, c.state as 'in' | 'out')}><X size={12} /></button></span>)}
        <button className="clear-chips" onClick={() => setValues(Object.fromEntries(DIMS.map(d => [d, new Map()])))}>Clear</button></div>}
      {view === 'feed' && <div className="feed">{data.weeks.map(week => {
        const rows = week.emoji.filter(matches)
        if (!rows.length) return null
        return <section className="week" key={week.date}><div className="week-head"><div className="bot-avatar">🤖</div><div><h2>Week of {new Date(`${week.date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}<span className="app-badge">APP</span></h2><span>{rows.length} observed uploads{rows.some(e => e.is_alias) ? ` · ${rows.filter(e => e.is_alias).length} aliases` : ''}</span></div>{link(week.ts) && <a className="icon slack-link" aria-label="Open weekly post in Slack" href={link(week.ts)} target="_blank" rel="noreferrer"><ArrowUpRight size={16} /></a>}</div>
          <div className="week-body">{roster(rows)}<button className="thread-toggle" onClick={() => setOpenWeek(openWeek === week.date ? null : week.date)}>{openWeek === week.date ? <ChevronDown size={15} /> : <ChevronRight size={15} />}{week.days.length} daily replies</button>
          {openWeek === week.date && <div className="replies">{week.days.map(day => <div className="reply" key={day.ts}><div className="reply-date">{day.date}{link(day.ts) && <a href={link(day.ts)} target="_blank" rel="noreferrer"><ArrowUpRight size={13} /></a>}</div>{roster(day.emoji.filter(matches))}</div>)}</div>}</div></section>
      })}</div>}
      {view === 'catalog' && <div className="catalog">{data.catalog.filter(matches).map(e => <button className="catalog-item" key={e.name} onClick={() => set('emoji', e.name)}><Emoji name={e.name} size="large" /><code>:{e.name}:</code><span>{label(e.user_id, e.user_display_name)}</span>{!!e.is_alias && <small>alias</small>}</button>)}</div>}
      {view === 'usage' && (report ? <><div className="usage-summary"><strong>{report.leaderboard.reduce((n, r) => n + r.reactions, 0)}</strong><span>{report.metric}</span><strong>{report.leaderboard.reduce((n, r) => n + r.inline, 0)}</strong><span>inline uses</span><span>{report.unattributedReactions} reactions without actor attribution</span></div>
        <div className="chart" aria-label="Reactions and inline uses by message date">{report.byMessageDate.map(d => { const max = Math.max(1, ...report.byMessageDate.map(x => x.reactions + x.inline)); return <div key={d.date}><span>{d.reactions + d.inline}</span><i className="inline-bar" style={{ height: `${d.inline / max * 100}px` }} /><i style={{ height: `${Math.max(2, d.reactions / max * 100)}px` }} /><small>{d.date.slice(5)}</small></div> })}</div>
        <table><thead><tr><th>Emoji</th><th>Reactions</th><th>Inline</th><th>Messages</th><th>Known actors</th><th><Tooltip label={`Messages by reaction count: 1, 2, … ${CLICK_BUCKETS}+ clicks`}><span>Clicks per message</span></Tooltip></th><th /></tr></thead><tbody>{report.leaderboard.filter(r => !search || r.emoji.includes(search)).map(r => <tr key={`${r.emoji}:${r.asset}`}><td><button className="table-emoji" onClick={() => set('emoji', r.emoji)}><Emoji name={r.emoji} /><code>:{r.emoji}:</code></button></td><td>{r.reactions}</td><td>{r.inline}</td><td>{r.messages}</td><td>{r.knownActors}</td><td><Clicks hist={r.clicks} /></td><td>{incex('em', r.emoji)}</td></tr>)}</tbody></table>
        <div className="breakdowns">
          <table><thead><tr><th>People</th><th>Reactions</th><th>Inline</th><th /></tr></thead><tbody>{report.people.filter(p => !search || personName(p.id).toLowerCase().includes(search.toLowerCase())).map(p => <tr key={p.id}><td><span className="name">{personName(p.id)}{usage?.users[p.id]?.bot && <span className="app-badge">BOT</span>}</span></td><td>{p.reactions}</td><td>{p.inline}</td><td>{incex('who', p.id)}</td></tr>)}</tbody></table>
          <table><thead><tr><th>Channels</th><th>Reactions</th><th>Inline</th><th /></tr></thead><tbody>{report.channels.map(c => <tr key={c.id}><td><span className="name">#{channelName(c.id)}{usage?.channels.find(x => x.id === c.id)?.shared && <span className="app-badge">SHARED</span>}</span></td><td>{c.reactions}</td><td>{c.inline}</td><td>{incex('ch', c.id)}</td></tr>)}</tbody></table>
        </div>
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

/** The org's sign-in broker (login.oa.dev, login.hccs.dev), named at build time by the site config's `oaLogin.name`. */
const OA_LOGIN_NAME: string = import.meta.env.VITE_OA_LOGIN_NAME ?? ''

/** "Sign in with <org>": the primary way in where a broker is configured, Google then being for guests. A failed broker
 *  sign-in comes back here as `?error=oa:<reason>`, dropped from where it returns to. */
function BrokerSignIn({ name }: { name: string }) {
  const params = new URLSearchParams(location.search)
  const error = params.get('error')?.match(/^oa:(.*)$/)?.[1]
  params.delete('error')
  const next = `${location.pathname}${params.size ? `?${params}` : ''}`
  return <div className="auth-panel">
    <p className="auth-title">Sign in to your workspace</p>
    <OaSignInButton href={`/auth/oa?next=${encodeURIComponent(next)}`} brand={name === 'OA' ? OA_BRAND : { name, mark: <Smile size={20} /> }} />
    {error && <p className="auth-error">Sign-in with {name} failed ({error}). Try again.</p>}
    <div className="auth-divider" />
  </div>
}

function AuthWorkspace() {
  const { error, refresh } = useWhoami()
  if (error) return <div className="sign-in" role="alert"><Smile size={36} /><h1>Workspace unavailable</h1><p>The authentication service is not available.</p><button onClick={refresh}>Retry</button><br /><a href="/demo">View synthetic demo</a></div>
  return <AuthGate loading={<div className="loading">Checking access…</div>} signIn={refresh => <div className="sign-in"><Smile size={36} /><h1>Emoji Workspace</h1>{OA_LOGIN_NAME && <BrokerSignIn name={OA_LOGIN_NAME} />}<SignInPanel title={OA_LOGIN_NAME ? false : 'Sign in to your workspace'} googleLabel={OA_LOGIN_NAME ? 'Guests: continue with Google' : undefined} googleUrl="/api/auth/google" oneTap={import.meta.env.VITE_GOOGLE_CLIENT_ID ? { clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID } : undefined} onSignedIn={() => { refresh(); client.invalidateQueries({ queryKey: ['private'] }) }} classNames={{ root: 'auth-panel', title: 'auth-title', divider: 'auth-divider' }} requestAccess={{ classNames: { form: 'access-form', field: 'access-field', label: 'access-label', input: 'access-input', button: 'access-button', message: 'access-message' } }} /><a href="/demo">View synthetic demo</a></div>}><PrivateWorkspace /></AuthGate>
}

function App() {
  return <QueryClientProvider client={client}>{isDemo ? <Workspace data={demoData} /> : <AuthWorkspace />}</QueryClientProvider>
}

createRoot(document.getElementById('root')!).render(<App />)
