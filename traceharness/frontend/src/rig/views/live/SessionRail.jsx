import { memo, useMemo, useState } from 'react'
import { fmt } from '../../data'
import { Icon, Loading, ErrorState } from '../../ui'
import { Identity, useClock } from './Header'
import { agent, elapsed, money, sessionTitle, statuses } from './events'

const groups = { ...statuses, unknown: 'Unknown' }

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
  const now = useClock(sessions.some(row => row.status === 'active'))
  const match = query.trim().toLowerCase()
  const visible = useMemo(() => sessions.filter(row => (!filter || filter === row.status) &&
    [row.title, row.id, row.source, agent(row), row.cwd, row.host, row.model].join(' ').toLowerCase().includes(match)), [sessions, filter, match])
  return (
    <section className="rg-live-list" data-el="live-sessions" aria-label="Sessions">
      {sessions.length > 0 && <>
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
