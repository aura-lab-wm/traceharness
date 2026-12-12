/* ====================================================================================
   Rig · views/live.jsx — Live: coding sessions the sentinel is forwarding right now.

   Sessions come from the sentinel following session files. A session reads like a recorded run: its numbers on top,
   then numbered steps. GET /api/live-sessions lists them (polled). GET /api/live-sessions/{id} is one session
   and its events. EventSource on /api/live-sessions/{id}/stream asks for a fresh read
   when a frame arrives. A read-only export has no sentinel, so the page says so with
   data.live_events and asks for nothing.

   The early-warning model is a different page (Harnesses › Sentinel).
   ==================================================================================== */
import { useEffect, useState } from 'react'
import { IS_STATIC } from '../../api'
import { Unavailable } from '../unavailable'
import { useApi, fmt } from '../data'
import { useRig } from '../context'
import { makeSpec } from '../route'
import { ErrorState, Empty, Loading, PageHeader, Split, Tag } from '../ui'
import { liveSteps, sessionFacts, sessionTitle } from './liveSteps'
import './console.css'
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

function tokensOf(row) {
  if (row.input_tokens == null && row.output_tokens == null) return 'tokens not recorded'
  const inn = row.input_tokens == null ? '—' : fmt.int(row.input_tokens)
  const out = row.output_tokens == null ? '—' : fmt.int(row.output_tokens)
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

const secs = (ms) => `${(ms / 1000).toFixed(1)} s`
const clock = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
}

/** Where a session came from, and the name its agent was given when that says more. */
function sourceOf(row) {
  return row.agent && row.agent !== row.source ? `${row.source} · ${row.agent}` : row.source
}

function Start({ onRecord }) {
  return (
    <section className="rg-live-start" data-el="live-start" aria-label="Follow your agents">
      <h2 className="rg-lbl">Follow your agents</h2>
      <p className="rg-small rg-dim" data-el="live-vs-record">Live shows a session while it runs; it is not kept as a dataset. To keep sessions as a dataset you open and analyse, record them. <button type="button" className="rg-tlink" onClick={() => onRecord()}>Record a session</button></p>
      <div className="rg-live-way" data-el="live-how">
        <p className="rg-small">On the machine where you code, the sentinel follows new session lines and forwards them here. It reads only the folders you name, and only after you confirm.</p>
        <pre className="rg-pre rg-live-cmd" data-el="live-cmd">{WATCH_CMD}</pre>
        <p className="rg-small rg-dim">A server on another machine (for example over Tailscale) takes <span className="rg-mono">--server http://HOST:8765</span>. Set <span className="rg-mono">TRACEHARNESS_LIVE_TOKEN</span> on both sides before the server listens beyond this computer. Harnesses › Sentinel is the early-warning model, a different page.</p>
      </div>
    </section>
  )
}

/** What a session is called: the first thing asked, else where it came from. */
const titleOf = (row) => sessionTitle(row.title) || `Session from ${row.agent || row.source || row.id}`

function SessionRow({ row, on, onOpen }) {
  const [label] = statusOf(row.status)
  return (
    <button type="button" className={`rg-live-row${on ? ' on' : ''}`} aria-pressed={on} data-el="live-session" data-session={row.id} onClick={onOpen}>
      <span className="rg-live-title">{titleOf(row)}</span>
      <span className="rg-live-meta"><span className={`rg-live-dot ${row.status || ''}`} aria-hidden="true" />{label}{clock(row.updated) ? ` · ${clock(row.updated)}` : ''}</span>
      <span className="rg-live-meta">{sourceOf(row)}{row.model ? ` · ${row.model}` : ''} · {tokensOf(row)}</span>
    </button>
  )
}

function Fact({ label, children }) {
  return <div className="rg-live-fact"><dt>{label}</dt><dd>{children}</dd></div>
}

/** The letter tile, the name and the argument a step is listed by: its first tool call, else its reply. */
function headline(s) {
  if (s.error) return { letter: '!', cls: 'bad', name: 'Refused', arg: s.error.summary }
  const call = s.calls[0] && s.calls[0].ev
  if (call) {
    const d = call.detail
    const name = d.tool || KIND[call.kind]
    const rest = String(call.summary || '').startsWith(name) ? String(call.summary).slice(name.length).trim() : call.summary
    if (call.kind === 'shell') return { letter: 'S', cls: 'k-t', name, arg: d.command || rest, mono: true }
    if (call.kind === 'file_change') return { letter: 'E', cls: 'k-e', name, arg: d.path || rest, mono: true }
    return { letter: 'T', cls: '', name, arg: d.path || rest, mono: true }
  }
  if (s.says.length) return { letter: 'A', cls: 'k-s', name: 'Reply', arg: s.says[0].summary }
  return { letter: '…', cls: '', name: 'Waiting for the model', arg: '' }
}

function StepDetail({ s, going }) {
  const numbers = [
    s.in != null && `${fmt.int(s.in)} tokens in`, s.out != null && `${fmt.int(s.out)} out`,
    s.cacheRead ? `${fmt.int(s.cacheRead)} read from cache` : null, s.cacheWrite ? `${fmt.int(s.cacheWrite)} written to cache` : null,
    s.ms != null && secs(s.ms), s.firstMs != null && `first byte ${secs(s.firstMs)}`,
  ].filter(Boolean)
  return (
    <div className="rg-live-detail" data-el="live-step-detail">
      {s.asked.length > 0 && (
        <section>
          <h4 className="rg-live-dh">Asked</h4>
          {s.asked.map((e) => (e.kind === 'tool_result'
            ? <pre key={e.seq} className="rg-cx-pre code" tabIndex={0} aria-label="Tool result">{e.summary}</pre>
            : <p key={e.seq} className="rg-live-prose">{e.summary}</p>))}
        </section>
      )}
      {s.says.length > 0 && (
        <section>
          <h4 className="rg-live-dh">Reply</h4>
          {s.says.map((e) => <p key={e.seq} className="rg-live-prose">{e.summary}</p>)}
        </section>
      )}
      {s.calls.map(({ ev, result }) => (
        <section key={ev.seq} data-el="live-call">
          <h4 className="rg-live-dh">Tool call <span className="rg-mono rg-live-dm">{ev.detail.tool || KIND[ev.kind]}</span></h4>
          <pre className="rg-cx-pre code" tabIndex={0} aria-label="Call">{ev.detail.command || ev.detail.path || ev.summary}</pre>
          <h5 className="rg-live-dh2">output{result && result.detail.is_error ? ' (an error)' : ''}</h5>
          {result
            ? <pre className="rg-cx-pre code" tabIndex={0} aria-label="Output">{result.summary}</pre>
            : <p className="rg-small rg-dim">{going ? 'Waiting for the result…' : 'No result was recorded.'}</p>}
        </section>
      ))}
      {s.error && <p className="rg-new-warn" role="alert">{s.error.summary}</p>}
      {s.notes.map((e) => <p key={e.seq} className="rg-small rg-dim">{e.summary}</p>)}
      {numbers.length > 0 && <p className="rg-live-nums" data-el="live-step-numbers">{numbers.join(' · ')}</p>}
    </div>
  )
}

function Steps({ steps, going }) {
  // undefined: follow (the newest step while the session is written, else the first); 0: all folded
  const [picked, setPicked] = useState(undefined)
  const last = steps.length ? steps[steps.length - 1].n : 0
  const open = picked === undefined ? (going ? last : Math.min(1, last)) : picked
  return (
    <ol className="rg-live-steps" data-el="live-steps" aria-label="Steps">
      {steps.map((s) => {
        const h = headline(s)
        const on = s.n === open
        const meta = [s.out != null && `${fmt.int(s.out)} tok out`, s.ms != null && secs(s.ms), !s.done && going && 'being written'].filter(Boolean).join(' · ')
        return (
          <li key={s.n} className={`rg-live-st${on ? ' on' : ''}`} data-el="live-step" data-step={s.n}>
            <button type="button" className="rg-live-strow" aria-expanded={on} onClick={() => setPicked(on ? 0 : s.n)}>
              <span className={`rg-cx-kc ${h.cls}`} aria-hidden="true">{h.letter}</span>
              <span className="rg-live-stn">{s.n}</span>
              <span className="rg-live-stwhat"><b className={h.mono ? 'rg-mono' : undefined}>{h.name}</b> <span className={h.mono ? 'rg-mono' : undefined}>{h.arg}</span>
                {s.calls.length > 1 && <span className="rg-cx-chip">+{s.calls.length - 1} more</span>}</span>
              <span className="rg-live-stm">{meta}</span>
            </button>
            {on && <StepDetail s={s} going={going} />}
          </li>
        )
      })}
      {going && picked !== undefined && picked !== last && (
        <li className="rg-live-follow"><button type="button" className="rg-btn" onClick={() => setPicked(undefined)}>Follow the newest step</button></li>
      )}
    </ol>
  )
}

function Session({ detail }) {
  if (detail.loading && !detail.data) return <Loading label="Reading the session…" />
  if (detail.error) return <ErrorState error={detail.error} onRetry={detail.reload} what="This live session" />
  const row = detail.data
  if (!row) return null
  const [label, tone] = statusOf(row.status)
  const going = row.status === 'active'
  const { system, steps } = liveSteps(row.events)
  const facts = sessionFacts(steps)
  return (
    <div className="rg-live-session" data-el="live-stream">
      <header className="rg-live-head">
        <h2 className="rg-live-h">{titleOf(row)}</h2>
        <Tag tone={tone} nc>{label}</Tag>
      </header>
      <dl className="rg-live-facts" data-el="live-session-meta">
        <Fact label="Agent">{sourceOf(row)}</Fact>
        {row.model && <Fact label="Model">{row.model}</Fact>}
        <Fact label="Steps">{fmt.int(facts.steps)}</Fact>
        <Fact label="Tokens">{tokensOf(row)}</Fact>
        {facts.cacheRead ? <Fact label="Read from cache">{fmt.int(facts.cacheRead)}</Fact> : null}
        {facts.ms != null && <Fact label="Model time">{secs(facts.ms)}</Fact>}
        <Fact label="Tool calls">{fmt.int(row.tool_calls || 0)}</Fact>
        {row.cwd && <Fact label="Folder"><span className="rg-mono">{row.cwd}</span></Fact>}
        {row.host && <Fact label="Machine">{row.host}</Fact>}
      </dl>
      {row.error && <p className="rg-new-warn" role="alert">{row.error}</p>}
      {system.map((e) => (
        <details key={e.seq} className="rg-live-sys" data-el="live-system">
          <summary>System prompt{e.detail.chars != null ? ` · ${fmt.int(e.detail.chars)} characters` : ''}{e.detail.tools != null ? ` · ${fmt.plural(e.detail.tools, 'tool')}` : ''}</summary>
          <p className="rg-live-prose">{String(e.summary).replace(/^System prompt \([^)]*\):\s*/, '')}</p>
        </details>
      ))}
      <h3 className="rg-live-sh">Steps <span className="rg-live-dm">{fmt.int(steps.length)}</span></h3>
      {steps.length === 0
        ? <p className="rg-small rg-dim" data-el="live-waiting">No step yet. Each model call shows up here as a step while the session is active.</p>
        : <Steps steps={steps} going={going} />}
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
  const active = sessions.filter((s) => s.status === 'active').length
  const open = (sid) => rig.openTab(makeSpec('live', sid), { replace: true })
  return (
    <div className="rg-dpad rg-live" data-el="live">
      <PageHeader el="live-head" title="Live" subtitle="Coding sessions as they are written"
        lede="Each session is an agent at work. Open one to read it step by step: what it was asked, what the model said, the commands it ran and what they returned." />
      <Split sideWidth="21rem" sideLabel="Sessions" side={(
        <div className="rg-live-list" data-el="live-sessions">
          {sessions.length > 0 && <h2 className="rg-live-sh rg-live-lh" data-el="live-count">Sessions <span className="rg-live-dm">{fmt.int(sessions.length)}{active ? ` · ${fmt.int(active)} active` : ''}</span></h2>}
          {list.loading && !list.data ? <Loading label="Reading live sessions…" />
            : list.error ? <ErrorState error={list.error} onRetry={list.reload} what="Live sessions" />
              : sessions.length === 0
                ? <Empty title="No live session yet." el="live-empty">Nothing has been forwarded to this server. Start the sentinel below.</Empty>
                : sessions.map((row) => (
                  <SessionRow key={row.id} row={row} on={row.id === id} onOpen={() => open(row.id)} />
                ))}
        </div>
      )}>
        {id ? <Session key={id} detail={detail} /> : <p className="rg-small rg-dim" data-el="live-pick">Select a session to read it while it is in progress.</p>}
      </Split>
      <Start onRecord={() => rig.openTab(makeSpec('new', 'record'))} />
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
