/* Rig · machine/MachinePage.jsx — one machine's page (docs/REMOTE.md): this computer, or a machine of your SSH config.
   What it has now (GPUs and the jobs on them), the models that fit per field, the harness, then runs that use its GPU:
   the model is served there, the agent and the recordings stay on this computer. */
import { useEffect, useState } from 'react'
import { useRig } from '../context'
import { refresh, useApi } from '../data'
import { BrandMark } from '../brand/BrandMark'
import { makeSpec } from '../route'
import { ErrorState, Go, Icon, Loading, PageHeader, Tabs } from '../ui'
import { TASK_TYPES } from '../datasetInfo'
import { MachineFields, useMachine } from '../remote/Machine'
import * as R from '../remote/remoteApi'
import { Gpus } from './Gpus'
import { Picks } from './Picks'
import { HarnessPick } from './HarnessPick'
import { RunPanel } from './RunPanel'
import { BrowserLive } from './BrowserRun'
import { HERE, bestGpu, forgetPaused, gpuArg, gpuWords, keepModel, machineStatus, pagesOpened, pausedJobs, pullName, rememberPage, resumePaused, serveHere, startUsing, stopJob, stopUsing } from './machineApi'
import { PausedList } from './Paused'
import './machine.css'
import { ServerLoad } from './ServerLoad'

export const FIELDS = [['coding', 'Coding'], ['browser', 'Browser use'], ['computer', 'Computer use']]
// the tabs wear the icons the dataset list gives the same kinds of work
const TYPE_OF = { coding: 'coding', browser: 'browser_use', computer: 'computer_use' }
const FIELD_TABS = FIELDS.map(([v, l]) => [v, <><Icon name={TASK_TYPES[TYPE_OF[v]].icon} size={14} />{l}</>])
const POLL_MS = 1000
const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function Switcher({ host }) {
  const { openTab } = useRig()
  const [another, setAnother] = useState(false)
  const m = useMachine(another)
  const known = [...new Set([...pagesOpened(), ...R.knownMachines().map((k) => k.host)])]
  const go = (h) => openTab(makeSpec('machine', h), { replace: true })
  return (
    <div className="rg-row rg-wrap rg-mh-switch" role="group" aria-label="Machines">
      <button type="button" className="rg-btn" aria-pressed={host === HERE} onClick={() => go(HERE)}>This computer</button>
      {known.map((h) => <button key={h} type="button" className="rg-btn" aria-pressed={host === h} onClick={() => go(h)}>{h}</button>)}
      {!another && <button type="button" className="rg-btn" onClick={() => setAnother(true)}>Another machine…</button>}
      {another && <span className="rg-row rg-wrap rg-mh-another">
        <MachineFields m={m} onChange={() => {}} />
        <button type="button" className="rg-btn pri" disabled={!m.host} onClick={() => { setAnother(false); go(m.host) }}>Open</button>
      </span>}
    </div>
  )
}

// the GPUs a served Ollama sees (one from a server that only says `gpu`)
const servedGpus = (s) => (s.gpus || [s.gpu]).map((g) => g.index)
const SERVED_WORD = { ready: 'Serving', connecting: 'Starting', failed: 'Could not serve', dropped: 'Stopped serving' }
const gbOfBytes = (n) => (n == null ? null : `${(n / 1e9).toFixed(1)} GB`)
/** A model's name without the hf.co/ it is pulled by, its quantization kept: what a person calls it. */
const modelLabel = (name) => String(name).replace(/^hf\.co\//, '')

function ModelRow({ x, onTry }) {
  const tools = x.tools
  const [word, tone] = tools === 'ok' ? ['ready for runs', 'ok'] : tools === 'checking' ? ['checking it can call tools…', 'busy']
    : tools === 'not checked' ? ['downloaded', 'idle'] : [tools, 'bad']
  return (
    <li className="rg-mh-model" data-el="mh-model">
      <span className="rg-mh-pname"><BrandMark kind="model" name={modelLabel(x.name)} /><b className="rg-mono">{x.name}</b></span>
      {x.size != null && <span className="rg-small rg-dim rg-mh-msize">{gbOfBytes(x.size)}</span>}
      <span className={`rg-mh-mstate ${tone}`}>{word}</span>
      {tools === 'not checked' && <button type="button" className="rg-btn" aria-label={`Use ${x.name} for runs`} onClick={() => onTry(x.name)}>Use for runs</button>}
      {tone === 'bad' && <button type="button" className="rg-btn" aria-label={`Try ${x.name} again`} onClick={() => onTry(x.name)}>Try again</button>}
    </li>
  )
}

function PullRow({ p, onTry }) {
  const pct = p.total ? Math.min(100, Math.floor((100 * p.completed) / p.total)) : null
  const checking = String(p.status || '').startsWith('checking')
  return (
    <li className={`rg-mh-pull${p.state === 'failed' ? ' failed' : ''}`} data-el="mh-pull">
      <span className="rg-mh-pname"><BrandMark kind="model" name={modelLabel(p.name)} /><b className="rg-mono">{modelLabel(p.name)}</b></span>
      {p.state === 'failed'
        ? <span className="rg-mh-pullfail"><span className="rg-new-warn" role="alert">{p.error}</span>
          <button type="button" className="rg-btn" aria-label={`Try ${p.name} again`} onClick={() => onTry(p.name)}>Try again</button></span>
        : <>
          <span className="rg-mh-bar" role="progressbar" aria-label={`Downloading ${p.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
            <i style={{ transform: `scaleX(${(pct ?? 0) / 100})` }} /></span>
          <span className="rg-small rg-dim rg-mh-pullwords">{checking ? 'downloaded; checking it can call tools…'
            : pct == null ? 'starting the download…' : `${pct}% · ${(p.completed / 1e9).toFixed(1)} of ${gbOfBytes(p.total)}`}</span>
        </>}
    </li>
  )
}

// onStop ends what this console serves (its GPUs come free); onStopUse ends using a job's model (nothing comes free)
function Serving({ host, served, used, onStop, onStopUse, onServeAgain, onUseAgain, onCard, onTry }) {
  // a model in use is named on the card of the job that serves it; here only when no card shows that job
  if (used && used.state === 'ready' && onCard) used = null
  if (!served && !used) return null
  const where = host === HERE ? 'this computer' : host
  const pulls = served ? Object.values(served.pulls || {}).filter((p) => p.state !== 'done') : []
  const ended = served && (served.state === 'failed' || served.state === 'dropped')
  const models = served && !ended ? served.models || [] : []
  return (
    <section className="rg-mh-sec rg-mh-serving" data-el="mh-serving" aria-label="Served now">
      {served && (
        <div className="rg-mh-servhead" data-el="mh-serving-head">
          <span className={`rg-mh-dot ${served.state}`} aria-hidden="true" />
          <span><b>{SERVED_WORD[served.state] || served.state}</b> on {host === HERE ? where : `${host} · ${gpuWords(servedGpus(served))}`}</span>
          <span className="rg-mh-servacts">
            {served.state === 'dropped' && host !== HERE && <button type="button" className="rg-btn pri" onClick={() => onServeAgain(served)}>Serve again</button>}
            <button type="button" className="rg-btn" onClick={() => onStop(R.stopServed(served.id))}>{ended ? 'Dismiss' : 'Stop serving'}</button>
          </span>
        </div>)}
      {served && served.state === 'ready' && <ServerLoad id={served.id} />}
      {served && served.error && <p className="rg-new-warn" role="alert">{served.error}</p>}
      {pulls.length > 0 && <ul className="rg-mh-pulls">{pulls.map((p) => <PullRow key={p.name} p={p} onTry={onTry} />)}</ul>}
      {models.length > 0 && <ul className="rg-mh-models" aria-label={`Models on ${where}`}>{models.map((x) => <ModelRow key={x.name} x={x} onTry={onTry} />)}</ul>}
      {used && used.state === 'ready' && (
        <div className="rg-mh-servhead"><span className="rg-mh-dot ready" aria-hidden="true" />
          <span><b>Using</b> the model your job serves on port {used.port}: <span className="rg-mono">{used.models.map((x) => `${host}/${x}`).join(', ')}</span></span>
          <span className="rg-mh-servacts"><button type="button" className="rg-btn" onClick={() => onStopUse(stopUsing(used.id))}>Stop using</button></span></div>)}
      {used && used.state === 'ready' && <ServerLoad id={used.id} />}
      {used && used.state === 'dropped' && (
        <div className="rg-mh-servhead"><span className="rg-mh-dot dropped" aria-hidden="true" />
          <span><b>No longer using</b> the model on port {used.port}</span>
          <span className="rg-mh-servacts">
            <button type="button" className="rg-btn pri" onClick={() => onUseAgain(used)}>Use it again</button>
            <button type="button" className="rg-btn" onClick={() => onStopUse(stopUsing(used.id))}>Dismiss</button></span>
          <span className="rg-new-warn rg-mh-servwhy" role="alert">{used.error}</span></div>)}
    </section>
  )
}

/** The models this machine offers runs now: served ones that answered a tool call, and the one a job of yours serves. */
export function readyModels(host, served, used) {
  const fromServe = served && served.state === 'ready' ? (served.models || []).filter((x) => x.tools === 'ok').map((x) => `${host}/${x.name}`) : []
  const fromUse = used && used.state === 'ready' ? used.models.map((x) => `${host}/${x}`) : []
  return [...fromServe, ...fromUse]
}

export function MachinePage({ host }) {
  const name = host === HERE ? 'This computer' : host
  const [status, setStatus] = useState(null)
  const [err, setErr] = useState(null)
  const [gpus, setGpus] = useState([])
  const [field, setField] = useState('coding')
  const [keptTick, setKeptTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [actErr, setActErr] = useState('')
  const [harness, setHarness] = useState(null)

  const load = () => {
    setErr(null)
    return machineStatus(host).then((s) => {
      if (s.error) { setErr(new Error(s.error)); return }
      setStatus(s)
      setGpus((cur) => {
        const kept = cur.filter((i) => s.gpus.some((g) => g.index === i))
        const best = bestGpu(s.gpus)
        return kept.length ? kept : best == null ? [] : [best]
      })
    }, (e) => setErr(e))
  }
  useEffect(() => { setStatus(null); setGpus([]); if (host) { rememberPage(host); load() } }, [host])   // eslint-disable-line react-hooks/exhaustive-deps

  const servedAll = useApi(host ? '/remote/served' : null)
  const usedAll = useApi(host ? '/remote/machine/used' : null)
  const served = ((servedAll.data && servedAll.data.served) || []).find((s) => s.host === host) || null
  const used = ((usedAll.data && usedAll.data.used) || []).find((u) => u.host === host) || null
  const moving = !!served && (served.state === 'connecting' || Object.values(served.pulls || {}).some((p) => p.state === 'pulling') ||
    (served.models || []).some((x) => x.tools === 'checking'))
  useEffect(() => {
    if (!moving) return undefined
    // read again without dropping the answer on screen: dropping it is what made the panel blink
    const t = setInterval(() => { refresh('/remote/served'); refresh('/models') }, POLL_MS)
    return () => clearInterval(t)
  }, [moving])

  const act = async (work) => {
    setBusy(true); setActErr('')
    try { await work() } catch (e) { setActErr(errText(e)) } finally { setBusy(false) }
  }
  const refreshServed = () => { refresh('/remote/served'); refresh('/remote/machine/used'); refresh('/models') }
  const onStop = (job) => act(async () => { const r = await stopJob(host, job); if (r.error) throw new Error(r.error); await load() })
  const onUse = (job) => act(async () => { const r = await startUsing(host, job); if (r.state !== 'ready') throw new Error(r.error || 'That server could not be used.'); refreshServed() })
  const onStopServing = (p) => act(async () => { await p; refreshServed(); await load() })
  // the jobs you paused on this machine; a pause is read from Linux's /proc there, so only a machine with NVIDIA GPUs
  const [paused, setPaused] = useState([])
  const pausable = !!status && status.kind === 'nvidia'
  const loadPaused = () => (pausable ? pausedJobs(host).then((d) => setPaused(d.paused || []), () => {}) : Promise.resolve())
  useEffect(() => { setPaused([]); loadPaused() }, [host, pausable])   // eslint-disable-line react-hooks/exhaustive-deps
  const onPaused = () => act(async () => { await load(); await loadPaused() })
  const onResume = (r) => act(async () => { const d = await resumePaused(host, r.id); await loadPaused(); if (d.error) throw new Error(d.error); await load() })
  const onForget = (r) => act(async () => { await forgetPaused(host, r.id); await loadPaused() })
  // Stop serving frees its GPUs: what you paused on them starts again
  const onStopServed = (p) => act(async () => {
    const freed = served ? servedGpus(served) : []
    await p; refreshServed(); await load()
    const back = paused.filter((r) => !r.resumed_at && r.gpus.some((g) => freed.includes(g)))
    const failed = []
    try {
      for (const r of back) {
        try { const d = await resumePaused(host, r.id); if (d.error) failed.push(d.error) } catch (e) { failed.push(errText(e)) }
      }
    } finally { if (back.length) await loadPaused() }
    if (failed.length) throw new Error(`A paused job did not start again: ${failed.join(' ')}`)
  })
  const onServeAgain = (was) => act(async () => { await R.serveModel(host, gpuArg(servedGpus(was)), was.folder || null); refreshServed() })
  // the last ticked GPU stays: a model needs one
  const onGpu = (i) => setGpus((cur) => (cur.includes(i) ? (cur.length > 1 ? cur.filter((x) => x !== i) : cur) : [...cur, i].sort((a, b) => a - b)))
  const onUseAgain = (was) => onUse({ pid: was.pid, server: { port: was.port } })
  // a model already downloaded there is checked for runs by asking for it again: that download ends at once
  const onTry = (name) => act(async () => { if (served) { await R.pullModel(served.id, name); refreshServed() } })
  const using = !!used && used.state === 'ready' && (used.models || []).length > 0
  const blocked = using ? 'To serve another model from this list, stop using this one first: one served model per machine.' : ''
  // where the model the runs use is: the GPU that holds the job serving it, else the GPUs it was served on
  const usedGpu = using && status ? (status.gpus || []).find((g) => (g.jobs || []).some((j) => j.pid === used.pid)) : null
  const modelGpus = usedGpu ? [usedGpu.index] : served && served.state === 'ready' ? servedGpus(served) : gpus
  const inUse = using ? { id: `${host}/${used.models[0]}`, name: used.models[0], onStop: () => onStopServing(stopUsing(used.id)),
    where: host === HERE ? `Served by your job on port ${used.port}` : `Served by your job on ${usedGpu ? `GPU ${usedGpu.index}` : host}, port ${used.port}` } : null
  // a model served once stays on this machine's page (Picks: Your models). Remembering is an extra: a model that
  // is serving is not reported as failed because the note of it could not be written
  const remember = (m) => keepModel(host, m).then(() => setKeptTick((t) => t + 1), () => {})
  const onServe = (pick) => act(async () => {
    if (host === HERE) {
      const [gguf, quant] = pick.typed ? pick.typed.split(':') : [pick.gguf, pick.quant]
      const r = await serveHere(gguf, quant || '')
      if (r.state === 'failed') throw new Error(r.error)
      refreshServed()
      remember(pick.typed ? { name: gguf, gguf, quant: quant || '' } : { ...pick, gb: pick.need_gb })
      return
    }
    let s = served && (served.state === 'ready' || served.state === 'connecting') ? served : null
    if (!s || servedGpus(s).join() !== gpus.join()) {
      if (s) throw new Error(`${host} serves on ${gpuWords(servedGpus(s))}; stop serving there first.`)
      s = await R.serveModel(host, gpuArg(gpus), null)
    }
    for (let i = 0; i < 300 && s.state === 'connecting'; i++) { await sleep(POLL_MS); s = await R.servedStatus(s.id) }
    if (s.state !== 'ready') throw new Error(s.error || `Ollama did not start on ${host}.`)
    await R.pullModel(s.id, pick.typed || pullName(pick))
    refreshServed()
    remember(pick.typed ? { name: pick.typed, ollama: pick.typed } : { ...pick, gb: pick.need_gb })
  })

  if (!host) return (
    <div className="rg-dpad rg-mh" data-el="mh-page">
      <PageHeader title="Run on a machine" subtitle="Pick the machine whose GPUs the runs use: this computer, or one of your SSH config." />
      <Switcher host={null} />
    </div>
  )
  return (
    <div className="rg-dpad rg-mh" data-el="mh-page">
      <PageHeader title={name}
        subtitle={host === HERE ? 'This computer: its own chip and memory serve the model.' : `${host} over SSH: its GPUs serve the model; the agent and the recordings stay on this computer.`}
        lede={<span data-el="mh-where">Runs a model on your own GPU, free. A cloud model with your API key runs from <Go spec="harnesses" className="rg-tlink">Harnesses › One run</Go>.</span>}
        primary={{ label: 'Refresh', onClick: () => { load(); refreshServed() }, el: 'mh-refresh' }} />
      <Switcher host={host} />
      {err ? <ErrorState error={err} onRetry={load} what={`what ${name} has now`} />
        : !status ? <Loading what={`what ${name} has now`} />
          : <>
            <div className="rg-mh-flow">
              <div className="rg-mh-main">
                <section className="rg-mh-card" aria-label={status.kind === 'apple' ? 'Chip' : 'GPUs'}>
                  <h3><span className="rg-mh-n">1</span>{status.kind === 'apple' ? 'This computer\'s chip' : status.kind === 'cpu' ? 'Processor' : (status.gpus || []).length > 1 ? 'Pick one GPU or more' : 'Pick a GPU'}</h3>
                  <Gpus host={host} status={status} gpus={gpus} onGpu={onGpu} onStop={onStop} onUse={onUse} busy={busy}
                    onPaused={pausable ? onPaused : null} used={used} onStopUsing={(u) => onStopServing(stopUsing(u.id))} />
                  <PausedList records={paused} onResume={onResume} onForget={onForget} busy={busy} />
                  {actErr && <p className="rg-new-warn" role="alert" data-el="mh-error">{actErr}</p>}
                  <Serving host={host} served={served} used={used} onStop={onStopServed} onStopUse={onStopServing} onServeAgain={onServeAgain} onUseAgain={onUseAgain} onCard={!!usedGpu} onTry={onTry} />
                </section>
                <section className="rg-mh-card">
                  <div className="rg-mh-cardhead"><h3><span className="rg-mh-n">2</span>Pick a model that fits</h3>
                    <Tabs tabs={FIELD_TABS} value={field} onChange={setField} label="Field" idBase="mh-field" el="mh-fields" /></div>
                  <div role="tabpanel" id={`mh-field-${field}-panel`} aria-labelledby={`mh-field-${field}`} className="rg-mh-panel">
                    <Picks host={host} status={status} gpus={gpus} field={field} onServe={onServe} busy={busy} blocked={blocked} inUse={inUse} keptTick={keptTick} />
                  </div>
                </section>
                {/* browser use has one agent, so its third card is the run itself: the episodes as they go */}
                {field === 'browser' ? <section className="rg-mh-card">
                  <h3><span className="rg-mh-n">3</span>Runs</h3>
                  <BrowserLive host={host} />
                </section> : <section className="rg-mh-card">
                  <h3><span className="rg-mh-n">3</span>Pick a harness</h3>
                  <HarnessPick value={harness} onChange={setHarness} />
                </section>}
              </div>
              <aside className="rg-mh-side" aria-label="This run">
                <section className="rg-mh-card">
                  <h3>This run</h3>
                  <RunPanel field={field} models={readyModels(host, served, used)} harness={harness} host={host}
                    where={host === HERE ? 'This computer' : modelGpus.length ? `${host}, ${gpuWords(modelGpus)}` : host} />
                </section>
              </aside>
            </div>
          </>}
    </div>
  )
}
