/* Rig · machine/BrowserRun.jsx — Start for browser use on a machine's page (docs/BROWSER.md): AgentLab's GenericAgent
   works a BrowserGym benchmark's tasks in a headless browser on this computer, asking the model this machine serves.
   Each task runs several times from the same start; every finished episode, screenshots and all, lands in the
   dataset named here while the run goes on. */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { useRig } from '../context'
import { useApi, invalidate, datasetChanged, fmt } from '../data'
import { makeSpec } from '../route'
import { NumberField } from '../NumberField'
import { cleanOut } from '../views/new/flow'
import { BrowserEpisodes } from './BrowserEpisode'
import { knownMachines, rememberMachine } from '../remote/remoteApi'

const FIRST = 12
const TEMPS = [[1, '1.0, the model\'s own'], [0.1, '0.1, near-repeatable']]
const POLL_MS = 2000
const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')
const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])
const short = (task) => task.slice(task.indexOf('.') + 1)

function today() {
  const d = new Date()
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}
export const browserOut = (benchmark, model) =>
  `${cleanOut(String(benchmark).split('_')[0])}-${cleanOut(String(model).split('/').pop().replace(/[.:]/g, '-'))}-${today()}`

/** The newest browser-use run on this machine's model, read again every two seconds (so it is still here after a
 *  reload), or null. */
export function useBrowserRun(host) {
  // asked again every two seconds only while a run is going or being saved; Start asks at once
  const [live, setLive] = useState(false)
  const got = useApi('/browser/runs', { poll: live ? POLL_MS : 0 })
  const runs = (got.data && got.data.runs) || []
  const run = runs.find((r) => String(r.model || '').startsWith(`${host}/`)) || null
  const going = !!run && GOING.includes(run.state)
  useEffect(() => { setLive(going) }, [going])
  return run
}

const GOING = ['running', 'saving']
const STATE = { running: 'Running', saving: 'Saving the last episodes', done: 'Finished', stopped: 'Stopped', failed: 'Stopped on an error' }

/** The run on this machine as it goes: how far it is, where it is saved, and a row per episode to open. */
export function BrowserLive({ host }) {
  const { openTab } = useRig()
  const run = useBrowserRun(host)
  const [err, setErr] = useState('')
  useEffect(() => { if (run && run.done) datasetChanged(run.out) }, [run && run.done])   // eslint-disable-line react-hooks/exhaustive-deps
  if (!run) return <p className="rg-small rg-dim" data-el="mh-browser-live">No run yet. Pick the tasks on the right and press Start: each episode shows here as it runs, and you can open one to watch it.</p>
  const going = run.state === 'running'
  const kept = run.kept
  return (
    <div className="rg-mh-sec" data-el="mh-browser-live">
      <div data-el="mh-browser-progress" role="status">
        <p><b>{STATE[run.state] || run.state}</b>: {fmt.int(run.done)} of {fmt.plural(run.total, 'episode')}, {fmt.int(run.passed)} passed{run.errors ? `, ${fmt.plural(run.errors, 'error')}` : ''}.</p>
        <p className="rg-small rg-dim">Saved on this computer as the dataset <span className="rg-mono">{run.out}</span>.
          {kept && !kept.error && <> A copy is on {kept.host}: <span className="rg-mono">{kept.path}</span>{kept.imported ? ', and it is a dataset there too.' : '.'}</>}
          {!kept && run.keep_on && <> A copy goes to {run.keep_on.host} every two minutes and when the run ends.</>}</p>
        {kept && kept.error && <p className="rg-new-warn" role="alert">{kept.error}</p>}
        {run.error && <p className="rg-new-warn" role="alert">{run.error}</p>}
      </div>
      <div className="rg-row rg-wrap">
        <button type="button" className="rg-btn" disabled={!run.done} onClick={() => openTab(makeSpec('ds', run.out))}>Open the dataset</button>
        {going && <button type="button" className="rg-btn" onClick={() => api('/browser/runs/stop', { method: 'POST', body: { id: run.id } }).catch((e) => setErr(errText(e)))}>Stop the run</button>}
      </div>
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      <BrowserEpisodes key={run.id} id={run.id} episodes={run.episodes} />
    </div>
  )
}

export function BrowserRun({ model, host }) {
  const setup = useApi('/browser/setup')
  const s = setup.data
  const [benchId, setBenchId] = useState(null)
  const [tasks, setTasks] = useState(null)
  const [runs, setRuns] = useState(3)
  const [temp, setTemp] = useState(1)
  const [atOnce, setAtOnce] = useState(4)
  const [out, setOut] = useState('')
  const [edited, setEdited] = useState(false)
  const [err, setErr] = useState('')
  const [typed, setTyped] = useState(null)
  const [starting, setStarting] = useState(false)
  const posting = useRef(false)
  const now = useBrowserRun(host)
  const busy = starting || (!!now && GOING.includes(now.state))
  const conns = useApi(host && host !== 'here' ? '/remote/status' : null)
  const benches = (s && s.benchmarks) || []
  const bench = benches.find((b) => b.id === benchId) || benches[0] || null
  const picked = tasks || (bench ? bench.tasks.slice(0, FIRST) : [])
  useEffect(() => { if (!edited) setOut(bench && model ? browserOut(bench.id, model) : '') }, [bench && bench.id, model, edited])   // eslint-disable-line react-hooks/exhaustive-deps

  if (setup.error) return <p className="rg-new-warn" role="alert">{errText(setup.error)}</p>
  if (!s) return <p className="rg-small rg-dim" role="status">Asking the browser agent what it can run…</p>
  if (!s.ready) return <p className="rg-small" data-el="mh-browser-setup">{s.why}</p>
  if (!bench) return <p className="rg-small" data-el="mh-browser-setup">The browser agent lists no benchmark it can run here (docs/BROWSER.md).</p>
  const why = !model ? 'Serve a model above, or Use one a job of yours serves: it must read pictures.'
    : busy ? 'A run is going on this machine: stop it, or wait for it to end.'
    : !picked.length ? 'Pick at least one task.' : !out ? 'Name where the runs go.' : ''
  const pick = (b) => { setBenchId(b.id); setTasks(null) }
  // a copy of the run is kept in the machine's lab folder: the one this console connects to there, unless typed
  const away = !!host && host !== 'here'
  const lab = [...knownMachines(), ...((conns.data && conns.data.connections) || [])].find((k) => k.host === host)
  const folder = (typed ?? (lab ? lab.folder : '')).trim()
  const keepOn = away && folder ? { host, folder } : null
  async function start() {
    if (posting.current) return        // two clicks in one tick: the state has not caught up yet
    posting.current = true
    setErr(''); setStarting(true)
    try {
      await api('/browser/runs', { method: 'POST', body: { model, benchmark: bench.id, tasks: picked, runs, temperature: temp, out, at_once: atOnce, ...(keepOn ? { keep_on: keepOn } : {}) } })
      if (keepOn) rememberMachine(host, keepOn.folder)
      invalidate('/browser/runs')
    } catch (e) { setErr(errText(e)) } finally { posting.current = false; setStarting(false) }
  }
  return (
    <>
      <p className="rg-small rg-dim">AgentLab&apos;s GenericAgent, the agent behind AgentRewardBench, in a browser on this computer. Each step it reads the page and a screenshot; every step is kept with its screenshot and tokens.</p>
      <h4 className="rg-mh-sub">Benchmark</h4>
      <div className="rg-row rg-wrap" role="group" aria-label="Benchmark">{benches.map((b) => (
        <button key={b.id} type="button" className="rg-btn" aria-pressed={b.id === bench.id} onClick={() => pick(b)}>{b.label} · {fmt.int(b.tasks.length)}</button>))}</div>
      <h4 className="rg-mh-sub">Tasks <span className="rg-small rg-dim">{fmt.int(picked.length)} of {fmt.int(bench.tasks.length)}</span></h4>
      <div className="rg-row rg-wrap" role="group" aria-label="Select tasks">
        <button type="button" className="rg-btn" onClick={() => setTasks(bench.tasks.slice(0, FIRST))}>First {Math.min(FIRST, bench.tasks.length)}</button>
        <button type="button" className="rg-btn" onClick={() => setTasks(bench.tasks)}>All {fmt.int(bench.tasks.length)}</button>
      </div>
      <details className="rg-mh-others"><summary>Pick tasks one by one</summary>
        <div className="rg-row rg-wrap rg-an-tchips">{bench.tasks.map((t) => (
          <label key={t} className={picked.includes(t) ? 'rg-tag rg-an-tchip on' : 'rg-tag rg-an-tchip dash'} data-hint={t}>
            <input type="checkbox" className="sr-only" checked={picked.includes(t)} onChange={() => setTasks(toggle(picked, t))} />
            <span className="rg-mono">{short(t)}</span>
          </label>))}</div>
      </details>
      <div className="rg-row rg-wrap rg-mh-acts">
        <NumberField label="Runs per task" value={runs} min={1} max={10} onChange={setRuns} />
        <NumberField label="At once" value={atOnce} min={1} max={8} onChange={setAtOnce} hint="Episodes in parallel: match the server's slots (a model served from this page takes one at a time)" />
      </div>
      <div className="rg-row rg-wrap" role="radiogroup" aria-label="Temperature">{TEMPS.map(([v, label]) => (
        <label key={v} className="rg-mh-opt"><input type="radio" name="mh-temp" checked={temp === v} onChange={() => setTemp(v)} />Temperature {label}</label>))}</div>
      <label className="rg-fld">Output name
        <input className="rg-inp rg-mono rg-mh-out" aria-label="Output name" value={out}
          onChange={(e) => { setEdited(true); setOut(cleanOut(e.target.value)) }} /></label>
      {away && <div data-el="mh-browser-keep">
        <label className="rg-fld">Folder on {host} for a copy
          <input className="rg-inp rg-mono rg-mh-out" aria-label={`Folder on ${host} for a copy`} value={typed ?? (lab ? lab.folder : '')}
            placeholder="its TraceHarness lab folder" onChange={(e) => setTyped(e.target.value)} /></label>
        <p className="rg-small rg-dim">{keepOn ? `Saved on this computer, with a copy in that folder on ${host} (under incoming/browser), kept up to date while it runs.`
          : `Empty: saved on this computer only.`}</p>
      </div>}
      <p className="rg-small rg-dim">{fmt.plural(picked.length * runs, 'episode')}, up to {fmt.int(bench.max_steps)} steps each.</p>
      <button type="button" className="rg-btn pri rg-mh-start" disabled={!!why} onClick={start}>Start</button>
      {why && <p className="rg-small rg-dim" data-el="mh-run-why">{why}</p>}
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
    </>
  )
}
