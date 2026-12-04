/* Rig · views/new/NameStep.jsx — step 2: the data that came in, a name (suggested from the data), then step 3:
   create the workspace and open it (ws:<id> with w= in the address). */
import { useState } from 'react'
import { useTabState } from '../../context'
import { useApi, useDatasets, fmt } from '../../data'
import { Loading, ErrorState, Icon } from '../../ui'
import { DatasetBadge } from '../../DatasetBadge'
import { datasetFacts, howOf, kindNote } from '../../datasetInfo'
import { createWorkspace, openWorkspace, useWorkspaces } from '../../workspaces'
import { FLOW, suggestName, freeName, NAME_MAX, capturedCount } from './flow'

const PRIVATE_DIR = 'captured'
const errText = (e) => String((e && e.message) || e || 'unknown error')

/** What the captured store holds (private): its runs, and which agents wrote them. */
function useCaptured(on) {
  const st = useApi(on ? '/capture/status' : null)
  const runs = useApi(on ? '/capture/runs?limit=200' : null)
  const rows = (runs.data && runs.data.rows) || []
  const agents = [...new Set(rows.map((r) => String(r.provider || '').replace(/^capture:/, '')).filter(Boolean))]
  return { st, agents, total: st.data ? capturedCount(st.data, rows) : null }
}

export function NameStep({ dir, onBack, onCreating }) {
  const isPrivate = dir === PRIVATE_DIR
  const ds = useDatasets()
  const cap = useCaptured(isPrivate)
  const list = useWorkspaces()
  const [hf] = useTabState(FLOW, 'hf.pick', '')
  const [loaded] = useTabState(FLOW, 'loaded', null)
  const [typed, setTyped] = useTabState(FLOW, `name:${dir}`, null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const rows = ds.data || []
  const row = rows.find((r) => r.name === dir) || null
  if (!isPrivate && ds.error) return <ErrorState error={ds.error} onRetry={ds.reload} what="The dataset list" />
  if (!isPrivate && !ds.data) return <Loading label="Reading the datasets on this computer…" />
  if (isPrivate && !cap.st.data && !cap.st.error) return <Loading label="Reading your captured sessions (private)…" />
  const missing = isPrivate ? !!cap.st.error : !row
  const suggestion = freeName(suggestName({ dir, row, hf: loaded && loaded.results_dir === dir ? loaded.dataset : (hf && dir.startsWith('hf_') ? hf : null), agents: isPrivate ? cap.agents : null }),
    (list.data || []).map((w) => w.name))
  const name = typed == null ? suggestion : typed
  // the badge the workspace will carry, as every badge says it; a mock or public set says so beside it
  const kind = isPrivate ? 'captured' : howOf(row)
  const note = isPrivate ? null : kindNote(row)
  const facts = isPrivate ? [fmt.plural(cap.total || 0, 'run'), 'private to this computer'] : row ? datasetFacts(row) : []
  const create = async () => {
    setBusy(true); setErr(''); onCreating(true)
    try {
      const doc = await createWorkspace(dir, name)
      await openWorkspace(doc.id)
    } catch (e) {
      setErr(errText(e)); onCreating(false)
    } finally { setBusy(false) }
  }
  return (
    <section className="rg-new-name" aria-labelledby="rg-new-name-h" data-el="new-name">
      <h2 className="sr-only" id="rg-new-name-h">Name it</h2>
      <div className="rg-new-card" data-el="new-name-data">
        <p className="rg-new-what"><DatasetBadge dir={dir} kind={kind} el="new-name-badge" />{note && <span className="rg-kind-note" data-el="new-name-kind-note">{note}</span>}</p>
        {missing
          ? <p className="rg-new-warn" role="alert" data-el="new-name-missing">{isPrivate ? `Your captured sessions could not be read: ${errText(cap.st.error)}` : `No dataset called ${dir} is on this computer. Go back and pick one.`}</p>
          : <p className="rg-small rg-dim" data-el="new-name-facts">{facts.join(' · ')}</p>}
        {loaded && loaded.results_dir === dir && <p className="rg-small rg-dim" data-el="new-name-loaded">
          Loaded from <span className="rg-mono">{loaded.dataset}</span>: {fmt.plural(loaded.imported, 'run')}{loaded.sample ? `, ${loaded.sample}` : ''}{loaded.skipped ? `; ${fmt.plural(loaded.skipped, 'row')} skipped` : ''}{loaded.duplicates ? `, ${fmt.int(loaded.duplicates)} already loaded elsewhere` : ''}.</p>}
        <label className="rg-fld rg-new-namef" htmlFor="rg-new-ws-name">Workspace name
          <input id="rg-new-ws-name" className="rg-inp" data-el="new-workspace-name" value={name} maxLength={NAME_MAX} spellCheck={false}
            onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim() && !missing && !busy) create() }} />
        </label>
        {typed != null && typed !== suggestion && <p className="rg-small rg-mute">Suggested from the data: <button type="button" className="rg-tlink" onClick={() => setTyped(null)}>{suggestion}</button></p>}
        {err && <p className="rg-new-warn" role="alert" data-el="new-name-error">The workspace was not created: {err}</p>}
        <div className="rg-new-acts">
          <button type="button" className="rg-btn" data-el="new-back" onClick={onBack}><Icon name="chevl" size={14} />Back</button>
          <button type="button" className="rg-btn pri" data-el="new-workspace-create" disabled={busy || missing || !name.trim()} onClick={create}>
            {busy ? 'Opening the workspace…' : 'Create and open the workspace'}</button>
        </div>
        <p className="rg-small rg-mute">It is saved on this computer, in the lab folder, and never uploaded.</p>
      </div>
    </section>
  )
}
