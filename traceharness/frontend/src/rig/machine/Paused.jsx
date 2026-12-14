/* Rig · machine/Paused.jsx — pausing a job of yours to free its GPU, and the jobs paused on this machine.

   Pause asks the machine first what would stop: the job alone, or the run it belongs to (a scheduler and what it
   started), and where it will say why. A paused job is listed with Resume and Forget; it also starts again by itself
   when Stop serving frees its GPU (MachinePage). remote/pause_job.py does the work on the machine. */
import { useEffect, useState } from 'react'
import { fmt } from '../data'
import { gpuWords, pauseJob, pausePreview } from './machineApi'

const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')
/** A command as a person reads it: each path cut to its last part. */
const plain = (cmd) => String(cmd || '').split(' ').map((w) => (w.startsWith('/') ? w.split('/').pop() : w)).join(' ')
const when = (iso) => (iso ? `${iso.slice(0, 10)} at ${iso.slice(11, 16)}` : '')
const CMD_SHOWN = 90           // characters of a command shown; all of it is in its hint
/** A command, shortened to read at a glance, with the whole of it on hover. */
function Cmd({ text }) {
  const all = plain(text)
  return <code className="rg-mono" data-hint={all.length > CMD_SHOWN ? all : undefined}>{all.length > CMD_SHOWN ? `${all.slice(0, CMD_SHOWN - 1)}…` : all}</code>
}

export function PauseBox({ host, job, gpu, onDone, onCancel }) {
  const [pv, setPv] = useState(null)
  const [err, setErr] = useState('')
  const [whole, setWhole] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    pausePreview(host, job).then((d) => { if (!live) return; if (d.error) setErr(d.error); else { setPv(d); setWhole(!!d.run) } },
      (e) => { if (live) setErr(errText(e)) })
    return () => { live = false }
  }, [host, job.pid])   // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => {
    setBusy(true); setErr('')
    try {
      const r = await pauseJob(host, job, whole && !!pv.run, [gpu], pv.run)      // the run shown must still be the run
      if (r.error) throw new Error(r.error)
      onDone(r.paused)
    } catch (e) { setErr(errText(e)); setBusy(false) }
  }
  const where = host === 'here' ? 'this computer' : host
  return (
    <div className="rg-mh-pausebox" data-el="mh-pause" role="group" aria-label="Pause this job">
      {!pv && !err && <p className="rg-small rg-dim" role="status">Asking {where} what this job belongs to…</p>}
      {pv && (pv.run
        ? <fieldset className="rg-mh-pausewhat"><legend className="rg-small">What to pause</legend>
          <label><input type="radio" name={`pause-${job.pid}`} checked={whole} onChange={() => setWhole(true)} />
            <span><b>The whole run it belongs to</b> <Cmd text={pv.run.cmd} />
              <span className="rg-small rg-dim"> ({fmt.plural(pv.run.processes, 'process', 'processes')}). It starts again with this same command.</span></span></label>
          <label><input type="radio" name={`pause-${job.pid}`} checked={!whole} onChange={() => setWhole(false)} />
            <span><b>Only this process</b> <Cmd text={pv.job.cmd} />
              <span className="rg-small rg-dim"> It starts again on its own; the run it belongs to may stop when it does.</span></span></label>
        </fieldset>
        : <p className="rg-small">It starts again with this same command: <Cmd text={pv.job.cmd} /></p>)}
      {pv && <p className="rg-small rg-dim">It says why in {pv.logs.length ? <>{pv.logs.map((l, i) => <span key={l}>{i ? ', ' : ''}<code className="rg-mono" data-hint={l}>{l.split('/').pop()}</code></span>)} and </> : ''}
        <code className="rg-mono">~/.traceharness-remote/paused.log</code>, and tells Claude Code on {where} to look there first (<code className="rg-mono">~/.claude/CLAUDE.md</code>).
        It starts again by itself when you stop serving on GPU {gpu}, or with Resume.</p>}
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      <span className="rg-row rg-mh-pauseacts">
        <button type="button" className="rg-btn pri" disabled={!pv || busy} onClick={go}>Pause it</button>
        <button type="button" className="rg-btn" disabled={busy} onClick={onCancel}>Cancel</button>
      </span>
    </div>
  )
}

export function PausedList({ records, onResume, onForget, busy }) {
  if (!records || records.length === 0) return null
  return (
    <section className="rg-mh-paused" data-el="mh-paused" aria-label="Jobs you paused">
      <h3 className="rg-lbl">Paused by you</h3>
      <ul>{records.map((r) => (
        <li key={r.id} className={r.resumed_at ? 'rg-mh-pausedrow done' : 'rg-mh-pausedrow'}>
          <span className="rg-mh-pausedwhat"><Cmd text={r.root} />
            <span className="rg-small rg-dim"> {r.scope === 'run' ? `the whole run, ${fmt.plural(r.stopped, 'process', 'processes')}` : 'this process'}{r.gpus.length ? ` · ${gpuWords(r.gpus)}` : ''} · paused {when(r.paused_at)}</span></span>
          <span className="rg-small">{r.resumed_at ? `Started again ${when(r.resumed_at)} (pid ${r.resumed_pid}).`
            : r.gpus.length ? `It starts again when you stop serving on ${gpuWords(r.gpus)}.` : 'Start it again with Resume.'}</span>
          {r.error && <span className="rg-new-warn" role="alert">{r.error}</span>}
          <span className="rg-row rg-mh-pauseacts">
            {!r.resumed_at && <button type="button" className="rg-btn pri" disabled={busy} onClick={() => onResume(r)}>Resume</button>}
            <button type="button" className="rg-btn ghost" disabled={busy} onClick={() => onForget(r)}>{r.resumed_at ? 'Clear' : 'Forget'}</button>
          </span>
        </li>))}</ul>
    </section>
  )
}
