/* Rig · machine/RunPanel.jsx — Start on a machine's page: the model it serves, the harness picked above, the coding
   dataset chosen (TaskSource.jsx: none until one is; its tasks are a count, each one only under Choose tasks) and repeats (browser use: BrowserRun.jsx), one run at a time (a served model answers one request at a time). The job is the same one
   Run a model posts; runs are written to data/runs/<name> here and follow below as they are written. */
import { useEffect, useState } from 'react'
import { api } from '../../api'
import { useRig } from '../context'
import { useJobs, useOverview, datasetChanged, fmt } from '../data'
import { makeSpec } from '../route'
import { NumberField } from '../NumberField'
import { cleanOut } from '../views/new/flow'
import { LiveRows } from './LiveRows'
import { BrowserRun } from './BrowserRun'
import { DatasetChoice, LAB, keptChoice } from './TaskSource'

const REPEATS = [1, 20]
const SUITES = [['core', 'core'], ['extended', 'extended'], ['full', 'all']]
const NOT_YET = {
  computer: 'Computer use runs need a desktop to run in: a later project. The models above are the ones that would fit.',
}
const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')
const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])

function today() {
  const d = new Date()
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}
export const outFor = (model) => `${cleanOut(String(model).split('/').pop().replace(/[.:]/g, '-'))}-${today()}`

export function RunPanel({ field, models, harness, where, host }) {
  const { openTab } = useRig()
  const ov = useOverview()
  const jobs = useJobs(2000)
  const every = (ov.data && ov.data.tasks) || []
  // no dataset until one is chosen (the last one chosen in this browser, while it is still here)
  const [from, setFrom] = useState(keptChoice)
  const [choosing, setChoosing] = useState(false)
  const chosenSet = from && every.some((t) => (t.set || LAB) === from) ? from : null
  const all = chosenSet ? every.filter((t) => (t.set || LAB) === chosenSet) : []
  const [model, setModel] = useState(null)
  const [tasks, setTasks] = useState(null)
  const [rep, setRep] = useState(1)
  const [out, setOut] = useState('')
  const [edited, setEdited] = useState(false)
  const [posted, setPosted] = useState(null)
  const [err, setErr] = useState('')
  const chosen = model && models.includes(model) ? model : models[0] || null
  // the lab starts on its core tasks; a set brought in starts on all of its own
  const picked = tasks || all.filter((t) => chosenSet !== LAB || (t.suite || 'core') === 'core').map((t) => t.id)
  useEffect(() => { if (!edited) setOut(chosen ? outFor(chosen) : '') }, [chosen, edited])

  const job = posted ? (jobs.data.jobs.find((j) => j.id === posted.id) || posted) : null
  useEffect(() => { if (job && (job.results || []).length) datasetChanged(job.out) }, [job && (job.results || []).length])   // eslint-disable-line react-hooks/exhaustive-deps
  const running = !!job && (job.status === 'queued' || job.status === 'running')
  const why = NOT_YET[field] || (!models.length ? 'Serve a model above, or use one a job of yours serves, to start runs.'
    : !harness ? 'Pick a harness above.' : !chosenSet ? 'Choose a dataset for the runs.' : !picked.length ? 'Pick at least one task.' : !out ? 'Name where the runs go.' : running ? 'Runs are going.' : '')

  async function start() {
    setErr('')
    try {
      const body = { out, models: [chosen], harnesses: [harness.harness_id], harness_inline: { [harness.harness_id]: harness.harness }, tasks: picked, repeats: rep, parallel: 1 }
      setPosted(await api('/jobs', { method: 'POST', body }))
    } catch (e) { setErr(errText(e)) }
  }

  return (
    <section className="rg-mh-sec rg-mh-run" data-el="mh-run" aria-label="Runs">
      {models.length > 1 && <div role="radiogroup" aria-label="Model for the runs" className="rg-mh-list">{models.map((m) => (
        <label key={m} className="rg-mh-opt"><input type="radio" name="mh-model" checked={m === chosen} onChange={() => setModel(m)} /><span className="rg-mono">{m}</span></label>))}</div>}
      <dl className="rg-mh-sum">
        <div><dt>Machine</dt><dd>{where}</dd></div>
        <div><dt>Model</dt><dd className="rg-mono">{chosen ? chosen.split('/').slice(1).join('/') : '—'}</dd></div>
        <div><dt>Harness</dt><dd>{field === 'browser' ? 'AgentLab GenericAgent' : harness ? harness.label : '—'}</dd></div>
        <div><dt>Cost</dt><dd>$0, no key</dd></div>
      </dl>
      {field === 'browser' ? <BrowserRun model={chosen} host={host} /> : <>
      <h4 className="rg-mh-sub">Which dataset?</h4>
      <DatasetChoice tasks={every} value={chosenSet} disabled={running} onChange={(id) => { setFrom(id); setTasks(null); setChoosing(false) }} />
      {chosenSet && <div className="rg-mh-runsof" data-el="mh-tasks">
        <span className="rg-small" data-el="mh-tasks-count">{picked.length === all.length ? `All ${fmt.plural(all.length, 'task')} will run` : `${fmt.int(picked.length)} of ${fmt.plural(all.length, 'task')} will run`}</span>
        <button type="button" className="rg-tlink" aria-expanded={choosing} disabled={running} onClick={() => setChoosing(!choosing)}>{choosing ? 'Done' : 'Choose tasks'}</button>
        {choosing && <>
          {chosenSet === LAB && <div className="rg-row rg-wrap rg-mh-suites" role="group" aria-label="Select a task set">{SUITES.map(([su, label]) => {
            const ids = all.filter((t) => su === 'full' || (t.suite || 'core') === su).map((t) => t.id)
            if (!ids.length) return null
            const cur = ids.length === picked.length && ids.every((id) => picked.includes(id))
            return <button key={su} type="button" className="rg-btn sm" aria-pressed={cur} disabled={running} onClick={() => setTasks(ids)}>{label} · {fmt.int(ids.length)}</button>
          })}</div>}
          <ul className="rg-mh-tasklist" aria-label="Tasks">{all.map((t) => (
            <li key={t.id}><label className="rg-mh-task">
              <input type="checkbox" checked={picked.includes(t.id)} disabled={running} onChange={() => setTasks(toggle(picked, t.id))} />
              <span className="rg-mono">{t.id}</span>{t.title && <span className="rg-small rg-dim">{t.title}</span>}
            </label></li>))}</ul>
        </>}
      </div>}
      <div className="rg-row rg-wrap rg-mh-acts">
        <NumberField label="Repeats" value={rep} min={REPEATS[0]} max={REPEATS[1]} onChange={setRep} disabled={running} />
        <label className="rg-fld">Output name
          <input className="rg-inp rg-mono rg-mh-out" aria-label="Output name" value={out} disabled={running}
            onChange={(e) => { setEdited(true); setOut(cleanOut(e.target.value)) }} /></label>
      </div>
      <button type="button" className="rg-btn pri rg-mh-start" disabled={!!why} onClick={start}>Start</button>
      {why && !running && <p className="rg-small rg-dim" data-el="mh-run-why">{why}</p>}
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      {job && <>
        <p className="rg-small">{fmt.int((job.results || []).length)} of {fmt.plural(job.total || 0, 'run')} written to <span className="rg-mono">data/runs/{job.out}</span>, one at a time.</p>
        <LiveRows job={job} />
        {(job.results || []).length > 0 && <button type="button" className="rg-btn" onClick={() => openTab(makeSpec('new', 'name', job.out, 'record'))}>Name the workspace</button>}
      </>}
      </>}
    </section>
  )
}
