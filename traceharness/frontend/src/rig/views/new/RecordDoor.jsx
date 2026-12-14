/* Rig · views/new/RecordDoor.jsx — "Record a new session", three views:
     Record now      which agents' folders capture may read (GET/POST /api/capture/allowlist), how consent works,
                     the command to run with Copy, the watcher's live state (GET /api/capture/status) and the runs
                     as they are written (GET /api/capture/runs; open ones marked live), then "Use these sessions"
     Run a model     a model, harnesses and the lab's tasks run by the console (RunModel.jsx), then the name step
     Manage capture  the whole Session capture page (status, runs, pause / resume / capture now, housekeeping)
                     and the export and import commands
   Every capture request carries the private opt-in (api.optsIn): captured runs are private to this computer. On a
   server reachable beyond loopback a change to the list also needs the pause token, asked for here as the pause
   panel asks for it. */
import { useId, useState } from 'react'
import { api, readPauseToken, savePauseToken, tokenHeaders } from '../../../api'
import { can } from '../../../environment'
import { useApi, fmt } from '../../data'
import { useRig } from '../../context'
import { Tabs, Loading, ErrorState, CopyCmd, About, Icon, Note } from '../../ui'
import { Unavailable } from '../../unavailable'
import { BrandMark } from '../../brand/BrandMark'
import { CaptureBody } from '../workspace'
import { TokenForm } from '../../PausePanel'
import { captureCommand, consoleCommand, agentWords, capturedCount, WATCH_EVERY_S, localStamp } from './flow'
import { RunModel } from './RunModel'

const TABS = [['now', 'Record now'], ['run', 'Run a model'], ['manage', 'Manage capture']]
const POLL_MS = 2000
const errText = (e) => String((e && e.message) || e || 'unknown error')
const LIVE = ['idle', 'scanning', 'capturing', 'paused', 'locked']
const STATE = { never_started: 'Not running', idle: 'Watching', scanning: 'Capturing', capturing: 'Capturing', paused: 'Paused', locked: 'Waiting for the lock', error: 'Stopped on an error', stopped: 'Stopped' }

function Agents({ al, onChanged }) {
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')
  const cfg = useApi('/pause/config')
  const [token, setToken] = useState(readPauseToken)
  const [draft, setDraft] = useState('')
  const needToken = !!(cfg.data && cfg.data.token_required) && !token
  const takeToken = (t) => { savePauseToken(t); setToken(t); setErr('') }
  const change = async (body, key) => {
    setErr(''); setBusy(key)
    try { onChanged(await api('/capture/allowlist', { method: 'POST', headers: tokenHeaders(), body })) } catch (e) { setErr(errText(e)) } finally { setBusy('') }
  }
  const off = !!busy || needToken
  const defaults = al.defaults || []
  const extra = (al.paths || []).filter((p) => !p.default)
  // an agent that is not installed here has nothing to tick: those are named in one line under the list
  const here = defaults.filter((d) => d.exists || d.listed)
  const absent = defaults.filter((d) => !d.exists && !d.listed)
  const none = !(al.paths || []).length
  return (
    <section className="rg-new-rsec" aria-labelledby="rg-new-agents-h" data-el="record-agents">
      <h4 id="rg-new-agents-h">Which agents to record</h4>
      <p className="rg-small rg-dim">Capture reads only the folders ticked here: each agent's usual session folder. {none ? 'Nothing is ticked yet, so the command below ticks every one that exists (--allow-defaults).' : 'The command below follows this list.'}</p>
      <ul className="rg-new-agents">{here.map((d) => {
        const label = agentWords([d.source])[0]
        return (
          <li key={d.path} data-el="record-agent" data-source={d.source} data-exists={d.exists ? '1' : '0'}>
            <label className={d.exists || d.listed ? undefined : 'off'}>
              <input type="checkbox" checked={!!d.listed} disabled={off || (!d.exists && !d.listed)}
                onChange={() => change(d.listed ? { remove: [d.path] } : { add: [d.path] }, d.path)} />
              <span className="rg-new-agent"><BrandMark kind="agent" name={d.source} />{label}</span>
              <span className="rg-mono rg-small rg-dim">{d.path}</span>
              {!d.exists && <span className="rg-small rg-new-warnt">not on this computer any more</span>}
            </label>
          </li>)
      })}</ul>
      {absent.length > 0 && <p className="rg-small rg-mute" data-el="record-absent">Not on this computer: {agentWords(absent.map((d) => d.source)).join(', ')}</p>}
      {extra.length > 0 && <p className="rg-small rg-dim rg-new-extrah">Other folders you added</p>}
      {extra.length > 0 && <ul className="rg-new-agents" data-el="record-extra">{extra.map((p) => (
        <li key={p.path}><span className="rg-mono rg-small">{p.path}</span>{!p.exists && <span className="rg-small rg-new-warnt"> missing</span>}
          <button type="button" className="rg-btn ghost" disabled={off} onClick={() => change({ remove: [p.path] }, p.path)}>Remove</button></li>))}</ul>}
      <div className="rg-new-acts">
        <button type="button" className="rg-btn" data-el="record-all" disabled={off || !defaults.some((d) => d.exists && !d.listed)} onClick={() => change({ defaults: true }, 'all')}>Tick every folder on this computer</button>
      </div>
      {needToken && <div className="rg-small" data-el="record-token"><p>This server answers on a non-loopback host, so changing this list needs its pause token. Use the server’s TRACEHARNESS_PAUSE_TOKEN.</p>
        <TokenForm draft={draft} setDraft={setDraft} onToken={takeToken} /></div>}
      {err && <p className="rg-new-warn" role="alert" data-el="record-agents-error">The list was not changed: {err}
        {token && /token/i.test(err) && <> <button type="button" className="rg-tlink" onClick={() => { setDraft(''); takeToken('') }}>Change token</button></>}</p>}
      <p className="rg-small rg-mute">Kept in <span className="rg-mono">{al.file}</span>. A broader folder is added at a terminal: <span className="rg-mono">python -m traceharness.capture --allow DIR</span>.</p>
    </section>
  )
}

function Command({ al }) {
  const exact = al.terminal || null
  return (
    <section className="rg-new-rsec" aria-labelledby="rg-new-cmd-h" data-el="record-command">
      <h4 id="rg-new-cmd-h">Agree, then start recording</h4>
      <p className="rg-small">Run this in any terminal on this computer. The first time, it lists the folders it will read and asks first: <b>type yes</b>, or it reads nothing. It keeps running and looks for new and growing sessions every {WATCH_EVERY_S} s.</p>
      <CopyCmd cmd={captureCommand('watch', al, exact)} label="Start recording" />
      <About summary="Other ways to start" el="record-exact">
        <CopyCmd cmd={captureCommand('backfill', al, exact)} label="Record what is already here, once" />
        <div data-el="record-short">
          <p className="rg-small">The command above names this console's Python and its lab, <span className="rg-mono">{exact ? exact.lab : '…'}</span>, so the runs land here whatever the terminal has active. If the terminal already uses this console's Python and lab, the short form does the same:</p>
          <CopyCmd cmd={captureCommand('watch', al)} label="Short form" />
        </div>
        <p className="rg-small">Not at a terminal (a script, a LaunchAgent)? Add <span className="rg-mono">--yes</span>: it agrees for that start only. A yes typed at a terminal is remembered, so later starts need neither. Without either it stops and says so.</p>
      </About>
    </section>
  )
}

function Live({ st, al }) {
  const s = st.data || {}
  const sn = s.sniffer || {}
  const up = LIVE.includes(sn.state)
  const missing = (al.paths || []).filter((p) => !p.exists)
  return (
    <section className="rg-new-rsec" aria-labelledby="rg-new-live-h" data-el="record-live">
      <h4 id="rg-new-live-h">Live status</h4>
      <p className="rg-new-state" data-el="record-watcher" data-state={sn.state || 'never_started'}><span className={up ? 'rg-new-dot on' : 'rg-new-dot'} aria-hidden="true" />
        <b>{STATE[sn.state] || 'Not running'}</b>
        <span className="rg-small rg-dim">{up ? `${fmt.plural(sn.roots || 0, 'folder')} · every ${Math.round(sn.interval_s || 0)} s · last pass ${localStamp(sn.last_tick_at)} · ${fmt.plural(sn.errors || 0, 'error')}`
          : 'Waiting for the command above. This line changes as soon as the watcher starts.'}</span></p>
      {sn.error && <p className="rg-new-warn" data-el="record-error">{sn.error}</p>}
      {missing.length > 0 && <p className="rg-new-warn" data-el="record-missing">{missing.length === 1 ? 'A listed folder is missing' : `${missing.length} listed folders are missing`}: <span className="rg-mono">{missing.map((p) => p.path).join(', ')}</span>. The watcher reads nothing there.</p>}
      {s.control && s.control.paused && <p className="rg-small rg-dim">Paused: resume it under Manage capture.</p>}
    </section>
  )
}

function Runs({ st, runs }) {
  const s = st.data || {}
  const open = s.open || []
  const openIds = new Set(open.map((r) => r.run_id))
  const rows = (runs.data && runs.data.rows) || []
  const byId = Object.fromEntries(rows.map((r) => [r.run_id, r]))
  const done = rows.filter((r) => !openIds.has(r.run_id) && !r.open)
  const shown = [...open.map((r) => ({ ...byId[r.run_id], ...r, live: true })), ...rows.filter((r) => r.open && !openIds.has(r.run_id)).map((r) => ({ ...r, live: true })), ...done]
  return (
    <section className="rg-new-rsec" aria-labelledby="rg-new-runs-h" data-el="record-runs">
      <h4 id="rg-new-runs-h">Runs as they are written</h4>
      <p className="rg-small rg-dim" data-el="record-counts">{fmt.plural(capturedCount(s, rows), 'run')} captured, {fmt.int(s.open_runs || 0)} of them still being written</p>
      {runs.error ? <p className="rg-new-warn">{errText(runs.error)}</p> : !shown.length
        ? <p className="rg-small rg-mute" data-el="record-none">None yet. Work in an agent you ticked: the command above looks every {WATCH_EVERY_S} s, so a session shows here within about 10 s of being written.</p>
        : <ul className="rg-new-runs">{shown.slice(0, 25).map((r) => (
          <li key={r.run_id} data-el="record-run" data-live={r.live ? '1' : '0'}>
            {r.live ? <span className="rg-new-live">live</span> : <span className="rg-new-fin">finished</span>}
            <span className="rg-mono rg-small rg-new-ell">{r.task_id || r.run_id}</span>
            <span className="rg-small rg-dim">{agentWords([String(r.provider || '').replace(/^capture:/, '')])[0] || ''}{r.model ? ` · ${String(r.model).split('/').pop()}` : ''}</span>
            <span className="rg-small rg-dim rg-num">{fmt.plural(r.steps || 0, 'step')}</span>
          </li>))}</ul>}
    </section>
  )
}

function RecordNow({ onUse }) {
  const { openTab } = useRig()
  const st = useApi('/capture/status', { poll: POLL_MS })
  const runs = useApi('/capture/runs?limit=25', { poll: POLL_MS })
  const got = useApi('/capture/allowlist')
  // the answer to a change is the list as it now stands: shown at once, without reading it again
  const [changed, setChanged] = useState(null)
  const al = { ...got, data: changed || got.data }
  if (st.error && !st.data) return <ErrorState error={st.error} onRetry={st.reload} what="Session capture" />
  if (got.error && !al.data) return <ErrorState error={got.error} onRetry={got.reload} what="The capture allow-list" />
  if (!st.data || !al.data) return <Loading label="Reading session capture (private)…" />
  const s = st.data
  const n = capturedCount(s, (runs.data && runs.data.rows) || [])
  return (
    <div className="rg-new-record" data-el="record-now">
      <Note el="record-private"><div><b>The recording stays on this computer.</b> Captured runs are private: hidden from every list and export, and nothing is uploaded.</div></Note>
      <p className="rg-small rg-dim rg-new-vs" data-el="record-vs-live">Recording keeps each session as a private dataset you open and analyse like any other.
        To read a session step by step while it is still running, use My sessions. <button type="button" className="rg-tlink" onClick={() => openTab('live')}>Open My sessions</button></p>
      <div className="rg-new-rgrid">
        <Agents al={al.data} onChanged={setChanged} />
        <Command al={al.data} />
        <Live st={st} al={al.data} />
        <Runs st={st} runs={runs} />
      </div>
      <div className="rg-new-acts rg-new-use">
        <button type="button" className="rg-btn pri" data-el="record-use" disabled={!n} data-hint={n ? undefined : 'Nothing is captured yet: start recording first'} onClick={() => onUse('captured')}>Use these sessions<Icon name="right" size={14} /></button>
        <span className="rg-small rg-dim">{n ? `${fmt.plural(n, 'run')} so far; the workspace keeps up as more are written.` : 'Enabled once a run is captured.'}</span>
      </div>
    </div>
  )
}

function Manage() {
  const st = useApi('/capture/status')
  const exact = (st.data && st.data.allowlist && st.data.allowlist.terminal) || null
  return (
    <div className="rg-new-manage" data-el="record-manage">
      <CaptureBody />
      <section className="rg-new-rsec" data-el="capture-exchange">
        <h4>Move sessions to another computer</h4>
        <p className="rg-small rg-dim">An export is a zip of your captured runs; importing it on another computer adds them to its captured store. Open runs travel as open.</p>
        <CopyCmd cmd={consoleCommand('capture export --out sessions.zip', exact)} label="Export" />
        <CopyCmd cmd="traceharness capture import sessions.zip" label="Import on the other computer" />
      </section>
    </div>
  )
}

export function RecordDoor({ tab, onTab, onUse }) {
  const idBase = useId()
  return (
    <section className="rg-new-recordd" aria-labelledby="rg-new-record-h">
      <div className="rg-new-head"><h3 className="sr-only" id="rg-new-record-h">Record a new session</h3>
        <p className="rg-small rg-dim">{tab === 'run'
          ? 'A model run here on the lab\'s coding tasks, each run saved as it finishes.'
          : 'Your own coding-agent sessions on this computer, read back as runs.'}</p></div>
      <Tabs tabs={TABS} value={tab} onChange={onTab} label="Record new runs" idBase={idBase} el="new-record-tabs" />
      <div role="tabpanel" aria-labelledby={`${idBase}-${tab}`} className="rg-new-tabp" data-el={`new-record-${tab}`}>
        {tab === 'run' ? (can('run.local') ? <RunModel onUse={onUse} /> : <Unavailable capability="run.local" what="Running a model" />)
          : !can('capture.local') ? <Unavailable capability="capture.local" what="Session capture" />
            : tab === 'manage' ? <Manage /> : <RecordNow onUse={onUse} />}
      </div>
    </section>
  )
}
