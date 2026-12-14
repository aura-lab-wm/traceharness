/* Rig · machine/TaskSource.jsx — "Which dataset?" on a machine's run panel. Nothing is listed task by task until a
   dataset is chosen: bring one in from Hugging Face (a search; a dataset of function tasks comes in, one of recorded
   runs says so and points to New workspace), from this computer (a folder or a zip of task folders), or from a machine
   over SSH (a folder there), or use one already here, the lab's sample tasks among them. The choice is kept in this
   browser. A dataset's tests are code that runs on this computer when a run is graded: nothing comes in untrusted. */
import { useState } from 'react'
import { api, tokenHeaders } from '../../api'
import { useRig } from '../context'
import { useApi, refresh, fmt } from '../data'
import { makeSpec } from '../route'
import { NumberField } from '../NumberField'

export const LAB = 'lab'
export const CHOICE_KEY = 'rig.machine.dataset'
const HOW_MANY = [1, 100]
const WAYS = [['hub', 'Hugging Face'], ['here', 'This computer'], ['ssh', 'A machine (SSH)']]
const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')

/** The datasets a task list holds, the lab's last: [{ id, label, n }]. */
export function setsOf(tasks) {
  const n = {}
  for (const t of tasks) n[t.set || LAB] = (n[t.set || LAB] || 0) + 1
  const others = Object.keys(n).filter((id) => id !== LAB).sort()
  return [...others.map((id) => ({ id, label: id, n: n[id] })), ...(n[LAB] ? [{ id: LAB, label: 'TraceHarness sample tasks', n: n[LAB] }] : [])]
}
/** A dataset's name from a file's, a folder's or a Hub id's: lower case, the rest as underscores. */
export const nameFrom = (s) => String(s || '').replace(/\.zip$/i, '').split(/[/\\:]/).filter(Boolean).pop()?.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || ''
export const keptChoice = () => { try { return localStorage.getItem(CHOICE_KEY) } catch { return null } }
const keepChoice = (id) => { try { if (id) localStorage.setItem(CHOICE_KEY, id); else localStorage.removeItem(CHOICE_KEY) } catch { /* not kept */ } }

async function base64Of(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function HubWay({ run, busy, trusted }) {
  const { openTab } = useRig()
  const info = useApi('/task-sets')
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  const [checked, setChecked] = useState({})
  const [many, setMany] = useState(20)
  const [err, setErr] = useState('')
  const search = async (text) => {
    setErr(''); setFound(null)
    try { setFound((await api(`/task-sets/hub/search?q=${encodeURIComponent(text)}`)).datasets || []) } catch (e) { setErr(errText(e)) }
  }
  const check = async (id) => {
    setChecked((c) => ({ ...c, [id]: { busy: true } }))
    try { const c = await api(`/task-sets/hub/check?dataset=${encodeURIComponent(id)}`); setChecked((x) => ({ ...x, [id]: c })) } catch (e) { setChecked((x) => ({ ...x, [id]: { error: errText(e) } })) }
  }
  const suggested = ((info.data && info.data.hub) || []).map((h) => h.dataset)
  const list = found || suggested.map((id) => ({ id }))
  return (
    <div className="rg-mh-way" data-el="mh-way-hub">
      <form className="rg-mh-addrow" onSubmit={(e) => { e.preventDefault(); if (q.trim()) search(q.trim()) }}>
        <label className="rg-fld rg-grow">Search Hugging Face
          <input className="rg-inp" aria-label="Search Hugging Face" value={q} placeholder="humaneval" onChange={(e) => setQ(e.target.value)} /></label>
        <button type="submit" className="rg-btn" disabled={!q.trim()}>Search</button>
      </form>
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
      {found && !found.length && <p className="rg-small rg-dim">Nothing on the Hub matches that.</p>}
      {!found && suggested.length > 0 && <p className="rg-small rg-dim">Suggested:</p>}
      <ul className="rg-mh-hubs">{list.map((d) => {
        const c = checked[d.id]
        return (
          <li key={d.id} data-el="mh-hub-row">
            <span className="rg-mono rg-break">{d.id}</span>
            <span className="rg-small rg-dim">{d.downloads != null ? `${fmt.int(d.downloads)} downloads` : ''}</span>
            {!c ? <button type="button" className="rg-btn sm" aria-label={`Check ${d.id}`} onClick={() => check(d.id)}>Check</button>
              : c.busy ? <span className="rg-small rg-dim">Checking…</span>
                : c.error ? <span className="rg-small rg-red">{c.error}</span>
                  : c.runnable ? <span className="rg-mh-hubok">
                    <span className="rg-small">{c.rows != null ? `${fmt.int(c.rows)} tasks` : 'tasks'} to run</span>
                    {!c.suggested && <span className="rg-small rg-mh-warn" data-el="mh-hub-unvetted">Not one of the suggested benchmarks: read its check before you import it.</span>}
                    {c.code && <details className="rg-mh-hubcode" data-el="mh-hub-code" open={!c.suggested}>
                      <summary className="rg-small">The code that runs on this computer at grading{c.code_of ? ` (${c.code_of})` : ''}</summary>
                      <pre className="rg-pre rg-mono">{c.code}</pre></details>}
                    <NumberField label="How many" value={many} min={HOW_MANY[0]} max={HOW_MANY[1]} onChange={setMany} disabled={!!busy} />
                    <button type="button" className="rg-btn" aria-label={`Import ${d.id}`} disabled={!!busy || !trusted}
                      onClick={() => run(d.id, () => api('/task-sets/hub', { method: 'POST', headers: tokenHeaders(), body: { dataset: d.id, limit: many, trusted: true } }))}>
                      {busy === d.id ? 'Importing…' : 'Import'}</button></span>
                    : <span className="rg-small rg-dim" data-el="mh-hub-no">{c.why} <button type="button" className="rg-tlink" onClick={() => openTab(makeSpec('new', 'hf'))}>Open it as a workspace</button></span>}
          </li>)
      })}</ul>
    </div>
  )
}

function HereWay({ run, busy, trusted, max }) {
  const [path, setPath] = useState('')
  const [file, setFile] = useState(null)
  const [name, setName] = useState('')
  const tooBig = !!(file && max && file.size > max)
  return (
    <div className="rg-mh-way" data-el="mh-way-here">
      <div className="rg-mh-addrow">
        <label className="rg-fld rg-grow">A folder of task folders on this computer
          <input className="rg-inp rg-mono" aria-label="Folder on this computer" value={path} placeholder="~/my-tasks" onChange={(e) => { setPath(e.target.value); setName(nameFrom(e.target.value)) }} /></label>
        <button type="button" className="rg-btn" aria-label="Import the folder" disabled={!path.trim() || !name || !!busy || !trusted}
          onClick={() => run('folder', () => api('/task-sets/folder', { method: 'POST', headers: tokenHeaders(), body: { name, path: path.trim(), trusted: true } }))}>Import</button>
      </div>
      <div className="rg-mh-addrow">
        <label className="rg-fld">Or a zip of them
          <input type="file" accept=".zip,application/zip" aria-label="Zip of task folders" disabled={!!busy}
            onChange={(e) => { const f = e.target.files && e.target.files[0]; setFile(f || null); if (f) setName(nameFrom(f.name)) }} /></label>
        <button type="button" className="rg-btn" aria-label="Import the zip" disabled={!file || !name || !!busy || tooBig || !trusted}
          onClick={() => run('zip', async () => api('/task-sets/import', { method: 'POST', headers: tokenHeaders(), body: { name, zip_b64: await base64Of(file), filename: file.name, trusted: true } }))}>Import</button>
      </div>
      <label className="rg-fld">Name for this dataset
        <input className="rg-inp rg-mono" aria-label="Name for these tasks" value={name} onChange={(e) => setName(nameFrom(e.target.value) || '')} /></label>
      {tooBig && <p className="rg-new-warn" role="alert">This zip is {fmt.int(Math.round(file.size / 1000))} KB; the most one import takes is {fmt.int(Math.round(max / 1000))} KB.</p>}
      <p className="rg-small rg-dim">Each task is a folder with <span className="rg-mono">task.json</span>, <span className="rg-mono">issue.md</span>, <span className="rg-mono">repo/</span> with its visible tests, and <span className="rg-mono">hidden_tests/</span> (<span className="rg-mono">tasks/AUTHORING.md</span>). Every folder is checked before any is kept.</p>
    </div>
  )
}

function SshWay({ run, busy, trusted }) {
  const hosts = useApi('/remote/hosts')
  const aliases = (hosts.data && hosts.data.aliases) || []
  const [host, setHost] = useState('')
  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const h = host || aliases[0] || ''
  return (
    <div className="rg-mh-way" data-el="mh-way-ssh">
      <div className="rg-mh-addrow">
        <label className="rg-fld">Machine
          <select className="rg-selc" aria-label="Machine" value={h} onChange={(e) => setHost(e.target.value)}>
            {aliases.map((a) => <option key={a} value={a}>{a}</option>)}
          </select></label>
        <label className="rg-fld rg-grow">Folder of task folders there
          <input className="rg-inp rg-mono" aria-label="Folder on that machine" value={folder} placeholder="/scratch/you/tasks" onChange={(e) => { setFolder(e.target.value); setName(nameFrom(e.target.value)) }} /></label>
      </div>
      <div className="rg-mh-addrow">
        <label className="rg-fld">Name for this dataset
          <input className="rg-inp rg-mono" aria-label="Name for these tasks" value={name} onChange={(e) => setName(nameFrom(e.target.value) || '')} /></label>
        <button type="button" className="rg-btn" aria-label="Import from the machine" disabled={!h || !folder.trim() || !name || !!busy || !trusted}
          onClick={() => run('ssh', () => api('/task-sets/remote', { method: 'POST', headers: tokenHeaders(), body: { name, host: h, folder: folder.trim(), trusted: true } }))}>
          {busy === 'ssh' ? 'Copying…' : 'Import'}</button>
      </div>
      <p className="rg-small rg-dim">The folder is packed on {h || 'the machine'} over your own SSH and checked here, as a zip would be.</p>
    </div>
  )
}

/** Bring a dataset in: three ways, one trust tick for all of them. */
function BringIn({ onAdded }) {
  const info = useApi('/task-sets')
  const [way, setWay] = useState(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [trusted, setTrusted] = useState(false)
  const run = async (what, call) => {
    setBusy(what); setErr('')
    try { const made = await call(); refresh('/overview'); refresh('/task-sets'); onAdded(made.id) } catch (e) { setErr(errText(e)) }
    setBusy('')
  }
  return (
    <div className="rg-mh-bring" data-el="mh-tasks-add">
      <div className="rg-row rg-wrap rg-mh-sets" role="group" aria-label="Bring a dataset in from">
        {WAYS.map(([id, label]) => <button key={id} type="button" className="rg-btn" aria-pressed={way === id} onClick={() => setWay(way === id ? null : id)}>{label}</button>)}
      </div>
      {way && <>
        <label className="rg-mh-trust"><input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
          <span>A dataset's tests are code that runs on this computer when a run is graded. I trust the one I am bringing in.</span></label>
        {way === 'hub' && <HubWay run={run} busy={busy} trusted={trusted} />}
        {way === 'here' && <HereWay run={run} busy={busy} trusted={trusted} max={info.data && info.data.max_zip} />}
        {way === 'ssh' && <SshWay run={run} busy={busy} trusted={trusted} />}
      </>}
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
    </div>
  )
}

/** Which dataset the runs use: chosen ones show as one line with Change; otherwise the ways in and the ones here. */
export function DatasetChoice({ tasks, value, onChange, disabled }) {
  const sets = setsOf(tasks)
  const cur = sets.find((s) => s.id === value)
  const pick = (id) => { keepChoice(id); onChange(id) }
  if (cur) {
    return (
      <div className="rg-mh-dataset on" data-el="mh-tasks-from">
        <span><b>{cur.label}</b> <span className="rg-small rg-dim">· {fmt.plural(cur.n, 'task')}</span></span>
        <button type="button" className="rg-btn ghost sm" disabled={disabled} onClick={() => pick(null)}>Change</button>
      </div>
    )
  }
  return (
    <div className="rg-mh-dataset" data-el="mh-tasks-from">
      <p className="rg-small rg-dim">Bring one in, or use one already here.</p>
      <BringIn onAdded={pick} />
      {sets.length > 0 && <>
        <h5 className="rg-mh-addh">Already here</h5>
        <ul className="rg-mh-here">{sets.map((s) => (
          <li key={s.id}><button type="button" className="rg-mh-hereb" aria-label={`Use ${s.label}`} disabled={disabled} onClick={() => pick(s.id)}>
            <b>{s.label}</b><span className="rg-small rg-dim">{fmt.plural(s.n, 'task')}</span></button></li>))}</ul>
      </>}
    </div>
  )
}
