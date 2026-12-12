/* Rig · canvas/MyWorkspaces.jsx — My Workspaces: every saved workspace as a card with its dataset badge and where the
   data came from, the dataset's counts, its pass rate as a bar, its models, what it keeps (pins, notes) and when it
   was last opened; a map of its board once something is on it. Open, and Rename and Delete (to the trash,
   restorable) under More. A compact list for many workspaces, with the same facts in columns. With none
   yet, the datasets already in the folder are listed, each with Use (New workspace › Load existing data, naming it).
   Counts, pins and dates come from the workspace store (/api/workspaces); pass rates and model names from the
   overview. */
import { useEffect, useRef, useState } from 'react'
import { api, IS_STATIC } from '../../api'
import { useRig } from '../context'
import { useApi, useDatasets, invalidate, fmt, short } from '../data'
import { PageHeader, Menu } from '../primitives'
import { ErrorState, Loading, Empty, Seg, Icon } from '../ui'
import { DatasetBadge } from '../DatasetBadge'
import { EntityName } from '../EntityDot'
import { BoardMap } from './BoardMap'
import { keptWords, openedWords, passOf, plural, sourceKind } from './words'
import { SourceLine } from './cards'
import { getActive, openWorkspace, deleteWorkspace, restoreWorkspace, renameWorkspace, flushWorkspace, useWorkspaces } from '../workspaces'
import { closeOpen, keepOpen, markOpen, useOpenWorkspaces } from '../openWorkspaces'
import { NEW_HOME } from '../navTree'
import { makeSpec } from '../route'
import { flowSpec } from '../views/new/flow'
import { howOf } from '../datasetInfo'
import { useMachineName } from '../remote/here'
import './canvas.css'

const SNAPSHOT = 'Saved workspaces are kept by the console on your computer; a read-only snapshot has none.'
const MODELS_SHOWN = 3
const MODELS_IN_ROW = 2  // a list row stays a line or two
const LIST_FROM = 9      // this many workspaces or more open as a list
const FIRST_SHOWN = 8    // datasets listed on the first visit; the rest are in Load existing data
const SORTS = [['opened', 'Last opened first'], ['name', 'Name, A to Z'], ['pins', 'Most pinned first']]
const openedAt = (w) => String(w.opened_at || w.created_at || '')
const SORT_BY = {
  opened: (a, b) => openedAt(b).localeCompare(openedAt(a)),
  name: (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }),
  pins: (a, b) => (b.counts.pins + b.counts.notes) - (a.counts.pins + a.counts.notes) || openedAt(b).localeCompare(openedAt(a)),
}
const readPref = (k, d) => { try { return localStorage.getItem(k) || d } catch { return d } }
const writePref = (k, v) => { try { localStorage.setItem(k, v) } catch { /* not kept */ } }

/** Rename a workspace: the one in focus through the store, any other with one write at its revision. */
async function renameAny(w, name) {
  const n = String(name || '').trim()
  if (!n || n === w.name) return
  if (getActive().id === w.id) { renameWorkspace(n); await flushWorkspace() } else {
    try { await api(`/workspaces/${w.id}`, { method: 'PATCH', body: { revision: w.revision, name: n } }) } catch (e) {
      if (!e || e.status !== 409) throw e
      const cur = await api(`/workspaces/${w.id}`)
      await api(`/workspaces/${w.id}`, { method: 'PATCH', body: { revision: cur.revision, name: n } })
    }
  }
  invalidate('/workspaces')
  markOpen({ id: w.id, name: n, dir: w.dir })
}

/** A board worth a picture: something is on it besides the dataset card every board starts with. */
const hasBoard = (w) => !!(w.map && w.map.cards && w.map.cards.length > 1)

function NameEditor({ w, onDone }) {
  const { toast } = useRig()
  const [v, setV] = useState(w.name)
  const ref = useRef(null)
  useEffect(() => { if (ref.current) { ref.current.focus(); ref.current.select() } }, [])
  const save = () => {
    onDone()
    renameAny(w, v).catch((e) => toast(`Could not rename: ${e.message}`))
  }
  return (
    <input ref={ref} className="rg-inp rg-wsl-rename" value={v} maxLength={120} aria-label={`New name for ${w.name}`} data-el="workspace-rename-input"
      onChange={(e) => setV(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } else if (e.key === 'Escape') { e.preventDefault(); onDone() } }} />
  )
}

/** A click on a card or row opens it, unless it landed on a control inside (a button, the rename box, a menu) or
 *  ends a text selection. The Open button stays as the keyboard's way in. */
const CONTROL = 'button,a,input,select,textarea,label,[role="menu"],[role="menuitem"],[role="dialog"]'
const opensOnClick = (open) => (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.target.closest(CONTROL)) return
  const sel = typeof window !== 'undefined' && window.getSelection ? String(window.getSelection()) : ''
  if (sel) return
  open()
}

function useActions(w) {
  const { toast } = useRig()
  const open = () => openWorkspace(w.id).then((doc) => { if (!doc) toast(`Could not open ${w.name}`) })
  const remove = () => deleteWorkspace(w.id).then(() => {
    closeOpen(w.id)
    toast(`Moved ${w.name} to the trash`, { label: 'Undo', onClick: () => restoreWorkspace(w.id).then(() => toast(`${w.name} is back`), (e) => toast(`Could not restore: ${e.message}`)) })
  }, (e) => toast(`Could not delete: ${e.message}`))
  return { open, remove }
}

/** A pass rate as its number beside a thin bar, so a page of them compares at a glance. */
function Pass({ value }) {
  return (
    <span className="rg-wsl-pass" data-el="workspace-pass">
      <span className="rg-wsl-passbar" aria-hidden="true"><i style={{ width: fmt.pct(value) }} /></span>
      <b>{fmt.pct(value)}</b>
    </span>
  )
}

/** Open, and the rest under More: the same pair on a card and on a row. */
function Actions({ w, open, remove, onRename, card = false }) {
  return (<>
    <button type="button" className={card ? 'rg-btn pri sm' : 'rg-btn sm'} data-el="workspace-open" aria-label={card ? undefined : `Open ${w.name}`} onClick={open}>Open</button>
    <Menu label="More" buttonLabel={`More for ${w.name}`} buttonClassName="rg-btn ghost sm" items={[
      { label: 'Rename', onClick: onRename },
      { label: 'Delete', el: 'workspace-delete', onClick: remove, danger: true },
    ]} />
  </>)
}

function Facts({ w, row }) {
  const d = w.dataset
  if (w.private) return <p className="rg-wsl-facts" data-el="workspace-facts">A private dataset: its counts show once it is open.</p>
  if (!d) return <p className="rg-wsl-facts" data-el="workspace-facts">The dataset <span className="rg-mono">{w.dir}</span> is not on this computer any more.</p>
  const pass = passOf(row)
  const items = [[d.runs, d.runs === 1 ? 'run' : 'runs'], [d.tasks, d.tasks === 1 ? 'task' : 'tasks'], [d.harnesses, d.harnesses === 1 ? 'harness' : 'harnesses']]
  return (
    <p className="rg-wsl-facts" data-el="workspace-facts">
      {items.map(([n, word]) => <span key={word}><b>{fmt.int(n)}</b> {word}</span>)}
      {pass != null && <span className="rg-wsl-passfact"><Pass value={pass} /> pass</span>}
    </p>
  )
}

function Models({ row, max = MODELS_SHOWN }) {
  const ms = (row && row.models) || []
  if (!ms.length) return null
  const more = ms.length - max
  return (
    <ul className="rg-wsl-models" aria-label="Models" data-el="workspace-models">
      {ms.slice(0, max).map((m) => <li key={m}><EntityName kind="model" id={m} name={short(m)} /></li>)}
      {more > 0 && <li className="rg-wsl-more">+{more} more</li>}
    </ul>
  )
}

function WorkspaceCard({ w, row, isOpen }) {
  const [renaming, setRenaming] = useState(false)
  const { open, remove } = useActions(w)
  const kept = keptWords(w.counts.pins, w.counts.notes)
  return (
    <li className="rg-wsl-card rg-wsl-click" data-el="workspace-card" data-id={w.id} onClick={renaming ? undefined : opensOnClick(open)}>
      {hasBoard(w) && <div className="rg-wsl-map rg-board-dots" aria-hidden="true"><BoardMap rows={w.map.cards} links={w.map.links || []} el="workspace-map" box={{ w: 320, h: 110 }} tight /></div>}
      <div className="rg-wsl-body">
        <div className="rg-wsl-top">
          {renaming ? <NameEditor w={w} onDone={() => setRenaming(false)} /> : <h3 className="rg-wsl-name">{w.name}</h3>}
          {isOpen && <span className="rg-wsl-tag" data-el="workspace-open-tag">Open in a tab</span>}
        </div>
        <div><DatasetBadge dir={w.dir} kind={sourceKind(w.source)} /></div>
        <SourceLine source={(w.dataset && w.dataset.source) || w.source} />
        <Facts w={w} row={row} />
        <Models row={row} />
        <div className="rg-wsl-foot">
          {kept && <span className="rg-wsl-counts">{kept}</span>}
          <span className="rg-wsl-when" data-el="workspace-opened">{openedWords(w.opened_at)}</span>
          <span className="rg-wsl-acts"><Actions w={w} open={open} remove={remove} onRename={() => setRenaming(true)} card /></span>
        </div>
      </div>
    </li>
  )
}

function WorkspaceRow({ w, row, isOpen }) {
  const [renaming, setRenaming] = useState(false)
  const { open, remove } = useActions(w)
  const d = w.dataset
  const pass = passOf(row)
  return (
    <tr className="rg-wsl-click" data-el="workspace-row" data-id={w.id} onClick={renaming ? undefined : opensOnClick(open)}>
      <th scope="row">{renaming ? <NameEditor w={w} onDone={() => setRenaming(false)} /> : <span className="rg-wsl-rname">{w.name}</span>}
        {isOpen && <span className="rg-wsl-tag" data-el="workspace-open-tag">Open in a tab</span>}</th>
      <td><DatasetBadge dir={w.dir} kind={sourceKind(w.source)} /></td>
      <td className="c-wide"><Models row={row} max={MODELS_IN_ROW} /></td>
      <td className="num" data-label="Runs">{d ? fmt.int(d.runs) : '—'}</td>
      <td className="num rg-wsl-rpass" data-label="Pass">{pass != null ? <Pass value={pass} /> : '—'}</td>
      <td className="c-opt rg-wsl-kept" data-el="workspace-kept">{keptWords(w.counts.pins, w.counts.notes) || '—'}</td>
      <td className="rg-wsl-when c-opt2">{openedWords(w.opened_at).replace(/^Opened /, '')}</td>
      <td className="rg-wsl-racts"><Actions w={w} open={open} remove={remove} onRename={() => setRenaming(true)} /></td>
    </tr>
  )
}

function Trash({ onBack }) {
  const { toast } = useRig()
  const r = useApi('/workspaces/trash')
  const rows = r.data && Array.isArray(r.data.workspaces) ? r.data.workspaces : null
  const restore = (w) => restoreWorkspace(w.id).then(() => toast(`${w.name} is back in My Workspaces`), (e) => toast(`Could not restore: ${e.message}`))
  return (
    <section className="rg-wsl-trash" data-el="workspaces-trash-view" aria-labelledby="rg-wsl-trash-h">
      <div className="rg-wsl-bar">
        <h2 id="rg-wsl-trash-h" className="rg-wsl-h2">Trash</h2>
        <button type="button" className="rg-btn" data-el="workspaces-trash-back" onClick={onBack}><Icon name="chevl" size={14} />Back to My Workspaces</button>
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.reload} what="The trash" /> : !rows ? <Loading label="Reading the trash…" />
        : !rows.length ? <p className="rg-wsl-none">The trash is empty. A deleted workspace waits here until you restore it.</p>
          : <ul className="rg-wsl-trows">{rows.map((w) => (
            <li key={w.id} className="rg-wsl-trow" data-el="trash-row" data-id={w.id}>
              <span className="rg-wsl-rname">{w.name}</span>
              <DatasetBadge dir={w.dir} kind={sourceKind(w.source)} />
              <span className="rg-wsl-counts">{keptWords(w.counts.pins, w.counts.notes) || 'Nothing pinned, no notes'}</span>
              <button type="button" className="rg-btn sm" onClick={() => restore(w)}>Restore</button>
            </li>))}</ul>}
    </section>
  )
}

/** The datasets already in the folder, each with Use: naming it opens it as a workspace. */
function FirstData({ rows, machine }) {
  const { openTab } = useRig()
  if (!rows.length) return null
  const use = (dir) => openTab(flowSpec({ step: 'name', dir, door: 'load' }), { replace: true })
  return (
    <div className="rg-wsl-firstds">
      <p>{machine || 'This folder'} has {plural(rows.length, 'dataset')}: use one, name it, and it opens as a workspace.</p>
      <ul className="rg-wsl-dslist">
        {rows.slice(0, FIRST_SHOWN).map((r) => (
          <li key={r.name} className="rg-wsl-ds" data-el="workspaces-empty-ds">
            <DatasetBadge dir={r.name} kind={howOf(r)} />
            <span className="rg-small rg-dim">{plural(r.runs || 0, 'run')}</span>
            <button type="button" className="rg-btn sm" aria-label={`Use ${r.name}`} onClick={() => use(r.name)}>Use</button>
          </li>))}
      </ul>
      {rows.length > FIRST_SHOWN && <button type="button" className="rg-tlink" onClick={() => openTab(makeSpec('new', 'load'), { replace: true })}>
        All {rows.length} in Load existing data</button>}
    </div>
  )
}

function FirstRun({ onNew, rows, machine }) {
  const { openTab } = useRig()
  return (
    <section className="rg-wsl-empty" data-el="workspaces-empty" aria-labelledby="rg-wsl-empty-h">
      <span className="rg-pinmark" aria-hidden="true" />
      <h2 id="rg-wsl-empty-h" className="rg-wsl-h2">No workspaces yet</h2>
      <p>A workspace holds one dataset and everything you pin and write about it.</p>
      <p>It is kept {machine ? `on ${machine}` : 'on this computer'}, so you can leave it and come back to find it as you left it.</p>
      <FirstData rows={rows} machine={machine} />
      <div className="rg-row">
        <button type="button" className="rg-btn pri" onClick={onNew}><Icon name="plus" size={14} />New workspace</button>
        <button type="button" className="rg-btn" data-el="workspaces-about" onClick={() => openTab('start')}>About TraceHarness</button>
      </div>
    </section>
  )
}

export function MyWorkspaces() {
  const { openTab } = useRig()
  const list = useWorkspaces()
  const ds = useDatasets()
  const machine = useMachineName()
  const open = useOpenWorkspaces()
  const [sort, setSort] = useState(() => readPref('rig.ws.sort', 'opened'))
  const [view, setView] = useState(() => readPref('rig.ws.view', ''))
  const [trash, setTrash] = useState(false)
  useEffect(() => { if (list.data) keepOpen(list.data) }, [list.data])
  const onNew = () => openTab(NEW_HOME, { replace: true })
  if (IS_STATIC) return <div className="rg-dpad" data-el="workspaces-list"><PageHeader title="My Workspaces" /><Empty title={SNAPSHOT} /></div>
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="The saved workspaces" />
  const rows = list.data ? [...list.data].sort(SORT_BY[sort] || SORT_BY.opened) : null
  const rowOf = (dir) => (ds.data || []).find((r) => r.name === dir) || null
  const openIds = new Set(open.map((x) => x.id))
  const shown = view || (rows && rows.length >= LIST_FROM ? 'list' : 'cards')
  const nOpen = rows ? rows.filter((w) => openIds.has(w.id)).length : 0
  const pick = (k, set, key) => (v) => { set(v); writePref(key, v) }
  return (
    <div className="rg-wsl rg-board-dots" data-el="workspaces-list"><div className="rg-dpad">
      <PageHeader title="My Workspaces"
        lede={`Each workspace holds one dataset and everything you pinned and wrote about it. Workspaces are saved in the lab folder on ${machine || 'this computer'} and never uploaded.`}
        primary={rows && rows.length ? { label: 'New workspace', onClick: onNew, el: 'workspaces-new' } : null} />
      {!rows ? <Loading label="Reading the saved workspaces…" /> : trash ? <Trash onBack={() => setTrash(false)} />
        : !rows.length ? <><FirstRun onNew={onNew} rows={ds.data || []} machine={machine} /><TrashLink onClick={() => setTrash(true)} /></>
          : (
            <>
              <div className="rg-wsl-bar" data-tour="workspaces-tools">
                <span className="rg-wsl-count" data-el="workspaces-count">{plural(rows.length, 'workspace')}{nOpen ? `, ${nOpen} open in ${nOpen === 1 ? 'a tab' : 'tabs'}` : ''}</span>
                <span className="rg-wsl-tools">
                  <Seg el="workspaces-view" label="Show as" options={[['cards', 'Cards'], ['list', 'List']]} value={shown} onChange={pick('view', setView, 'rig.ws.view')} />
                  <label className="sr-only" htmlFor="rg-wsl-sort">Sort</label>
                  <select id="rg-wsl-sort" className="rg-selc" data-el="workspaces-sort" value={sort} onChange={(e) => pick('sort', setSort, 'rig.ws.sort')(e.target.value)}>
                    {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  <TrashLink onClick={() => setTrash(true)} />
                </span>
              </div>
              {shown === 'list' ? (
                <div className="rg-wsl-tablewrap">
                  <table className="rg-tbl rg-wsl-table" data-el="workspaces-table">
                    <caption className="sr-only">Saved workspaces</caption>
                    <thead><tr><th scope="col">Workspace</th><th scope="col">Dataset</th><th scope="col" className="c-wide">Models</th><th scope="col" className="num">Runs</th>
                      <th scope="col" className="num">Pass</th><th scope="col" className="c-opt">Pinned</th><th scope="col" className="c-opt2">Last opened</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>{rows.map((w) => <WorkspaceRow key={w.id} w={w} row={rowOf(w.dir)} isOpen={openIds.has(w.id)} />)}</tbody>
                  </table>
                </div>
              ) : <ul className="rg-wsl-grid" data-tour="workspaces-cards">{rows.map((w) => <WorkspaceCard key={w.id} w={w} row={rowOf(w.dir)} isOpen={openIds.has(w.id)} />)}</ul>}
            </>
          )}
    </div></div>
  )
}

function TrashLink({ onClick }) {
  return <button type="button" className="rg-btn ghost" data-el="workspaces-trash" onClick={onClick}>Trash</button>
}

