/* Rig · WorkspaceBadge.jsx — which data a workspace page reads, said in its header: the workspace in focus, the
   dataset (DatasetBadge: its folder and how the data got here, Recorded, Imported or Captured) and where it came
   from (the runner, a Hugging Face dataset, a file, an agent on this computer). The left list says the same. */
import { useRig, usePane } from './context'
import { parseSpec } from './route'
import { inWorkspace } from './navTree'
import { useActiveWorkspace } from './workspaces'
import { DatasetBadge } from './DatasetBadge'
import { DatasetSwitch } from './DatasetSwitch'
import { datasetName, howOf, kindNote } from './datasetInfo'

const SOURCE_KINDS = ['recorded', 'imported', 'captured']

/** How the data got here: 'recorded' | 'imported' | 'captured', from the overview row, else the workspace's
 *  own record of it, else null. */
export function sourceKindOf(row, ws) {
  if (row) return howOf(row)
  const k = ws && ws.source && ws.source.kind
  return SOURCE_KINDS.includes(k) ? k : null
}
/** Where from, in words: "Hugging Face nebius/SWE-agent-trajectories", "a file (swe-agent adapter)",
 *  "claude_code on this computer", "the TraceHarness runner" (or its mock). null when nothing is known. */
export function sourceWords(kind, origin) {
  const o = origin || {}
  if (kind === 'imported') {
    if (o.via === 'huggingface' || o.dataset) return o.dataset ? `Hugging Face ${o.dataset}` : 'Hugging Face'
    return o.adapter ? `a file (${o.adapter} adapter)` : o.file ? `the file ${o.file}` : 'a file'
  }
  if (kind === 'captured') return o.agent ? `${o.agent} on this computer` : 'sessions on this computer'
  if (kind === 'recorded') return o.mock ? 'the TraceHarness runner (mock agent)' : 'the TraceHarness runner'
  return null
}
const ORIGIN_KEYS = ['via', 'dataset', 'agent', 'adapter', 'file', 'mock']
const originOf = (row, ws) => {
  if (row && row.sourceOrigin) return row.sourceOrigin
  const src = (ws && ws.source) || {}
  return Object.fromEntries(ORIGIN_KEYS.filter((k) => src[k] != null).map((k) => [k, src[k]]))
}
const VERB = { recorded: 'recorded by', imported: 'imported from', captured: 'captured from' }

/** <DatasetLine dir row ws el/> — the dataset as a badge, and where it came from. Its plain name is left out where the
 *  line already says it (`said`: a workspace of the same name); `switcher` makes the badge switch the dataset. */
export function DatasetLine({ dir, row, ws, el = 'dataset-source', said = null, switcher = false }) {
  const kind = sourceKindOf(row, ws)
  const from = sourceWords(kind, originOf(row, ws))
  const name = row ? datasetName(row) : null
  return (
    <span className="rg-wsb-ds" data-el={el} data-source={kind || undefined}>
      {name && name !== dir && name !== said && <span className="rg-wsb-name">{name}</span>}
      {switcher ? <DatasetSwitch dir={dir} kind={kind || 'recorded'} /> : <DatasetBadge dir={dir} kind={kind || 'recorded'} />}
      {row && kindNote(row) && <span className="rg-kind-note" data-el="dataset-kind-note">{kindNote(row)}</span>}
      {from && <span className="rg-wsb-from">{VERB[kind]} {from}</span>}
    </span>
  )
}

/** The badge in the header of a workspace page (Overview, or a page of Data, Results or Analysis): the workspace in focus by
 *  name when the page reads its dataset, then the dataset. Nothing on a shared page, or before the dataset is known.
 *  `numbers` ({ dir, note }) is for a page whose numbers come from other data than the workspace's (the Sentinel's
 *  model): it names that dataset instead, or with no dir only says the note. */
export function WorkspaceBadge({ numbers } = {}) {
  // the pane says which dataset its page reads (its view's ctx)
  const { spec, dir: paneDir } = usePane()
  const { datasets, state } = useRig()
  const active = useActiveWorkspace()
  if (!spec) return null
  const { kind, args } = parseSpec(spec)
  // the canvas draws its own
  if (kind === 'ws') return null
  const ws = state && state.w && active.id === state.w && active.doc ? active.doc : null
  // a page that names the data its numbers come from (the Sentinel, a Harnesses page) says so wherever it is opened
  if (numbers) {
    const row = numbers.dir ? (datasets || []).find((r) => r.name === numbers.dir) || null : null
    return (
      <div className="rg-wsb" data-el="page-dataset-badge">
        <span className="rg-wsb-ws" data-el="badge-numbers-from">The numbers here come from</span>
        {numbers.dir && <DatasetLine dir={numbers.dir} row={row} ws={null} />}
        {(numbers.note || (ws && numbers.dir && ws.dir !== numbers.dir)) && <span className="rg-wsb-from" data-el="badge-numbers-note">
          {numbers.note}{ws && numbers.dir && ws.dir !== numbers.dir ? `${numbers.note ? ', ' : ''}not ${ws.dir}, the data of this workspace` : ''}</span>}
      </div>
    )
  }
  if (!inWorkspace(kind, args)) return null
  const dir = paneDir || (ws && ws.dir)
  if (!dir) return null
  const row = (datasets || []).find((r) => r.name === dir) || null
  const mine = ws && ws.dir === dir
  return (
    <div className="rg-wsb" data-el="page-dataset-badge">
      {mine && <span className="rg-wsb-ws" data-el="page-workspace-name">{ws.name}</span>}
      <DatasetLine dir={dir} row={row} ws={mine ? ws : null} said={mine ? ws.name : null} switcher />
    </div>
  )
}
