import { useState } from 'react'
import { IS_STATIC } from '../../api'
import { Unavailable } from '../unavailable'
import { useApi } from '../data'
import { useRig } from '../context'
import { makeSpec } from '../route'
import { ErrorState, Icon, Loading, PageHeader } from '../ui'
import { Activity } from './live/Activity'
import { CopyButton } from './live/CopyButton'
import { Header } from './live/Header'
import { SessionRail } from './live/SessionRail'
import { useSession } from './live/useSession'
import './live.css'

export const WATCH_CMD = 'traceharness livesentinel --watch --allow-defaults --yes'

function Setup() {
  return (
    <div className="rg-live-setup">
      <p>Run this in a terminal on the machine where you code. It approves the default session folders and forwards new activity to this console.</p>
      <div className="rg-live-command">
        <code data-el="live-cmd">{WATCH_CMD}</code>
        <CopyButton value={WATCH_CMD} label="Copy command" />
      </div>
      <p>Start a turn in Claude Code, Codex, Qwen Code or Cursor. The session will appear here automatically.</p>
      <details><summary>Privacy and remote setup</summary>
        <p>Anyone with access to this console can read prompts and tool arguments. Automatic redaction can miss secrets. To limit capture, replace <code>--allow-defaults</code> with <code>--path /path/to/session</code>.</p>
        <p>For a trusted remote console, add <code>--server http://HOST:8765</code> and set <code>TRACEHARNESS_LIVE_TOKEN</code> on both machines.</p>
      </details>
    </div>
  )
}

function Onboarding() {
  return (
    <section className="rg-live-welcome" data-el="live-empty">
      <div data-el="live-how">
        <svg aria-hidden="true" viewBox="0 0 240 64" width="240" height="64" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <g stroke="var(--rig-line3)"><rect x="2" y="8" width="60" height="48" rx="8" /><rect x="178" y="8" width="60" height="48" rx="8" />
            <path d="M2 20h60M178 20h60M194 30h30m-30 8h20m-20 8h26" /></g>
          <path stroke="var(--rig-accent)" d="M18 30l7 7-7 7m15 0h12M62 32h30l5-9 9 22 11-40 10 54 11-37 6 10h34" />
        </svg>
        <h2>No live session yet</h2>
        <p className="rg-live-intro">Connect the sentinel to follow an agent’s turns, tools and token usage as it works.</p>
        <h3>Run the sentinel</h3>
        <Setup />
      </div>
    </section>
  )
}

function Session({ initial, listed }) {
  const session = useSession(initial, listed)
  return (
    <section className="rg-live-log" data-el="live-stream" aria-label="Session activity">
      <Header {...session} />
      <Activity data={session.data} />
    </section>
  )
}

export function Live({ args = [] }) {
  const rig = useRig()
  const list = useApi(IS_STATIC ? null : '/live-sessions', { poll: 2000 })
  const sessions = list.data?.sessions || []
  // Keep the first selection steady when a different sentinel moves to the top.
  const [first, setFirst] = useState('')
  if (!first && sessions.length) setFirst(sessions[0].id)
  const id = args[0] || first
  const detail = useApi(!IS_STATIC && id ? '/live-sessions/' + encodeURIComponent(id) : null)
  const [showRail, setShowRail] = useState(false)
  if (IS_STATIC) return <Unavailable capability="data.live_events" what="Live sessions" />
  function open(sid) {
    setShowRail(false)
    rig.openTab(makeSpec('live', sid), { replace: true })
  }
  const empty = !id && list.data && sessions.length === 0
  return (
    <div className="rg-live" data-el="live" data-empty={!!empty} data-browse={showRail}>
      <aside className="rg-live-rail" aria-label="Live sessions">
        <PageHeader el="live-head" badge={false} title={<><Icon name="pulse" size={22} />Live</>}
          subtitle={sessions.length ? sessions.length + (sessions.length === 1 ? ' session' : ' sessions') : 'Coding sessions'}
          actions={id && <button className="rg-btn sm rg-live-browse" type="button" aria-expanded={showRail} onClick={() => setShowRail(!showRail)}>
            <Icon name="list" />{showRail ? 'Close' : 'Sessions'}
          </button>} />
        <SessionRail {...{ sessions, list, id, open }} />
        {!empty && <details className="rg-live-how" data-el="live-how">
          <summary><Icon name="agent" size={16} /> Sentinel setup <Icon name="chev" size={15} /></summary>
          <Setup />
        </details>}
      </aside>
      {empty ? <Onboarding /> : detail.error ? <ErrorState error={detail.error} onRetry={detail.reload} what="This live session" />
        : detail.data ? <Session key={id} initial={detail.data} listed={sessions.find(row => row.id === id)} />
          : id ? <Loading label="Reading the session…" /> : null}
    </div>
  )
}

export const views = {
  live: {
    tag: 'live',
    title: (args = []) => (args[0] ? 'Live session' : 'Live'),
    render: Live,
    crumbs: (args = []) => (args[0] ? [['Live', 'live'], ['Session']] : [['Live']]),
    palette: () => [{ title: 'Live', detail: 'coding sessions as they are written', spec: 'live', keywords: 'live view sentinel watch stream' }],
  },
}
