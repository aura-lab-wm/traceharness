/* Rig · views/new/HfPreview.jsx — one Hugging Face dataset before anything is saved (GET /api/hf/inspect): rows,
   size, licence and whether it may be shared, files by type, the format TraceHarness reads it as and what that
   loses, what this computer lacks, the columns and first rows. Then "Rows to use" and two actions: Download (a
   copy on this computer) and Load into workspace (downloads first when there is no copy, then loads; resumable).
   A finished load moves the flow to step 2. Every value from the Hub is shown as text. */
import { useEffect, useRef, useState } from 'react'
import { useTabState } from '../../context'
import { useApi, invalidate, fmt } from '../../data'
import { Loading, Note, CopyCmd, Icon, Tag, Seg } from '../../ui'
import { NumberField } from '../../NumberField'
import { ImportForm } from '../../HuggingFaceSource'
import { FLOW, bytesText, jobWords, jobPct, licenceWords, loadLimit } from './flow'
import { inspectPath } from '../../../hf-api'
import { useHfJobs, startDownload, startLoad, cancelJob, startedHere, handled } from './hfJobs'

const errText = (e) => String((e && e.message) || e || 'unknown error')
const cell = (v) => { const s = typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v); return s.length > 140 ? s.slice(0, 140) + '…' : s }
const SHOWN_COLS = 6
const ROWS = [['all', 'All rows'], ['first', 'The first N'], ['sample', 'A random sample']]

function Facts({ d }) {
  const r = d.rows || {}
  const by = Object.entries((d.files && d.files.by_type) || {}).filter(([k]) => k !== 'doc')
  return (
    <dl className="rg-new-facts" data-el="hf-facts">
      <div><dt>Rows</dt><dd>{r.available && r.total != null ? fmt.int(r.total) : 'not stated'}</dd>{r.splits && <small>{r.config} · {r.split}</small>}</div>
      <div><dt>Size</dt><dd>{bytesText(d.files && d.files.total_bytes)}</dd><small>{fmt.plural((d.files && d.files.n_files) || 0, 'file')}{by.length ? `: ${by.map(([k, v]) => `${v.files} ${k}`).join(', ')}` : ''}</small></div>
      <div><dt>Licence</dt><dd className="rg-mono">{d.license || 'not stated'}</dd><small data-el="hf-licence-words">{licenceWords(d.license, d.redistributable)}</small></div>
      <div><dt>Revision</dt><dd className="rg-mono">{String(d.revision || '').slice(0, 10)}</dd><small>{d.local && d.local.complete ? 'a copy is on this computer' : 'not on this computer yet'}</small></div>
    </dl>
  )
}

/** Read it as: the detected format, or another of the adapters (a tree of session files the row viewer misreads). */
function Override({ d, value, onChange }) {
  const a = useApi('/hf/adapters')
  const list = (a.data && a.data.adapters) || []
  return (
    <label className="rg-new-override">Read it as
      <select className="rg-selc" data-el="hf-adapter" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{d.detected ? `as detected: ${d.detected.title}` : 'nothing detected'}</option>
        {list.filter((x) => !d.detected || x.adapter !== d.detected.adapter).map((x) => <option key={x.adapter} value={x.adapter}>{x.title} ({x.adapter} · {x.kind})</option>)}
      </select>
    </label>
  )
}

const ROLES = [['steps', 'Steps or messages', true], ['task', 'Task id'], ['run', 'Run id'], ['outcome', 'Outcome (pass or fail)']]

/** Columns named differently from the row formats: which column holds the steps, the task, the run, the outcome.
 *  The format is then judged on those columns, and a load or a sample reads them. */
function ColumnMap({ d, value, onChange, rereading }) {
  const cols = ((d.rows && d.rows.columns) || []).map((c) => c.name)
  if (!cols.length) return null
  const set = (k, v) => { const next = { ...value }; if (v) next[k] = v; else delete next[k]; onChange(next) }
  const on = Object.entries(value)
  return (
    <details className="rg-about rg-new-colmap" data-el="hf-colmap" open={!d.detected || !!value.steps || undefined}>
      <summary>Columns named differently? Map them</summary>
      <p className="rg-small rg-dim">Say which column holds what; the format is then read from those columns. Any table of runs works once its steps column is named.</p>
      <div className="rg-new-colmap-grid">{ROLES.map(([k, label, req]) => (
        <label key={k} className="rg-fld">{label}{req ? '' : ' (optional)'}
          <select className="rg-selc" data-el={`hf-col-${k}`} value={value[k] || ''} onChange={(e) => set(k, e.target.value)}>
            <option value="">{req ? 'choose a column' : 'none'}</option>
            {cols.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>))}</div>
      {rereading && <p className="rg-small rg-dim" role="status" data-el="hf-colmap-reading">Reading the table with this map…</p>}
      {on.length > 0 && <p className="rg-small" data-el="hf-colmap-on">Read with {on.map(([k, v]) => `${k} = ${v}`).join(', ')}. <button type="button" className="rg-tlink" onClick={() => onChange({})}>Clear the map</button></p>}
    </details>
  )
}

/** The row viewer's format, when the files are not one this console reads: the random sample reads those rows. */
function ViewerRows({ v }) {
  if (!v || !v.sample || !v.sample.readable) return null
  return <p className="rg-small" data-el="hf-viewer">The Hub's row viewer shows them as <b>{v.title}</b> rows, which this console reads: Rows to use › A random sample reads those rows instead of the files.</p>
}

function ReadAs({ d, override, colmap }) {
  const det = d.detected
  if (!det) return <div className="rg-new-warn" role="alert" data-el="hf-refused"><b>TraceHarness cannot read this dataset's files.</b> {d.refused} <ViewerRows v={d.viewer} />{override}{colmap}</div>
  const s = det.sample
  return (
    <div className="rg-new-readas" data-el="hf-detected">
      <p>TraceHarness reads it as <b>{det.title}</b> <span className="rg-mono rg-small">({det.adapter} · {det.cluster})</span>: {det.cluster === 'local'
        ? 'one of the session importers reads the downloaded files, each session one run (how many shows after the load; Rows to use does not cut it)'
        : det.kind === 'files' ? `${fmt.plural(det.units || 0, 'file')}, each one run` : 'each row is one run'}.
        {s && s.readable && <> The first row reads as {fmt.plural(s.steps || 0, 'step')} with {fmt.plural(s.tool_calls || 0, 'tool call')}{s.model ? `, model ${s.model}` : ''}; its outcome is {s.outcome_known ? 'recorded' : 'unknown'}.</>}
        {s && !s.readable && <> The first row could not be read: {s.reason}.</>}</p>
      {det.sampled && <p className="rg-small rg-dim" data-el="hf-sampled">Judged from the files themselves: {det.sampled.read} of the {fmt.plural(det.sampled.of, 'file')} sampled read this way{det.sampled.read < det.sampled.of ? '; a file that does not is skipped, with its reason, when loading' : ''}.</p>}
      {det.lost && det.lost.length > 0 && <details className="rg-about" data-el="hf-lost"><summary>What this format loses ({det.lost.length})</summary>
        <ul className="rg-new-ul">{det.lost.map((x) => <li key={x}>{x}</li>)}</ul>
        {s && s.unknown_fields && s.unknown_fields.length > 0 && <p className="rg-small">Unknown in each run, never shown as 0: <span className="rg-mono">{s.unknown_fields.join(', ')}</span>.</p>}
      </details>}
      {override}
      {colmap}
    </div>
  )
}

function Needs({ d }) {
  if (!(d.needs || []).length && !d.license_note) return null
  return (
    <div className="rg-new-needs" data-el="hf-needs">
      {(d.needs || []).map((n) => {
        const cmd = (String(n).match(/pip install [\w.[\]=<>-]+/) || [])[0]
        return <div key={n}><p><b>This computer lacks something:</b> {n}</p>{cmd && <CopyCmd cmd={cmd} label="Install it, then look again" />}</div>
      })}
      {d.license_note && <p className="rg-small" data-el="hf-licence-note">{d.license_note}</p>}
    </div>
  )
}

function FirstRows({ d }) {
  const r = d.rows || {}
  if (!r.available) return <p className="rg-small rg-dim" data-el="hf-no-rows">The Hub shows no rows for it ({r.reason || 'no row viewer'}). The files above are what a download saves.</p>
  const cols = (r.columns || []).map((c) => c.name)
  const shown = cols.slice(0, SHOWN_COLS)
  const rows = (r.first_rows || []).slice(0, 3)
  return (
    <div className="rg-new-rows" data-el="hf-first-rows">
      <div className="rg-new-rows-h"><b>First rows</b><span className="rg-small rg-dim">{fmt.plural(cols.length, 'column')}</span></div>
      <div className="rg-new-cols" data-el="hf-columns">{(r.columns || []).map((c) => <span key={c.name} className="rg-mono" data-col={c.name}>{c.name} <em>{c.type}</em></span>)}</div>
      {rows.length > 0 && <table className="rg-tbl rg-new-sample">
        <thead><tr><th>Row</th>{shown.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}><td>{i + 1}</td>{shown.map((c) => <td key={c} data-l={c} className="rg-mono">{cell(row[c])}</td>)}</tr>)}</tbody>
      </table>}
      {cols.length > SHOWN_COLS && <p className="rg-small rg-mute">The other {cols.length - SHOWN_COLS} columns are listed above; cells are cut to 140 characters.</p>}
    </div>
  )
}

function Job({ job, what, onCancel, children }) {
  if (!job) return null
  const pct = jobPct(job)
  return (
    <div className="rg-new-job" data-el={`hf-job-${job.kind}`} data-status={job.status} role="status">
      <p><b>{what}</b> {job.status === 'running' ? jobWords(job) : job.status === 'done' ? 'finished.' : job.status === 'cancelled' ? 'cancelled.' : 'stopped.'}</p>
      {job.status === 'running' && <div className="rg-new-bar" aria-hidden="true"><i style={{ transform: `scaleX(${(pct == null ? 4 : pct) / 100})` }} /></div>}
      {job.status === 'running' && <button type="button" className="rg-btn" data-el={`hf-cancel-${job.kind}`} onClick={() => onCancel(job.id)}>Cancel</button>}
      {job.error && <p className={job.status === 'error' ? 'rg-new-warn' : 'rg-small rg-dim'}>{job.error}{job.kind === 'load' && /not a shape|not rows or session logs/.test(job.error) ? ' The files may be in another format: choose one under Read it as, then load again.' : ''}</p>}
      {children}
    </div>
  )
}

export function HfPreview({ id, catalogEntry, onLoaded }) {
  const [columns, setColumns] = useTabState(FLOW, `hf.columns:${id}`, {})
  const p = useApi(inspectPath(id, columns))
  const jobs = useHfJobs(id)
  const [rows, setRows] = useTabState(FLOW, 'hf.rows', 'all')
  // the first-N count of a load; the random sample's own count is the import form's hf.n
  const [n, setN] = useTabState(FLOW, 'hf.first', 500)
  const [folder, setFolder] = useTabState(FLOW, `hf.folder:${id}`, '')
  const [chain, setChain] = useTabState(FLOW, 'hf.chain', null)
  const [adapter, setAdapter] = useTabState(FLOW, `hf.adapter:${id}`, '')
  const [msg, setMsg] = useState('')
  // one Hub read at a time on the server: a busy answer is asked again shortly
  const busy = p.error && p.error.status === 429
  useEffect(() => { if (!busy) return undefined; const t = setTimeout(p.reload, 1500); return () => clearTimeout(t) }, [busy]) // eslint-disable-line react-hooks/exhaustive-deps
  // a new column map reads the preview again: the last answer stays on screen meanwhile, so the map stays usable
  const last = useRef(null)
  if (p.data) last.current = p.data
  const d = p.data || (last.current && last.current.dataset === id ? last.current : null)
  const rereading = !p.data && !!d
  const dl = jobs.download, ld = jobs.load
  const limit = loadLimit(rows, n)
  const name = folder.trim() || (d && d.default_name) || ''
  const load = async () => {
    setMsg('')
    try { await startLoad({ dataset: id, name, limit, adapter, columns }); jobs.reload() } catch (e) { setMsg(errText(e)) }
  }
  // the side list's copies on this computer (the preview itself counts a finished download as a copy)
  useEffect(() => { if (dl && dl.status === 'done') invalidate('/hf/downloads') }, [dl && dl.id, dl && dl.status]) // eslint-disable-line react-hooks/exhaustive-deps
  // a Load pressed without a copy downloads first, then loads
  useEffect(() => {
    if (!dl || dl.status !== 'done' || !chain || chain.dataset !== id || handled.has(dl.id)) return
    handled.add(dl.id); setChain(null); load()
  }, [dl && dl.id, dl && dl.status]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ld || ld.status !== 'done' || !startedHere.has(ld.id) || handled.has(ld.id) || !ld.result) return
    handled.add(ld.id); invalidate('/overview'); invalidate('/hf/inspect'); onLoaded(ld.result)
  }, [ld && ld.id, ld && ld.status]) // eslint-disable-line react-hooks/exhaustive-deps
  if (p.error && !busy) return <div className="rg-new-warn" role="alert" data-el="hf-preview-error"><b>The preview did not load.</b> {errText(p.error)} <button type="button" className="rg-tlink" onClick={p.reload}>Try again</button></div>
  if (!d) return <Loading label={`Reading ${id} from the Hub…`} />
  // a download that finished here is a copy, before the preview is read again
  const copied = !!(d.local && d.local.complete) || !!(dl && dl.status === 'done')
  const running = jobs.running
  const download = async (replace = false) => {
    setMsg('')
    try { await startDownload({ dataset: id, confirmBytes: d.files && d.files.total_bytes, replace }); jobs.reload() } catch (e) { setMsg(errText(e)) }
  }
  const loadIntoWorkspace = () => { if (copied) load(); else { setChain({ dataset: id }); download() } }
  const viewerRows = !!(d.viewer && d.viewer.sample && d.viewer.sample.readable)
  // nothing reads the files: no line under Rows to use may promise what a load would read
  const blocked = !d.detected && !adapter
  const why = blocked ? (viewerRows ? 'The files are not a format this console reads: choose Rows to use › A random sample, or a format under Read it as' : 'Nothing this console reads was detected: choose a format under Read it as')
    : running ? 'A download or load of it is running' : ''
  const downloadCol = (
    <div className="rg-new-actcol">
      <button type="button" className="rg-btn" data-el="hf-download" disabled={running} onClick={() => download(false)}><Icon name="down" size={14} />{copied ? 'Download again' : 'Download'}</button>
      <small>Saves a copy on this computer ({bytesText(d.files && d.files.total_bytes)}, in <span className="rg-mono">data/downloads/{d.local && d.local.folder}</span>) with its licence. Load it later.</small>
    </div>
  )
  const rowsWords = rows === 'sample' ? (viewerRows || (d.rows && d.rows.available) ? 'Reads N random rows from the Hub without downloading the files (at most 2,000).' : null)
    : blocked ? null
      : rows === 'all' ? `Every row${d.rows && d.rows.total ? ` (${fmt.int(d.rows.total)})` : ''}: there is no cap, and the load streams one row at a time.`
        : `The first ${fmt.int(limit)} runs, in file order.`
  return (
    <div className="rg-new-preview" data-el="hf-preview" data-dataset={id}>
      <div className="rg-new-pvt">
        <div><h4>{id.split('/')[1]}</h4><span className="rg-mono rg-small rg-dim">{id}</span>{catalogEntry && catalogEntry.summary && <p className="rg-small rg-dim">{catalogEntry.summary}</p>}</div>
        <a href={d.url} target="_blank" rel="noopener noreferrer" className="rg-tlink" data-el="hf-open-hub">Open on Hugging Face <Icon name="ext" size={12} /></a>
      </div>
      <Facts d={d} />
      <ReadAs d={d} override={<Override d={d} value={adapter} onChange={setAdapter} />} colmap={<ColumnMap d={d} value={columns} onChange={setColumns} rereading={rereading} />} />
      <Needs d={d} />
      <FirstRows d={d} />
      <div className="rg-new-act" data-el="hf-actions">
        <fieldset className="rg-new-rowsto">
          <legend>Rows to use</legend>
          <Seg options={ROWS} value={rows} onChange={setRows} label="Rows to use" el="hf-rows" />
          {rows === 'first' && <NumberField label="Rows" min={1} max={10000000} noun="rows" value={n} onChange={setN} />}
          {rowsWords ? <small className="rg-small rg-dim">{rowsWords}</small>
            : <small className="rg-small rg-dim" data-el="hf-rows-blocked">{rows === 'sample' ? 'The Hub shows no rows of it, so there is no sample to read.'
              : `Nothing is loaded from the files until a format is chosen under Read it as${viewerRows ? ', or A random sample reads the rows the Hub shows' : ''}.`}</small>}
        </fieldset>
        {rows === 'sample'
          ? <div className="rg-new-sampler"><ImportForm spec={FLOW} dataset={id} defaults={catalogEntry && catalogEntry.hf_adapter ? catalogEntry.hf_import : null}
            download={downloadCol} blocked={!(d.rows && d.rows.available) ? 'The Hub shows no rows of this dataset to sample' : running ? 'A download or load of it is running' : ''}
            columns={columns} onUse={(dir, facts) => onLoaded({ results_dir: dir, dataset: id, ...facts })} /></div>
          : <>
            {downloadCol}
            <div className="rg-new-actcol">
              <button type="button" className="rg-btn pri" data-el="hf-load" disabled={!!why} data-hint={why || undefined} onClick={loadIntoWorkspace}>Load into workspace</button>
              <small>{copied ? 'Loads from the copy here' : 'Downloads it, then loads'} {limit == null ? 'every row' : `the first ${fmt.int(limit)} rows`}. Next you name the workspace.</small>
            </div>
          </>}
      </div>
      {rows !== 'sample' && <details className="rg-about"><summary>Folder under data/runs</summary>
        <label className="rg-fld">Folder<input className="rg-inp" value={folder} placeholder={d.default_name} spellCheck={false} onChange={(e) => setFolder(e.target.value.replace(/[^A-Za-z0-9._-]/g, ''))} /></label>
        <p className="rg-small rg-dim">Loading again into the same folder continues where the last load stopped; runs already there are never written twice.</p>
      </details>}
      {msg && <div className="rg-new-warn" role="alert" data-el="hf-refused-start"><b>The server refused it.</b> {msg}
        {/replace/i.test(msg) && <> <button type="button" className="rg-tlink" onClick={() => download(true)}>Download the new revision over the copy</button></>}</div>}
      <Job job={dl} what="Download" onCancel={(jid) => cancelJob(jid).then(jobs.reload, (e) => setMsg(errText(e)))}>
        {dl && dl.status === 'done' && dl.result && <p className="rg-small" data-el="hf-saved">Saved {fmt.plural(dl.result.n_files, 'file')} ({bytesText(dl.result.total_bytes)}) in <span className="rg-mono">data/downloads/{dl.result.folder}/files</span>, licence <span className="rg-mono">{dl.result.license || 'not stated'}</span>.</p>}
        {dl && dl.status === 'cancelled' && <p className="rg-small rg-dim">Download again resumes the files already fetched.</p>}
      </Job>
      <Job job={ld} what="Load" onCancel={(jid) => cancelJob(jid).then(jobs.reload, (e) => setMsg(errText(e)))}>
        {ld && ld.status === 'cancelled' && <button type="button" className="rg-btn" data-el="hf-resume" onClick={load}>Load again: continue from there</button>}
        {ld && ld.status === 'done' && ld.result && <p className="rg-small" data-el="hf-loaded">{fmt.plural(ld.result.imported, 'run')} in <span className="rg-mono">data/runs/{ld.result.results_dir}</span>{ld.result.skipped ? `, ${fmt.int(ld.result.skipped)} skipped` : ''}. <button type="button" className="rg-tlink" data-el="hf-continue" onClick={() => onLoaded(ld.result)}>Name the workspace</button></p>}
      </Job>
      {chain && chain.dataset === id && dl && dl.status === 'running' && <Note el="hf-chain"><div>The load starts when the download finishes.</div></Note>}
      {d.files && d.files.unsafe_paths > 0 && <p className="rg-small rg-mute"><Tag tone="amb">{fmt.int(d.files.unsafe_paths)} skipped</Tag> file names that could not be saved safely are left out.</p>}
    </div>
  )
}
