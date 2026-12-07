/* Rig · views/new/RunModel.jsx — the Record door's "Run a model": models, harnesses and the lab's tasks, run by the
   console itself (POST /api/jobs, no Docker), each run written to data/runs/<name> as it finishes (ledger.jsonl,
   messages.json, patch.diff, summary.json). Once one run is written the workspace can be named on that dataset and
   keeps up as the rest land. The mock models run offline, and a model served on one of your machines costs $0 with no
   key; any other model needs the OpenRouter key from Settings, and the job stops once its ledger cost reaches the cap
   set here. */
import { useEffect, useState } from 'react'
import { api } from '../../../api'
import { useRig, useTabState } from '../../context'
import { useModels, useOverview, useSettings, useJobs, datasetChanged, fmt } from '../../data'
import { Loading, ErrorState, ConfirmAction, Icon } from '../../ui'
import { NumberField } from '../../NumberField'
import { FLOW, cleanOut, runOutName, isFree, isServed, servedOn } from './flow'

const PARALLEL = 3
const REPEATS = [1, 20]
const CAP_USD = [0.1, 100]
const POLL_MS = 2000
const ACTIVE = new Set(['queued', 'running'])
const SUITES = [['core', 'core'], ['extended', 'extended'], ['full', 'all']]
const errText = (e) => String((e && e.message) || e || 'unknown error')
const usd = (x) => `$${Number(x || 0).toFixed(x && x < 0.1 ? 4 : 2)}`
const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])

function Step({ n, head, el, children }) {
  const id = `rg-new-run-${el}`
  return (
    <section className="rg-new-rsec" aria-labelledby={id} data-el={`run-${el}`}>
      <h4 id={id}><span className="rg-new-n">{n}</span>{head}</h4>
      {children}
    </section>
  )
}

function price(m, key) {
  if (isFree(m.id)) return 'free · offline'
  if (isServed(m)) return `$0 · on ${servedOn(m.id)}, no key`
  const p = Number.isFinite(m.price_in) ? `$${m.price_in} / $${m.price_out} per 1M tokens` : 'price not listed'
  return key ? p : `${p} · needs the key`
}

function Models({ list, chosen, onChange, keyPresent, onSettings, locked }) {
  return (
    <Step n={1} head="Model" el="models">
      <ul className="rg-new-agents">{list.map((m) => {
        const nothing = isFree(m.id) || isServed(m)
        const off = !nothing && !keyPresent
        return (
          <li key={m.id} data-el="run-model-row" data-model={m.id}>
            <label className={off ? 'off' : undefined}>
              <input type="checkbox" checked={chosen.includes(m.id)} disabled={locked || (off && !chosen.includes(m.id))} onChange={() => onChange(toggle(chosen, m.id))} />
              <span className="rg-mono">{m.id}</span>
              <span className={nothing ? 'rg-small rg-new-ok' : 'rg-small rg-dim'}>{price(m, keyPresent)}</span>
            </label>
          </li>)
      })}</ul>
      {!keyPresent && <p className="rg-small rg-dim" data-el="run-key">{list.some(isServed) ? 'The mock model and the models served on your machines need nothing.' : 'The mock model needs nothing.'} The others are called through OpenRouter with your key: <button type="button" className="rg-tlink" data-el="run-settings" onClick={onSettings}>add it in Settings</button>. It stays in this console and never enters a run.</p>}
    </Step>
  )
}

function Harnesses({ all, chosen, onChange, locked }) {
  return (
    <Step n={2} head="Harness" el="harnesses">
      <ul className="rg-new-agents">{all.map((h) => (
        <li key={h.id} data-el="run-harness" data-harness={h.id}>
          <label>
            <input type="checkbox" checked={chosen.includes(h.id)} disabled={locked} onChange={() => onChange(toggle(chosen, h.id))} />
            <span className="rg-mono">{h.id}</span>
            {h.notes && <span className="rg-small rg-dim rg-new-note">{h.notes}</span>}
          </label>
        </li>))}</ul>
    </Step>
  )
}

function Tasks({ all, chosen, onChange, locked }) {
  return (
    <Step n={3} head="Tasks" el="tasks">
      <p className="rg-small rg-dim">The lab's coding tasks: a small Python repository with a bug, its issue text and hidden tests that grade the fix.</p>
      <div className="rg-row rg-wrap rg-new-acts rg-an-suites" role="group" aria-label="Select a task set">{SUITES.map(([s, label]) => {
        const ids = all.filter((t) => s === 'full' || (t.suite || 'core') === s).map((t) => t.id)
        if (!ids.length) return null
        const cur = ids.length === chosen.length && ids.every((id) => chosen.includes(id))
        return <button key={s} type="button" className="rg-btn" data-el={`run-suite-${s}`} aria-pressed={cur} disabled={locked} onClick={() => onChange(ids)}>{label} · {ids.length}</button>
      })}</div>
      <div className="rg-row rg-wrap rg-an-tchips">{all.map((t) => (
        <label key={t.id} className={chosen.includes(t.id) ? 'rg-tag rg-an-tchip on' : 'rg-tag rg-an-tchip dash'} data-el="run-task" data-hint={t.title || t.id}>
          <input type="checkbox" className="sr-only" checked={chosen.includes(t.id)} disabled={locked} onChange={() => onChange(toggle(chosen, t.id))} />
          <span className="rg-mono">{t.id}</span>
        </label>))}</div>
    </Step>
  )
}

function Progress({ job }) {
  const res = job.results || []
  const passed = res.filter((r) => r.hidden_pass).length
  const live = ACTIVE.has(job.status)
  const state = { queued: 'Starting', running: 'Running', finished: 'Finished', cancelled: 'Cancelled', stopped: 'Stopped', error: 'Stopped on an error' }[job.status] || job.status
  return (
    <Step n={5} head="Runs as they finish" el="live">
      <p className="rg-new-state" data-el="run-state" data-state={job.status}><span className={live ? 'rg-new-dot on' : 'rg-new-dot'} aria-hidden="true" />
        <b>{state}</b>
        <span className="rg-small rg-dim">{fmt.int(res.length)} of {fmt.plural(job.total || 0, 'run')} written to <span className="rg-mono">data/runs/{job.out}</span>{res.length ? ` · ${fmt.int(passed)} passed` : ''}{(job.running || []).length ? ` · ${fmt.int(job.running.length)} running` : ''}{job.stop_reason ? ` · ${job.stop_reason}` : ''}</span></p>
      {(job.errors || []).length > 0 && <p className="rg-new-warn" data-el="run-errors">{fmt.plural(job.errors.length, 'run')} failed: {job.errors.slice(0, 3).join('; ')}</p>}
      {res.length > 0 && <ul className="rg-new-runs">{[...res].reverse().slice(0, 25).map((r) => (
        <li key={r.run_id} data-el="run-result" data-pass={r.hidden_pass ? '1' : '0'}>
          <span className={r.hidden_pass ? 'rg-new-fin' : 'rg-new-live'}>{r.hidden_pass ? 'pass' : 'fail'}</span>
          <span className="rg-mono rg-small rg-new-ell">{r.task}</span>
          <span className="rg-small rg-dim">{r.model} · {r.harness}</span>
          <span className="rg-small rg-dim rg-num">{fmt.plural(r.steps || 0, 'step')}</span>
        </li>))}</ul>}
    </Step>
  )
}

export function RunModel({ onUse }) {
  const { openTab } = useRig()
  const ov = useOverview()
  const mo = useModels()
  const st = useSettings()
  const [models, setModels] = useTabState(FLOW, 'run.models', ['mock'])
  const [harnesses, setHarnesses] = useTabState(FLOW, 'run.harnesses', null)
  const [tasks, setTasks] = useTabState(FLOW, 'run.tasks', null)
  const [rep, setRep] = useTabState(FLOW, 'run.rep', 1)
  const [capUsd, setCapUsd] = useTabState(FLOW, 'run.cap', 2)
  const [outTyped, setOut] = useTabState(FLOW, 'run.out', null)
  const [jobId, setJobId] = useTabState(FLOW, 'run.job', null)
  const [err, setErr] = useState('')
  const jobs = useJobs(POLL_MS)
  const job = (jobId && jobs.data.jobs.find((j) => j.id === jobId)) || null
  const written = job ? (job.results || []).length : 0
  const jobOut = job ? job.out : null
  // the dataset list is read again as runs land, so the name step finds the new dataset
  useEffect(() => { if (jobOut && written) datasetChanged(jobOut) }, [jobOut, written])

  if (ov.error) return <ErrorState error={ov.error} onRetry={ov.reload} what="The harnesses and tasks" />
  if (mo.error) return <ErrorState error={mo.error} onRetry={mo.reload} what="The model list" />
  if (!ov.data || !mo.data) return <Loading label="Reading the models, harnesses and tasks…" />
  const keyPresent = !!(st.data && st.data.key_present)
  // the mock models first, then the ones served on your machines, then the paid ones
  const rank = (m) => (isFree(m.id) ? 0 : isServed(m) ? 1 : 2)
  const list = (mo.data.models || []).filter((m) => m.available !== false && m.supports_tools !== false).sort((a, b) => rank(a) - rank(b))
  const served = new Set(list.filter(isServed).map((m) => m.id))
  const H = ov.data.harnesses || []
  const T = ov.data.tasks || []
  const mS = models.filter((m) => list.some((x) => x.id === m))
  const hS = (harnesses || (H.some((h) => h.id === 'baseline') ? ['baseline'] : H.slice(0, 1).map((h) => h.id))).filter((h) => H.some((x) => x.id === h))
  const tS = (tasks || T.filter((t) => (t.suite || 'core') === 'core').map((t) => t.id)).filter((t) => T.some((x) => x.id === t))
  const paid = mS.filter((m) => !isFree(m) && !served.has(m))
  const onMachines = mS.filter((m) => served.has(m))
  const n = mS.length * hS.length * tS.length * rep
  const taken = (ov.data.results || []).map((r) => r.name)
  const out = job ? job.out : outTyped == null ? runOutName(mS, taken) : outTyped
  const exists = !job && taken.includes(out)
  const missing = [!mS.length && 'a model', !hS.length && 'a harness', !tS.length && 'a task'].filter(Boolean)
  const why = missing.length ? `Choose ${missing.join(', ')}.` : !out ? 'Name the dataset.' : exists ? `data/runs/${out} already exists: choose a new name.`
    : paid.length && !keyPresent ? 'A paid model needs the OpenRouter key: add it in Settings.' : null
  const mockWords = 'the mock model runs offline. Its runs show a pretend price ($1 / $5 per 1M tokens), so the cost pages have numbers to read'
  const servedWords = () => `${onMachines.join(', ')} ${onMachines.length === 1 ? 'runs' : 'run'} on ${[...new Set(onMachines.map(servedOn))].join(' and ')} at $0`
  // a harness whose Sentinel asks an LLM does so with the lab key even when the model is free (backend/sentinel.py defaults)
  const judged = keyPresent ? H.filter((h) => hS.includes(h.id) && h.sentinel?.enabled && h.sentinel.llm?.enabled) : []
  const asks = (h) => `${h.id}'s Sentinel asks ${h.sentinel.llm.model || 'openai/gpt-5-mini'}, with the lab key, up to ${h.sentinel.llm.max_calls ?? 4} times a run`
  const billed = judged.length ? ` Only the Sentinel is billed: ${judged.map(asks).join('; ')}.` : ' Nothing is billed.'
  const cost = paid.length ? `Paid: stops once the runs' cost reaches ${usd(capUsd)}.`
    : onMachines.length ? `Free: ${servedWords()}${mS.some(isFree) ? `; ${mockWords}` : ''}.${billed}`
      : judged.length ? `Free: ${mockWords}.${billed}` : `Free: ${mockWords}; nothing is billed.`
  const start = async () => {
    setErr('')
    try {
      const j = await api('/jobs', { method: 'POST', body: { out, models: mS, harnesses: hS, tasks: tS, repeats: rep, parallel: PARALLEL, ...(paid.length ? { max_cost_usd: capUsd } : {}) } })
      setJobId(j.id)
      jobs.reload()
    } catch (e) { setErr(errText(e)) }
  }
  const again = () => { setJobId(null); setOut(null); setErr('') }

  return (
    <div className="rg-new-record rg-new-run" data-el="run-model">
      <div className="rg-new-rgrid">
        <Models list={list} chosen={mS} onChange={setModels} keyPresent={keyPresent} onSettings={() => openTab('settings')} locked={!!job} />
        <Harnesses all={H} chosen={hS} onChange={setHarnesses} locked={!!job} />
        <Tasks all={T} chosen={tS} onChange={setTasks} locked={!!job} />
        <Step n={4} head="Runs and where they go" el="plan">
          <div className="rg-grid rg-new-run-knobs">
            <NumberField label="Runs per task" min={REPEATS[0]} max={REPEATS[1]} noun="runs per task" value={rep} onChange={setRep} el="run-repeats" disabled={!!job} />
            {paid.length > 0 && <NumberField label="Stop at, in US dollars" min={CAP_USD[0]} max={CAP_USD[1]} step={0.5} noun="dollars" value={capUsd} onChange={setCapUsd} el="run-cap" disabled={!!job} />}
            <label className="rg-fld">Dataset · data/runs/
              <input className="rg-inp" data-el="run-out" value={out} disabled={!!job} spellCheck={false} onChange={(e) => setOut(cleanOut(e.target.value))} aria-label="Dataset to write" />
            </label>
          </div>
          <p className="rg-small" data-el="run-sum"><b>{fmt.plural(n, 'run')}</b> = {mS.length} × {hS.length} × {tS.length} × {rep} <span className="rg-dim">(models × harnesses × tasks × runs per task), {PARALLEL} at a time.</span></p>
          <p className="rg-small rg-dim" data-el="run-cost">{cost}</p>
          {exists && <p className="rg-new-warn" data-el="run-out-exists">data/runs/{out} already exists. A new name keeps this workspace to these runs only.</p>}
          <div className="rg-new-acts">
            {!job
              ? <ConfirmAction el="run-start" label={`Start ${fmt.plural(n, 'run')}`} confirmLabel={`Yes, start ${fmt.plural(n, 'run')}`} disabled={!!why || !n} why={why}
                detail={`Writes data/runs/${out}. ${paid.length ? `Paid calls, capped at ${usd(capUsd)}.` : 'Free.'}`} onConfirm={start} />
              : <button type="button" className="rg-btn" data-el="run-again" disabled={ACTIVE.has(job.status)} data-hint={ACTIVE.has(job.status) ? 'Wait until these runs finish' : undefined} onClick={again}>Set up another run</button>}
          </div>
          {err && <p className="rg-new-warn" role="alert" data-el="run-error">The runs did not start: {err}</p>}
          {jobId && !job && jobs.data.jobs.length > 0 && <p className="rg-small rg-mute" data-el="run-gone">That job is no longer listed (the console restarted). <button type="button" className="rg-tlink" onClick={again}>Set up a new run</button></p>}
        </Step>
        {job && <Progress job={job} />}
      </div>
      <div className="rg-new-acts rg-new-use">
        <button type="button" className="rg-btn pri" data-el="run-use" disabled={!written} data-hint={written ? undefined : 'Enabled once a run is written'} onClick={() => { datasetChanged(job.out); onUse(job.out) }}>Name the workspace<Icon name="right" size={14} /></button>
        <span className="rg-small rg-dim">{!job ? 'Start the runs first; this opens once one is written.' : written ? `${fmt.plural(written, 'run')} so far; the workspace keeps up as more are written.` : 'Waiting for the first run to be written.'}</span>
      </div>
    </div>
  )
}
