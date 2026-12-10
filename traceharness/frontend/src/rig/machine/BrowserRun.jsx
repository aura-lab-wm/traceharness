/* Rig · machine/BrowserRun.jsx — Start for browser use on a machine's page (docs/BROWSER.md): AgentLab's GenericAgent
   works a BrowserGym benchmark's tasks in a headless browser on this computer, asking the model this machine serves.
   Each task runs several times from the same start; every finished episode, screenshots and all, lands in the
   dataset named here while the run goes on. */
import { useEffect, useState } from 'react'
import { api } from '../../api'
import { useRig } from '../context'
import { useApi, datasetChanged, fmt } from '../data'
import { makeSpec } from '../route'
import { NumberField } from '../NumberField'
import { cleanOut } from '../views/new/flow'
import { BrowserEpisodes } from './BrowserEpisode'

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

function Progress({ id }) {
  const { openTab } = useRig()
  const got = useApi(`/browser/runs?id=${encodeURIComponent(id)}`, { poll: POLL_MS })
  const run = got.data
  const [err, setErr] = useState('')
  useEffect(() => { if (run && run.done) datasetChanged(run.out) }, [run && run.done])   // eslint-disable-line react-hooks/exhaustive-deps
  if (!run) return null
  const going = run.state === 'running'
  return (
    <div className="rg-mh-sec" data-el="mh-browser-progress" role="status">
      <p className="rg-small"><b>{going ? 'Running' : run.state === 'done' ? 'Finished' : run.state === 'stopped' ? 'Stopped' : 'Stopped on an error'}</b>:
        {' '}{fmt.int(run.done)} of {fmt.plural(run.total, 'episode')}, {fmt.int(run.passed)} passed{run.errors ? `, ${fmt.plural(run.errors, 'error')}` : ''}.
        {' '}Each finished one is in <span className="rg-mono">data/runs/{run.out}</span>.</p>
      {run.error && <p className="rg-new-warn" role="alert">{run.error}</p>}
      <div className="rg-row rg-wrap">
        <button type="button" className="rg-btn" disabled={!run.done} onClick={() => openTab(makeSpec('ds', run.out))}>Open the dataset</button>
        {going && <button type="button" className="rg-btn" onClick={() => api('/browser/runs/stop', { method: 'POST', body: { id } }).catch((e) => setErr(errText(e)))}>Stop the run</button>}
      </div>
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      <BrowserEpisodes id={id} episodes={run.episodes} />
    </div>
  )
}

export function BrowserRun({ model }) {
  const setup = useApi('/browser/setup')
  const s = setup.data
  const [benchId, setBenchId] = useState(null)
  const [tasks, setTasks] = useState(null)
  const [runs, setRuns] = useState(3)
  const [temp, setTemp] = useState(1)
  const [atOnce, setAtOnce] = useState(4)
  const [out, setOut] = useState('')
  const [edited, setEdited] = useState(false)
  const [runId, setRunId] = useState(null)
  const [err, setErr] = useState('')
  const benches = (s && s.benchmarks) || []
  const bench = benches.find((b) => b.id === benchId) || benches[0] || null
  const picked = tasks || (bench ? bench.tasks.slice(0, FIRST) : [])
  useEffect(() => { if (!edited) setOut(bench && model ? browserOut(bench.id, model) : '') }, [bench && bench.id, model, edited])   // eslint-disable-line react-hooks/exhaustive-deps

  if (setup.error) return <p className="rg-new-warn" role="alert">{errText(setup.error)}</p>
  if (!s) return <p className="rg-small rg-dim" role="status">Asking the browser agent what it can run…</p>
  if (!s.ready) return <p className="rg-small" data-el="mh-browser-setup">{s.why}</p>
  const why = !model ? 'Serve a model above, or Use one a job of yours serves: it must read pictures.'
    : !picked.length ? 'Pick at least one task.' : !out ? 'Name where the runs go.' : ''
  const pick = (b) => { setBenchId(b.id); setTasks(null) }
  async function start() {
    setErr('')
    try {
      const r = await api('/browser/runs', { method: 'POST', body: { model, benchmark: bench.id, tasks: picked, runs, temperature: temp, out, at_once: atOnce } })
      setRunId(r.id)
    } catch (e) { setErr(errText(e)) }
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
      <p className="rg-small rg-dim">{fmt.plural(picked.length * runs, 'episode')}, up to {fmt.int(bench.max_steps)} steps each.</p>
      <button type="button" className="rg-btn pri rg-mh-start" disabled={!!why} onClick={start}>Start</button>
      {why && <p className="rg-small rg-dim" data-el="mh-run-why">{why}</p>}
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      {runId && <Progress id={runId} />}
    </>
  )
}
