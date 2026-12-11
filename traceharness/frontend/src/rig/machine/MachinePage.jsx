/* Rig · machine/MachinePage.jsx — one machine's page (docs/REMOTE.md): this computer, or a machine of your SSH config.
   What it has now (GPUs and the jobs on them), the models that fit per field, the harness, then runs that use its GPU:
   the model is served there, the agent and the recordings stay on this computer. */
import { useEffect, useState } from 'react'
import { useRig } from '../context'
import { invalidate, useApi } from '../data'
import { makeSpec } from '../route'
import { ErrorState, Icon, Loading, PageHeader, Tabs } from '../ui'
import { TASK_TYPES } from '../datasetInfo'
import { MachineFields, useMachine } from '../remote/Machine'
import * as R from '../remote/remoteApi'
import { Gpus } from './Gpus'
import { Picks } from './Picks'
import { HarnessPick } from './HarnessPick'
import { RunPanel } from './RunPanel'
import { BrowserLive } from './BrowserRun'
import { HERE, bestGpu, gpuArg, gpuWords, keepModel, machineStatus, pagesOpened, pullName, rememberPage, serveHere, startUsing, stopJob, stopUsing } from './machineApi'
import './machine.css'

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
const TOOLS_WORD = { ok: 'ready for runs', checking: 'checking it can call tools', 'not checked': 'not checked: Serve it to use it for runs' }

function Serving({ host, served, used, onStop, onServeAgain, onUseAgain, onCard }) {
  // a model in use is named on the card of the job that serves it; here only when no card shows that job
  if (used && used.state === 'ready' && onCard) used = null
  if (!served && !used) return null
  const where = host === HERE ? 'this computer' : host
  const pulls = served ? Object.values(served.pulls || {}) : []
  const ended = served && (served.state === 'failed' || served.state === 'dropped')
  return (
    <section className="rg-mh-sec rg-mh-serving" data-el="mh-serving" aria-label="Served now">
      {served && <p><b>{SERVED_WORD[served.state] || served.state}</b> on {host === HERE ? where : `${host}, ${gpuWords(servedGpus(served))}`}
        {served.error && <span className="rg-new-warn" role="alert">{served.error}</span>}
        {served.state === 'dropped' && host !== HERE && <button type="button" className="rg-btn pri" onClick={() => onServeAgain(served)}>Serve again</button>}
        <button type="button" className="rg-btn" onClick={() => onStop(R.stopServed(served.id))}>{ended ? 'Dismiss' : 'Stop serving'}</button></p>}
      {served && !ended && (served.models || []).length > 0 && <ul className="rg-mh-models">{served.models.map((x) => (
        <li key={x.name}><span className="rg-mono">{host}/{x.name}</span> <span className={x.tools === 'ok' ? 'rg-small rg-new-ok' : 'rg-small rg-dim'}>{TOOLS_WORD[x.tools] || x.tools}</span></li>))}</ul>}
      {served && !ended && pulls.filter((p) => p.state !== 'done').map((p) => (
        <p key={p.name} className="rg-small" data-el="mh-pull">{p.name}: {p.state === 'failed' ? p.error : `downloading${p.total ? ` ${Math.floor((100 * p.completed) / p.total)}%` : ''}`}</p>))}
      {used && used.state === 'ready' && <p><b>Using</b> the model your job serves on port {used.port}: <span className="rg-mono">{used.models.map((x) => `${host}/${x}`).join(', ')}</span>
        <button type="button" className="rg-btn" onClick={() => onStop(stopUsing(used.id))}>Stop using</button></p>}
      {used && used.state === 'dropped' && <p><b>No longer using</b> the model on port {used.port}
        <span className="rg-new-warn" role="alert">{used.error}</span>
        <button type="button" className="rg-btn pri" onClick={() => onUseAgain(used)}>Use it again</button>
        <button type="button" className="rg-btn" onClick={() => onStop(stopUsing(used.id))}>Dismiss</button></p>}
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
    const t = setInterval(() => { invalidate('/remote/served'); invalidate('/models') }, POLL_MS)
    return () => clearInterval(t)
  }, [moving])

  const act = async (work) => {
    setBusy(true); setActErr('')
    try { await work() } catch (e) { setActErr(errText(e)) } finally { setBusy(false) }
  }
  const refreshServed = () => { invalidate('/remote/served'); invalidate('/remote/machine/used'); invalidate('/models') }
  const onStop = (job) => act(async () => { const r = await stopJob(host, job); if (r.error) throw new Error(r.error); await load() })
  const onUse = (job) => act(async () => { const r = await startUsing(host, job); if (r.state !== 'ready') throw new Error(r.error || 'That server could not be used.'); refreshServed() })
  const onStopServing = (p) => act(async () => { await p; refreshServed(); await load() })
  const onServeAgain = (was) => act(async () => { await R.serveModel(host, gpuArg(servedGpus(was)), was.folder || null); refreshServed() })
  // the last ticked GPU stays: a model needs one
  const onGpu = (i) => setGpus((cur) => (cur.includes(i) ? (cur.length > 1 ? cur.filter((x) => x !== i) : cur) : [...cur, i].sort((a, b) => a - b)))
  const onUseAgain = (was) => onUse({ pid: was.pid, server: { port: was.port } })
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
                    used={used} onStopUsing={(u) => onStopServing(stopUsing(u.id))} />
                  {actErr && <p className="rg-new-warn" role="alert" data-el="mh-error">{actErr}</p>}
                  <Serving host={host} served={served} used={used} onStop={onStopServing} onServeAgain={onServeAgain} onUseAgain={onUseAgain} onCard={!!usedGpu} />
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
