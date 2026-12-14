import { memo, useMemo, useState } from 'react'
import { fmt } from '../../data'
import { Icon, Loading, ErrorState } from '../../ui'
import { Identity, useClock } from './Header'
import { agent, elapsed, money, sessionTitle, statuses } from './events'

const groups = { ...statuses, unknown: 'Unknown' }

// a session's project is the folder its agent ran in; the list can show one project's sessions, kept for next time
const PROJECT_KEY = 'rig.live.project'
const NO_FOLDER = '-'
const folderOf = (row) => (typeof row.cwd === 'string' && row.cwd.trim() ? row.cwd.trim().replace(/\/+$/, '') || '/' : NO_FOLDER)
const readProject = () => { try { return localStorage.getItem(PROJECT_KEY) || '' } catch { return '' } }
const keepProject = (v) => { try { if (v) localStorage.setItem(PROJECT_KEY, v); else localStorage.removeItem(PROJECT_KEY) } catch { /* this visit only */ } }

/** [[folder, label, count]] in the order the list shows them, No folder last; a name two folders share shows its parent. */
function projectsOf(sessions) {
  const counts = new Map()
  for (const row of sessions) counts.set(folderOf(row), (counts.get(folderOf(row)) || 0) + 1)
  const folders = [...counts.keys()].filter((f) => f !== NO_FOLDER)
  const tail = (f, n) => f.split('/').filter(Boolean).slice(-n).join('/') || f
  const names = folders.map((f) => tail(f, 1))
  const out = folders.map((f, i) => [f, names.indexOf(names[i]) !== names.lastIndexOf(names[i]) ? tail(f, 2) : names[i], counts.get(f)])
  return counts.has(NO_FOLDER) ? [...out, [NO_FOLDER, 'No folder', counts.get(NO_FOLDER)]] : out
}

const SessionRow = memo(function SessionRow({ row, selected, open, now }) {
  const tokens = row.input_tokens == null && row.output_tokens == null ? 'tokens not recorded'
    : (row.input_tokens ?? '—') + ' in · ' + (row.output_tokens ?? '—') + ' out'
  return (
    <button type="button" className="rg-live-row" aria-pressed={selected} data-el="live-session" data-session={row.id} onClick={() => open(row.id)}>
      <span className="rg-live-line" data-state={row.status}>
        <i className="rg-live-dot" data-hint={row.updated && 'Last update ' + row.updated} />
        <span className="rg-live-state">{groups[row.status]}</span>
        <span className="rg-live-title">{sessionTitle(row)}</span>
        {selected && <Icon name="chevr" size={15} />}
      </span>
      <Identity row={row} small />
      <span className="rg-live-preview" data-hint={tokens}>
        {row.event_count != null && <span>{fmt.plural(row.event_count, 'event')}</span>}
        <span>{elapsed(row, now)}</span>
        {row.cost_usd != null && <span>{money(row.cost_usd)}</span>}
        <span className="sr-only">{tokens}</span>
      </span>
    </button>
  )
})

export function SessionRail({ list, sessions, id, open }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [picked, setPicked] = useState(readProject)
  const projects = useMemo(() => projectsOf(sessions), [sessions])
  const project = projects.some(([f]) => f === picked) ? picked : ''
  const now = useClock(sessions.some(row => row.status === 'active'))
  const match = query.trim().toLowerCase()
  const visible = useMemo(() => sessions.filter(row => (!filter || filter === row.status) && (!project || folderOf(row) === project) &&
    [row.title, row.id, row.source, agent(row), row.cwd, row.host, row.model].join(' ').toLowerCase().includes(match)), [sessions, filter, project, match])
  return (
    <section className="rg-live-list" data-el="live-sessions" aria-label="Sessions">
      {sessions.length > 0 && <>
        <div className="rg-live-project">
          <select className="rg-selc" aria-label="Project" data-el="live-project" value={project}
            onChange={e => { setPicked(e.target.value); keepProject(e.target.value) }}>
            <option value="">All projects</option>
            {projects.map(([folder, label, n]) => <option key={folder} value={folder}>{label} ({n})</option>)}
          </select>
        </div>
        <div className="rg-live-filters">
          <label className="rg-search"><Icon name="search" size={14} />
            <input type="text" className="rg-inp" value={query} placeholder="Find sessions" aria-label="Search sessions" onChange={e => setQuery(e.target.value)} />
          </label>
          <select className="rg-selc" aria-label="Session status" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">All</option>
            {Object.entries(groups).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
          </select>
        </div>
        <div className="rg-live-rows">
          {Object.entries(groups).map(([status, label]) => {
            const group = visible.filter(row => row.status === status)
            return group.length > 0 && <div key={status}>
              <h3>{label} <span>{group.length}</span></h3>
              {group.map(row => <SessionRow key={row.id} row={row} selected={row.id === id} open={open} now={row.status === 'active' ? now : null} />)}
            </div>
          })}
          {!visible.length && <p className="rg-live-message">No matching sessions</p>}
        </div>
      </>}
      {list.loading && !list.data && <Loading label="Reading live sessions…" />}
      {list.error && list.data && <p role="alert">Session list may be stale. Retrying…</p>}
      {list.error && !list.data && <ErrorState error={list.error} onRetry={list.reload} what="Live sessions" />}
    </section>
  )
}
