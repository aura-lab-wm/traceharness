/* Rig · remote/ServeDialog.jsx — Serve a model on a machine (docs/REMOTE.md): Find GPUs lists a machine's GPUs and
   whether it has Ollama, Start runs Ollama on the one picked, and its models then run here as <machine>/<model> at $0.
   Downloads go to the models folder there; Stop serving frees the GPU. The agent and its runs stay on this computer. */
import { useEffect, useState } from 'react'
import { invalidate } from '../data'
import { Modal } from '../ui'
import { MachineFields, NoHosts, Steps, useMachine } from './Machine'
import * as R from './remoteApi'
import './remote.css'

const POLL_MS = 800
const PULL_WORD = { pulling: 'downloading', done: 'done', failed: 'failed' }
const gib = (bytes) => `${(bytes / 2 ** 30).toFixed(1)} GiB`
const mib = (n) => gib(n * 2 ** 20)
const doneCount = (s) => Object.values((s && s.pulls) || {}).filter((p) => p.state === 'done').length

function gpuLine(g) {
  const mem = g.free_mib == null || g.total_mib == null ? 'free memory not reported' : `${mib(g.free_mib)} free of ${mib(g.total_mib)}`
  return `GPU ${g.index} · ${g.name} · ${mem}${g.util == null ? '' : ` · ${g.util}% busy`}`
}

/** What the machine said: why nothing can start there, or its GPUs to pick from. */
function Found({ probe, host, gpu, onGpu }) {
  if (probe.error) return <p className="rg-rem-err" role="alert">{probe.error}</p>
  if (probe.no_gpu) return <p className="rg-rem-err" role="alert">{probe.no_gpu}</p>
  return (<>
    {!probe.ollama && <p className="rg-rem-err" role="alert">Ollama is not installed on {host}, so it cannot serve models there.</p>}
    <fieldset className="rg-rem-gpus" data-el="serve-gpus"><legend className="rg-small rg-dim">GPU to serve on</legend>
      {probe.gpus.map((g) => (
        <label key={g.index} className="rg-rem-gpu">
          <input type="radio" name="serve-gpu" checked={gpu === g.index} disabled={!probe.ollama} onChange={() => onGpu(g.index)} />
          <span>{gpuLine(g)}</span>
        </label>))}
    </fieldset>
  </>)
}

function Pulls({ pulls }) {
  const list = Object.values(pulls || {})
  if (!list.length) return null
  return (
    <ul className="rg-rem-said rg-rem-pulls" data-el="serve-pulls">{list.map((p) => (
      <li key={p.name}><span className="rg-mono">{p.name}</span> · {PULL_WORD[p.state] || p.state}
        {p.state === 'pulling' && p.total ? <> <progress max={p.total} value={p.completed} aria-label={`${p.name} downloaded`} /> {Math.floor((100 * p.completed) / p.total)}%</> : null}
        {p.error && <span className="rg-red">: {p.error}</span>}</li>))}</ul>
  )
}

/** Serving: its models, downloads and the way to add one. */
function Serving({ s, onPull }) {
  const [name, setName] = useState('')
  const [size, setSize] = useState(null)
  const [err, setErr] = useState('')
  const wanted = name.trim()
  const ready = s.state === 'ready'
  const sizeOf = async () => {
    setErr('')
    try { setSize(await R.modelSize(s.id, wanted)) } catch (e) { setErr(e.message) }
  }
  const pull = async () => {
    setErr('')
    try { await R.pullModel(s.id, wanted); onPull() } catch (e) { setErr(e.message) }
  }
  const sizeWords = size && (size.bytes == null ? 'The Ollama registry does not list a size for it.'
    : `${gib(size.bytes)} to download · ${size.fits ? 'fits' : 'may not fit'} the free memory of GPU ${s.gpu.index} (an estimate)`)
  if (!ready) return null
  return (<>
    <div className="rg-rem-check" data-el="serve-models">
      <p className="rg-small"><b>Models on {s.host}</b> <span className="rg-dim">in <span className="rg-mono rg-break">{s.folder}</span></span></p>
      {s.models.length ? <ul className="rg-rem-said">{s.models.map((m) => (
        <li key={m.name}><span className="rg-mono">{s.host}/{m.name}</span>{m.size ? <span className="rg-mute"> · {gib(m.size)}</span> : null}</li>))}</ul>
        : <p className="rg-small rg-dim">None yet: download one below.</p>}
      <p className="rg-small rg-dim rg-rem-note">Run a model and Experiments list them under these names, at $0 and with no key. The agent and its runs stay on this computer; only the model runs on {s.host}.</p>
    </div>
    <div className="rg-rem-fields">
      <label className="rg-fld rg-rem-span">Model to download
        <input className="rg-inp rg-mono" aria-label="Model to download" value={name} placeholder="an Ollama name, e.g. qwen2.5-coder:7b" onChange={(e) => { setName(e.target.value); setSize(null) }} />
      </label>
    </div>
    <div className="rg-row rg-rem-acts">
      <button type="button" className="rg-btn" onClick={sizeOf} disabled={!wanted}>Size</button>
      <button type="button" className="rg-btn pri" onClick={pull} disabled={!wanted}>Download</button>
    </div>
    {sizeWords && <p className="rg-small" data-el="serve-size">{sizeWords}</p>}
    {err && <p className="rg-rem-err" role="alert">{err}</p>}
    <Pulls pulls={s.pulls} />
  </>)
}

export function ServeDialog({ onClose, onStart, start = null }) {
  const m = useMachine(!start)
  const [probe, setProbe] = useState(null)
  const [gpu, setGpu] = useState(null)
  const [folder, setFolder] = useState('')
  const [s, setS] = useState(start)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const host = s ? s.host : m.host
  const waiting = !!s && (s.state === 'connecting' || Object.values(s.pulls || {}).some((p) => p.state === 'pulling'))
  const startId = start && start.id

  // opened from the badge: read where it stands now
  useEffect(() => {
    if (!startId) return
    R.servedStatus(startId).then(setS, (e) => setErr(e.message))
  }, [startId])
  // starting or downloading: ask again until it settles; a model that lands is offered to runs at once
  useEffect(() => {
    if (!waiting) return undefined
    const t = setTimeout(() => {
      R.servedStatus(s.id).then((next) => {
        if (next.state !== s.state || doneCount(next) !== doneCount(s)) { invalidate('/models'); invalidate('/remote/served') }
        setS(next)
      }, (e) => setS({ ...s, state: 'failed', error: e.message }))
    }, POLL_MS)
    return () => clearTimeout(t)
  }, [s, waiting])

  const refresh = () => R.servedStatus(s.id).then(setS, (e) => setErr(e.message))
  const reset = () => { setProbe(null); setGpu(null); setErr('') }
  const find = async () => {
    setBusy(true); reset()
    try { const p = await R.machineGpus(host); setProbe(p); setFolder(p.models_dir || '') } catch (e) { setProbe({ error: e.message }) }
    setBusy(false)
  }
  const go = async () => {
    setBusy(true); setErr('')
    try {
      const next = await R.serveModel(host, gpu, folder.trim())
      if (onStart) onStart()
      setS(next)
      invalidate('/remote/served')
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }
  const stop = async () => {
    setBusy(true)
    try { await R.stopServed(s.id); setS({ ...s, state: 'stopped' }) } catch (e) { setErr(e.message) }
    invalidate('/remote/served'); invalidate('/models')
    setBusy(false)
  }
  const canStart = !!probe && !probe.error && !probe.no_gpu && probe.ollama && gpu != null && !!folder.trim() && !busy
  const live = s && (s.state === 'connecting' || s.state === 'ready')
  const footer = s
    ? <div className="rg-row rg-rem-foot">
        {live && <button type="button" className="rg-btn" onClick={stop} disabled={busy}>Stop serving</button>}
        <span className="rg-grow" />
        <button type="button" className="rg-btn" onClick={onClose}>Close</button>
      </div>
    : <div className="rg-row rg-rem-foot">
        <button type="button" className="rg-btn" onClick={find} disabled={!host || busy}>Find GPUs</button>
        <span className="rg-grow" />
        <button type="button" className="rg-btn" onClick={onClose}>Cancel</button>
        <button type="button" className="rg-btn pri" onClick={go} disabled={!canStart}>Start</button>
      </div>
  return (
    <Modal open onClose={onClose} title={s ? `Serving on ${s.host}` : 'Serve a model on a machine'} el="serve-dialog" width="38rem" footer={footer}>
      {!s && (<>
        <p className="rg-small rg-dim">Run models on a GPU of a lab machine, through your own SSH connection. Ollama runs there on the GPU you pick, only while this console is open; the agent and its runs stay here.</p>
        <div className="rg-rem-fields"><MachineFields m={m} onChange={reset} /></div>
        <NoHosts m={m} />
        {probe && <div className="rg-rem-check"><Found probe={probe} host={host} gpu={gpu} onGpu={setGpu} /></div>}
        {probe && probe.gpus && probe.gpus.length > 0 && probe.ollama && (
          <div className="rg-rem-fields">
            <label className="rg-fld rg-rem-span">Models folder on that machine
              <input className="rg-inp rg-mono" aria-label="Models folder on that machine" value={folder} onChange={(e) => setFolder(e.target.value)} />
            </label>
          </div>)}
      </>)}
      {s && <Steps steps={s.steps} el="serve-steps" />}
      {s && s.error && <p className="rg-rem-err" role="alert" data-el="serve-error">{s.error}</p>}
      {s && s.state === 'stopped' && <p className="rg-small" data-el="serve-stopped">Stopped: Ollama is off on {s.host} and the GPU is free again.</p>}
      {s && <Serving s={s} onPull={refresh} />}
      {err && <p className="rg-rem-err" role="alert">{err}</p>}
    </Modal>
  )
}
