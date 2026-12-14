import { memo, useEffect, useState } from 'react'
import { tokensOf } from '../../../api'
import { fmt } from '../../data'
import { Icon } from '../../ui'
import { agent, elapsed, money, series, sessionTitle, statuses } from './events'

export function useClock(active) {
  const [now, setNow] = useState(() => Date.now() / 1000)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function Elapsed({ row, paused }) {
  const now = useClock(row.status === 'active' && !paused)
  return <dd>{elapsed(row, now)}</dd>
}

const Spark = memo(function Spark({ items, metric }) {
  const path = series(items, metric)
  if (!path) return null
  return (
    <svg className="rg-live-spark" data-metric={metric} viewBox="0 0 100 28" preserveAspectRatio="none"
      role="img" aria-label={metric === 'tokens' ? 'Cumulative tokens by event' : 'Cumulative cost by event'}>
      <path fill="currentColor" opacity=".12" d={path + 'V28H0Z'} />
      <path fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" vectorEffect="non-scaling-stroke" d={path} />
    </svg>
  )
})

/** The harness the session ran under, as its events say it: the app and its version, then its permission, approval,
 *  sandbox and reasoning settings, the git branch, and how it was started. */
function HarnessChips({ row }) {
  const h = row.harness || {}
  const name = [agent(row), h.harness_version].filter(Boolean).join(' ')
  const chips = [
    name && ['agent', name, 'The harness and its version'],
    h.permission_mode && ['sliders', `permission: ${h.permission_mode}`, 'The permission mode the agent ran in'],
    h.approval_policy && ['sliders', `approval: ${h.approval_policy}`, 'When the agent asks before acting'],
    h.sandbox && ['sliders', `sandbox: ${h.sandbox}`, 'What the agent may touch'],
    h.reasoning_effort && ['agent', `effort: ${h.reasoning_effort}`, 'The reasoning effort asked of the model'],
    h.git_branch && ['fork', `branch: ${h.git_branch}`, 'The git branch of the folder it ran in'],
    h.entrypoint && ['play', `started from: ${h.entrypoint}`, 'How the agent was started'],
  ].filter(Boolean)
  if (!chips.length) return null
  return <span className="rg-live-tags" data-el="live-harness">
    {chips.map(([icon, text, hint]) => <span key={text} data-hint={hint}><Icon name={icon} size={14} />{text}</span>)}</span>
}

export function Identity({ row, small = false }) {
  const cwd = small ? row.cwd?.split(/[\\/]/).filter(Boolean).at(-1) || row.cwd : row.cwd
  return (
    <span className="rg-live-tags">
      {!small && <HarnessChips row={row} />}
      {row.model && <span data-hint={row.model}><Icon name="pkg" size={14} />{row.model}</span>}
      {cwd && <span data-hint={row.cwd}><Icon name="case" size={14} />{cwd}</span>}
      {!small && row.host && <span data-hint="Host"><Icon name="monitor" size={14} />{row.host}</span>}
    </span>
  )
}

export function Header({ data, connection, toggle, failed }) {
  const { row, items, counts, cached } = data
  const paused = connection === 'Paused'
  const errors = (counts.error || 0) + Number(row.status === 'errored')
  return (
    <header className="rg-live-head" data-el="live-session-meta">
      <div className="rg-live-line">
        <h2 data-hint={sessionTitle(row)}>{sessionTitle(row)}</h2>
        <span className="rg-live-badge" data-state={row.status}>{statuses[row.status] || row.status}</span>
        <div className="rg-live-connection">
          <span role="status" className="rg-live-badge" data-state={connection}>
            <i className="rg-live-dot" />{connection === 'Live' ? 'SSE live' : connection}
          </span>
          {connection !== 'Ended' && <button type="button" className="rg-btn sm" onClick={toggle}
            data-hint="Pause or resume display. Capture continues on the server.">
            <Icon name={paused ? 'play' : 'pause'} />{paused ? 'Resume' : 'Pause'}
          </button>}
        </div>
      </div>
      <Identity row={row} />
      {failed && <p role="alert" className="rg-live-failure">Session update failed. Retrying…</p>}
      {row.error && <div className="rg-live-failure" role="region" aria-label="Session error" tabIndex={0}><Icon name="alert" size={16} />{row.error}</div>}
      <dl className="rg-live-metrics" aria-label="Session telemetry">
        <div data-hint={row.started && 'Started ' + row.started}><dt>Elapsed</dt><Elapsed row={row} paused={paused} /></div>
        <div className="rg-live-metric-spark" data-hint="Total input and output tokens"><dt>Total tokens</dt><dd><span>{fmt.int(tokensOf(row))}</span><Spark items={items} metric="tokens" /></dd></div>
        <div className="rg-live-breakdown">
          <dt>Input</dt><dd>{fmt.int(row.input_tokens)}</dd>
          <dt>Output</dt><dd>{fmt.int(row.output_tokens)}</dd>
          <dt data-hint="Input tokens read from cache">Cached</dt><dd>{fmt.int(cached)}</dd>
        </div>
        <div className="rg-live-metric-spark"><dt>Cost (USD)</dt><dd><span>{money(row.cost_usd)}</span><Spark items={items} metric="cost" /></dd></div>
        <div data-hint="Tool calls and shell commands"><dt>Tool calls</dt><dd>{fmt.int(row.tool_calls)}</dd></div>
        <div data-hint="Error events and session failures"><dt>Errors</dt><dd data-state={errors ? 'errored' : undefined}>{errors}</dd></div>
      </dl>
    </header>
  )
}
