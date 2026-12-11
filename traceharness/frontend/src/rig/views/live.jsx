/* ====================================================================================
   Rig · views/live.jsx — Live: coding sessions the sentinel is forwarding right now.

   GET /api/live-sessions lists them (polled). GET /api/live-sessions/{id} is one session
   and its events. EventSource on /api/live-sessions/{id}/stream asks for a fresh read
   when a frame arrives. A read-only export has no sentinel, so the page says so with
   data.live_events and asks for nothing.

   The early-warning model is a different page (Harnesses › Sentinel).
   ==================================================================================== */
import { useEffect } from 'react'
import { IS_STATIC } from '../../api'
import { Unavailable } from '../unavailable'
import { useApi } from '../data'
import { useRig } from '../context'
import { makeSpec } from '../route'
import { ErrorState, Empty, Loading, PageHeader, Split, Tag } from '../ui'
import './live.css'

export const WATCH_CMD = 'traceharness livesentinel --watch --allow-defaults --yes'

const STATUS = {
  active: ['Active', 'sky'],
  completed: ['Completed', 'dash'],
  errored: ['Errored', 'red'],
}
const KIND = {
  turn: 'Turn', tool_call: 'Tool', tool_result: 'Result', file_change: 'File',
  shell: 'Shell', usage: 'Tokens', timing: 'Time', status: 'Status', note: 'Note',
}

function statusOf(s) {
  return STATUS[s] || [s || 'Unknown', 'dash']
}

function when(iso) {
  return iso || ''
}

function tokensOf(row) {
  if (row.input_tokens == null && row.output_tokens == null) return 'tokens not recorded'
  const inn = row.input_tokens == null ? '—' : row.input_tokens
  const out = row.output_tokens == null ? '—' : row.output_tokens
  return `${inn} in · ${out} out`
}

/** EventSource is absent in a static export and in some test doubles that throw. */
function useLiveStream(id, onEvent) {
  useEffect(() => {
    if (!id || typeof EventSource !== 'function') return undefined
    let es
    try {
      es = new EventSource(`/api/live-sessions/${encodeURIComponent(id)}/stream`)
    } catch {
      return undefined
    }
    const bump = () => { if (typeof onEvent === 'function') onEvent() }
    es.onmessage = bump
    if (typeof es.addEventListener === 'function') es.addEventListener('end', bump)
    return () => { try { es.close() } catch { /* a stub with no close */ } }
  }, [id, onEvent])
}

function How() {
  return (
    <section className="rg-live-how" data-el="live-how" aria-label="Run the sentinel">
      <h2 className="rg-lbl">Run the sentinel</h2>
      <p className="rg-small">On the machine where you code, the sentinel follows new session lines and forwards them here. It reads only the folders you name, and only after you confirm.</p>
      <pre className="rg-pre rg-live-cmd" data-el="live-cmd">{WATCH_CMD}</pre>
      <p className="rg-small rg-dim">A server on another machine (for example over Tailscale) takes <span className="rg-mono">--server http://HOST:8765</span>. Set <span className="rg-mono">TRACEHARNESS_LIVE_TOKEN</span> on both sides before the server listens beyond this computer. Harnesses › Sentinel is the early-warning model, a different page.</p>
    </section>
  )
}

function SessionButton({ row, on, onOpen }) {
  const [label, tone] = statusOf(row.status)
  return (
    <button type="button" className={`rg-btn rg-live-row${on ? ' pri' : ''}`} aria-pressed={on} data-el="live-session" data-session={row.id} onClick={onOpen}>
      <span className="rg-live-title">{row.title || row.source || row.id}</span>
      <span className="rg-live-meta"><Tag tone={tone} nc>{label}</Tag> {row.source}{row.model ? ` · ${row.model}` : ''} · {tokensOf(row)}</span>
      <span className="rg-live-meta">{when(row.updated) || 'time not recorded'}{row.host ? ` · ${row.host}` : ''}</span>
    </button>
  )
}

function Stream({ detail }) {
  if (detail.loading && !detail.data) return <Loading label="Reading the session…" />
  if (detail.error) return <ErrorState error={detail.error} onRetry={detail.reload} what="This live session" />
  const row = detail.data
  if (!row) return null
  const [label, tone] = statusOf(row.status)
  const events = row.events || []
  return (
    <div className="rg-live-log" data-el="live-stream">
      <p className="rg-live-meta" data-el="live-session-meta">
        <Tag tone={tone} nc>{label}</Tag> {row.source}{row.cwd ? ` · ${row.cwd}` : ''} · {tokensOf(row)}
        {row.tool_calls ? ` · ${row.tool_calls} tool calls` : ''}
        {row.error ? ` · ${row.error}` : ''}
      </p>
      {events.length === 0
        ? <p className="rg-small rg-dim" data-el="live-waiting">No event yet. New turns, tool calls and shell commands show up here while the session is active.</p>
        : events.map((ev) => (
          <article key={ev.seq} className="rg-live-ev" data-el="live-event" data-kind={ev.kind} data-seq={ev.seq}>
            <span className="rg-live-meta"><Tag nc>{KIND[ev.kind] || ev.kind}</Tag> {ev.ts || ev.at || ''}</span>
            <p className="rg-live-sum">{ev.summary}</p>
          </article>
        ))}
    </div>
  )
}

export function Live({ args = [] }) {
  const rig = useRig()
  const id = args[0] || ''
  const list = useApi(IS_STATIC ? null : '/live-sessions', { poll: 2000 })
  const detail = useApi(!IS_STATIC && id ? `/live-sessions/${encodeURIComponent(id)}` : null, { poll: 1000 })
  useLiveStream(IS_STATIC ? '' : id, detail.reload)
  if (IS_STATIC) return <Unavailable capability="data.live_events" what="Live sessions" />
  const sessions = (list.data && list.data.sessions) || []
  const open = (sid) => rig.openTab(makeSpec('live', sid), { replace: true })
  return (
    <div className="rg-dpad rg-live" data-el="live">
      <PageHeader el="live-head" title="Live" subtitle="Coding sessions as they are written"
        lede="Active sessions are still being forwarded. Open one to read its turns, tool calls and shell commands." />
      <Split sideWidth="22rem" sideLabel="Sessions" side={(
        <div className="rg-live-list" data-el="live-sessions">
          {list.loading && !list.data ? <Loading label="Reading live sessions…" />
            : list.error ? <ErrorState error={list.error} onRetry={list.reload} what="Live sessions" />
              : sessions.length === 0
                ? <Empty title="No live session yet." el="live-empty">The sentinel has not forwarded a session to this server.</Empty>
                : sessions.map((row) => (
                  <SessionButton key={row.id} row={row} on={row.id === id} onOpen={() => open(row.id)} />
                ))}
        </div>
      )}>
        {id ? <Stream detail={detail} /> : <p className="rg-small rg-dim" data-el="live-pick">Select a session to read it while it is in progress.</p>}
      </Split>
      <How />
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
