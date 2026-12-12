/* Rig · machine/TaskSource.jsx — "Tasks from" on a machine's run panel: the lab's own tasks, each set brought in
   beside them, and Add tasks…: a function benchmark of Hugging Face (its rows become tasks) or a zip of task folders
   (tasks/AUTHORING.md). The sets are read off the task list every page already has; the server is asked only when Add
   tasks… is opened. Recorded runs of the Hub are not tasks: those open as a workspace (New workspace › Hugging Face). */
import { useState } from 'react'
import { api, tokenHeaders } from '../../api'
import { useRig } from '../context'
import { useApi, refresh, fmt } from '../data'
import { makeSpec } from '../route'
import { NumberField } from '../NumberField'

export const LAB = 'lab'
const HOW_MANY = [1, 100]
const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')
/** The sets a task list holds, the lab's first: [{ id, label, n }]. */
export function setsOf(tasks) {
  const n = {}
  for (const t of tasks) n[t.set || LAB] = (n[t.set || LAB] || 0) + 1
  const others = Object.keys(n).filter((id) => id !== LAB).sort()
  return [{ id: LAB, label: 'Lab tasks', n: n[LAB] || 0 }, ...others.map((id) => ({ id, label: id, n: n[id] }))]
}
/** A set's name from a file's: lower case, the rest as underscores. */
export const nameFrom = (file) => String(file || '').replace(/\.zip$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)

async function base64Of(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function AddTasks({ onAdded, onClose }) {
  const { openTab } = useRig()
  const info = useApi('/task-sets')
  const [many, setMany] = useState(20)
  const [file, setFile] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [trusted, setTrusted] = useState(false)
  const hub = (info.data && info.data.hub) || []
  const maxZip = (info.data && info.data.max_zip) || 0
  const run = async (what, call) => {
    setBusy(what); setErr('')
    try { const made = await call(); refresh('/overview'); refresh('/task-sets'); onAdded(made.id) } catch (e) { setErr(errText(e)) }
    setBusy('')
  }
  const tooBig = !!(file && maxZip && file.size > maxZip)
  return (
    <div className="rg-mh-addtasks" data-el="mh-tasks-add">
      <label className="rg-mh-trust"><input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
        <span>A task's tests are code that runs on this computer when a run is graded. I trust the tasks I am bringing in.</span></label>
      <div className="rg-mh-addway">
        <h5 className="rg-mh-addh">From Hugging Face</h5>
        {hub.map((h) => (
          <div key={h.dataset} className="rg-mh-addrow">
            <span><b>{h.label}</b> <span className="rg-mono rg-small rg-dim">{h.dataset}</span></span>
            {h.have ? <span className="rg-small rg-dim">already here, as {h.set}</span> : <>
              <NumberField label="How many tasks" value={many} min={HOW_MANY[0]} max={HOW_MANY[1]} onChange={setMany} disabled={!!busy} />
              <button type="button" className="rg-btn" aria-label={`Import ${h.label}`} disabled={!!busy || !trusted} onClick={() => run(h.dataset, () => api('/task-sets/hub', { method: 'POST', headers: tokenHeaders(), body: { dataset: h.dataset, limit: many, trusted: true } }))}>
                {busy === h.dataset ? 'Importing…' : 'Import'}</button></>}
          </div>))}
        <p className="rg-small rg-dim">Each row is a function to write, with the dataset's own check as its hidden test.</p>
        <p className="rg-small rg-dim">Most other Hub datasets hold recorded runs to analyse, not tasks to run.</p>
        <div><button type="button" className="rg-tlink" onClick={() => openTab(makeSpec('new', 'hf'))}>Search recorded runs in New workspace › Hugging Face</button></div>
      </div>
      <div className="rg-mh-addway">
        <h5 className="rg-mh-addh">From a zip of task folders</h5>
        <div className="rg-mh-addrow">
          <label className="rg-fld">Zip of task folders
            <input type="file" accept=".zip,application/zip" aria-label="Zip of task folders" disabled={!!busy}
              onChange={(e) => { const f = e.target.files && e.target.files[0]; setFile(f || null); if (f) setName(nameFrom(f.name)); setErr('') }} /></label>
          <label className="rg-fld">Name for these tasks
            <input className="rg-inp rg-mono" aria-label="Name for these tasks" value={name} disabled={!!busy} onChange={(e) => setName(nameFrom(e.target.value) || e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))} /></label>
          <button type="button" className="rg-btn" aria-label="Import the zip" disabled={!file || !name || !!busy || tooBig || !trusted}
            onClick={() => run('zip', async () => api('/task-sets/import', { method: 'POST', headers: tokenHeaders(), body: { name, zip_b64: await base64Of(file), filename: file.name, trusted: true } }))}>
            {busy === 'zip' ? 'Importing…' : 'Import'}</button>
        </div>
        {tooBig && <p className="rg-new-warn" role="alert">This zip is {fmt.int(Math.round(file.size / 1000))} KB; the most one import takes is {fmt.int(Math.round(maxZip / 1000))} KB.</p>}
        <p className="rg-small rg-dim">Each folder is one task: <span className="rg-mono">task.json</span>, <span className="rg-mono">issue.md</span>, <span className="rg-mono">repo/</span> with its visible tests, and <span className="rg-mono">hidden_tests/</span> (the layout of <span className="rg-mono">tasks/AUTHORING.md</span>). Every folder is checked before any is kept.</p>
      </div>
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      <div><button type="button" className="rg-btn ghost sm" onClick={onClose}>Close</button></div>
    </div>
  )
}

/** The row that says where the tasks come from, and the box that brings more in. */
export function TasksFrom({ tasks, value, onChange, disabled }) {
  const [adding, setAdding] = useState(false)
  const sets = setsOf(tasks)
  return (
    <div className="rg-mh-from" data-el="mh-tasks-from">
      <div className="rg-row rg-wrap rg-mh-sets" role="group" aria-label="Tasks from">
        {sets.map((s) => <button key={s.id} type="button" className="rg-btn" aria-pressed={s.id === value} disabled={disabled} onClick={() => onChange(s.id)}>{s.label} · {fmt.int(s.n)}</button>)}
        <button type="button" className="rg-btn ghost" aria-expanded={adding} disabled={disabled} onClick={() => setAdding(!adding)}>Add tasks…</button>
      </div>
      {adding && <AddTasks onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); onChange(id) }} />}
    </div>
  )
}
