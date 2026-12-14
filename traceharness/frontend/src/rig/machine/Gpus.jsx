/* Rig · machine/Gpus.jsx — what a machine has now: each GPU with the memory used, how busy it is, and the jobs on it.
   Your own job gets Pause (it starts again later, Paused.jsx), Stop (asked first) and, when it serves a model, Use it; another user's job shows only that the
   memory is taken. An Apple chip is one row with its shared memory; a machine with no GPU shows its CPU and memory.
   More than one GPU can be ticked: the model is then split across them. */
import { useState } from 'react'
import { fmt } from '../data'
import { ConfirmAction } from '../ui'
import { gbOf, room } from './machineApi'
import { PauseBox } from './Paused'

const BUSY = 80
const gbText = (mib) => (mib / 1024).toFixed(1)
const age = (s) => (s == null ? '' : s >= 86400 ? `${Math.floor(s / 86400)} d` : s >= 3600 ? `${Math.floor(s / 3600)} h` : `${Math.max(1, Math.floor(s / 60))} min`)
const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')

function Job({ host, job, gpu, onStop, onUse, onPaused, busy, used, onStopUsing }) {
  const [err, setErr] = useState('')
  const [pausing, setPausing] = useState(false)
  // the job whose model the runs on this page use now
  const inUse = !!used && used.state === 'ready' && used.pid === job.pid
  const mem = job.mib ? `${gbOf(job.mib)} GB` : ''
  if (!job.mine) return <li className="rg-mh-job other" data-el="mh-job"><span>another user's job</span><span className="rg-small rg-dim">{mem}</span></li>
  return (
    <li className={inUse ? 'rg-mh-job in-use' : 'rg-mh-job'} data-el="mh-job" data-in-use={inUse ? '' : undefined}>
      {inUse && <span className="rg-mh-serving-now"><b>Serving {used.models.join(', ')}</b> <span className="rg-mh-tag ok">runs here use it</span></span>}
      <span><b>your job</b> <span className="rg-mono rg-small">{job.cmd}</span></span>
      <span className="rg-small rg-dim">{[mem, age(job.seconds)].filter(Boolean).join(' · ')}</span>
      <span className="rg-row rg-mh-jobacts">
        {job.server && !inUse && <button type="button" className="rg-btn" disabled={busy} data-hint={`Runs here use the model it serves on port ${job.server.port}; nothing is stopped.`}
          onClick={() => onUse(job).catch((e) => setErr(errText(e)))}>Use it</button>}
        {inUse && <button type="button" className="rg-btn" disabled={busy} data-hint="Runs here stop using this model; the job goes on." onClick={() => onStopUsing(used)}>Stop using</button>}
        {onPaused && !inUse && <button type="button" className="rg-btn" disabled={busy || pausing} aria-expanded={pausing}
          data-hint="Frees this GPU for your run, and starts the job again afterwards." onClick={() => setPausing(true)}>Pause</button>}
        <ConfirmAction label="Stop" confirmLabel="Stop it" danger disabled={busy} el="mh-stop"
          detail={`Stops ${job.cmd} on ${host === 'here' ? 'this computer' : host}${mem ? ` and frees ${mem}` : ''}.`}
          onConfirm={() => onStop(job).catch((e) => setErr(errText(e)))} />
      </span>
      {err && <span className="rg-new-warn" role="alert">{err}</span>}
      {pausing && <PauseBox host={host} job={job} gpu={gpu} onCancel={() => setPausing(false)} onDone={(rec) => { setPausing(false); onPaused(rec) }} />}
    </li>
  )
}

/** A click anywhere on a GPU card ticks it, unless it landed on a control inside (the tick box and its label, a job's
 *  buttons) or ends a text selection. The tick box stays the keyboard's way in. */
const CONTROL = 'button,a,input,select,textarea,label,[role="menu"],[role="menuitem"],[role="dialog"]'
const ticksOnClick = (tick) => (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.target.closest(CONTROL)) return
  if (typeof window !== 'undefined' && window.getSelection && String(window.getSelection())) return
  tick()
}

export function Gpus({ host, status, gpus, onGpu, onStop, onUse, onPaused, busy, used, onStopUsing }) {
  if (status.kind === 'cpu') {
    return <p className="rg-small" data-el="mh-gpus">No GPU here: {fmt.int(status.cpu.cores)} CPU cores{status.cpu.ram_mib ? `, ${gbOf(status.cpu.ram_mib)} GB of memory` : ''}. This page serves models on a GPU or an Apple chip.</p>
  }
  return (
    <ul className="rg-mh-gpus" data-el="mh-gpus" aria-label="GPUs">{status.gpus.map((g) => {
      const r = room(g)
      const total = g.total_mib || 1
      const mine = Math.min(g.used_mib || 0, (g.jobs || []).filter((j) => j.mine && j.mib).reduce((a, j) => a + j.mib, 0))
      const others = Math.max(0, (g.used_mib || 0) - mine)
      return (
        <li key={g.index} className={gpus.includes(g.index) ? 'rg-mh-gpu on' : 'rg-mh-gpu'} data-el="mh-gpu" onClick={ticksOnClick(() => onGpu(g.index))}>
          <label className="rg-mh-gpuhead">
            <input type="checkbox" checked={gpus.includes(g.index)} onChange={() => onGpu(g.index)} aria-label={status.kind === 'apple' ? g.name : `GPU ${g.index}`} />
            <b>{status.kind === 'apple' ? g.name : `GPU ${g.index}`}</b>
            {status.kind !== 'apple' && <span className="rg-small rg-dim">{g.name}</span>}
          </label>
          <p className="rg-mh-free"><b>{r.free.toFixed(1)} GB</b> free{g.util != null ? <span>, {fmt.rate(g.util / 100)} busy</span> : null}</p>
          <span className="rg-mh-mem" aria-hidden="true"><i className="mine" style={{ width: `${(100 * mine) / total}%` }} /><i className="others" style={{ width: `${(100 * others) / total}%` }} /></span>
          <span className="rg-small rg-dim">{gbText(g.used_mib)} of {gbText(g.total_mib)} GB used{mine > 0 ? `, ${gbText(mine)} GB of it yours` : ''}</span>
          {g.util != null && g.util >= BUSY && <span className="rg-small rg-mh-warn">busy: other work may slow your runs</span>}
          {(g.jobs || []).length > 0 && <ul className="rg-mh-jobs">{g.jobs.map((j) => <Job key={j.pid} host={host} job={j} gpu={g.index} onStop={onStop} onUse={onUse} onPaused={onPaused} busy={busy} used={used} onStopUsing={onStopUsing} />)}</ul>}
        </li>)
    })}</ul>
  )
}
