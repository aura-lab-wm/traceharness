/* Rig · WorkspaceTabs.jsx — the workspace switcher at the top of the document: the workspaces open in tabs
   (openWorkspaces.js), several at once. Switching saves the one in focus and puts the other back as it was left
   (workspaces.js openWorkspace); closing a tab shows the next one, or My Workspaces after the last. "+" opens New
   workspace as one more tab, the only one marked while its pages are in view; closing it goes back to the workspace
   that was left. A page that is no workspace's (a machine, Harnesses, My sessions, Learn) marks no tab. On a phone it is
   one menu.
   It also keeps the board of the workspace in focus in step with its pins and notes (canvas/board.js), so a
   card pinned on any page has its place on the board and in My Workspaces' map. */
import { useEffect } from 'react'
import { IS_STATIC } from '../api'
import { useRig } from './context'
import { Icon } from './ui'
import { Menu } from './primitives'
import { NAV, NEW_HOME } from './navTree'
import { parseSpec } from './route'
import { closeWorkspace, openWorkspace, saveCanvas, useActiveWorkspace } from './workspaces'
import { closeOpen, markOpen, useOpenWorkspaces } from './openWorkspaces'
import { isBareCanvas, sameCanvas, syncCanvas } from './canvas/board'
import './canvas/canvas.css'

const cx = (...a) => a.filter(Boolean).join(' ')
// the pages that belong to no workspace (the shared places of the top bar), and New workspace's own among them
const SHARED = new Set(NAV.filter((s) => !s.dataset).flatMap((s) => s.kinds))
const ADDING = new Set(NAV.find((s) => s.id === 'new').kinds)
/** The kind of the page in view. */
function kindInView(state) {
  const pane = (state.panes || [])[state.focus || 0] || (state.panes || [])[0]
  const spec = pane && pane.tabs ? pane.tabs[pane.active || 0] : null
  return spec ? parseSpec(spec).kind : null
}

/** Keep the board of the workspace in focus in step with its pins and notes. An untouched board is not written. */
function useBoardSync(ws) {
  const doc = ws.status === 'ready' ? ws.doc : null
  const st = doc ? doc.state : null
  useEffect(() => {
    if (!doc || IS_STATIC) return
    const next = syncCanvas({ dir: doc.dir, pins: st.pins, notes: st.notes, canvas: st.canvas })
    if (sameCanvas(next, st.canvas)) return
    if (!st.canvas.cards.length && isBareCanvas(next)) return
    saveCanvas(next)
  }, [doc && doc.id, doc && doc.dir, st && st.pins, st && st.notes, st && st.canvas]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function WorkspaceTabs() {
  const rig = useRig()
  const ws = useActiveWorkspace()
  const open = useOpenWorkspaces()
  useBoardSync(ws)
  const doc = ws.status === 'ready' ? ws.doc : null
  useEffect(() => {
    if (doc) markOpen({ id: doc.id, name: doc.name, dir: doc.dir })
  }, [doc && doc.id, doc && doc.name, doc && doc.dir]) // eslint-disable-line react-hooks/exhaustive-deps
  if (IS_STATIC || !open.length) return null
  const left = rig.state.w || null                       // the workspace the address still names
  const kind = kindInView(rig.state)
  const adding = ADDING.has(kind)
  const here = SHARED.has(kind) ? null : left           // marked only while one of its own pages is in view
  const back = () => { if (left) openWorkspace(left).then((d) => { if (!d) rig.openTab('workspaces', { replace: true }) }); else rig.openTab('workspaces', { replace: true }) }
  const switchTo = (id) => {
    openWorkspace(id).then((d) => { if (!d) rig.toast('Could not open that workspace') })
  }
  const close = (id) => {
    const next = closeOpen(id)
    if (here !== id) return
    if (next) switchTo(next)
    else closeWorkspace()
  }
  const cur = open.find((x) => x.id === here)
  if (rig.isMobile) {
    return (
      <div className="rg-wst rg-wst-m" data-el="workspace-tabs" data-tour="workspace-tabs">
        <Menu className="rg-wst-menu" align="start" buttonClassName="rg-wst-mb" buttonLabel="Switch workspace"
          label={<><span className="rg-wst-lbl">Workspace</span><span className="rg-wst-n">{cur ? cur.name : 'none open here'}</span></>}
          items={[
            ...open.map((x) => ({ label: x.name || x.dir, onClick: () => switchTo(x.id), pressed: x.id === here, el: 'workspace-tab' })),
            { label: <><Icon name="plus" size={12} /> New workspace</>, onClick: () => rig.openTab('new'), el: 'workspace-tab-new' },
            { label: 'My Workspaces', onClick: () => rig.openTab('workspaces') },
          ]} />
        {cur && <button type="button" className="rg-wst-x" aria-label={`Close ${cur.name}`} data-hint={`Close ${cur.name}: it is saved, and stays in My Workspaces`} onClick={() => close(cur.id)}><Icon name="x" size={14} /></button>}
      </div>
    )
  }
  return (
    <nav className="rg-wst" aria-label="Open workspaces" data-el="workspace-tabs" data-tour="workspace-tabs">
      <span className="rg-wst-lbl" aria-hidden="true">Open</span>
      <ul className="rg-wst-list">
        {open.map((x) => {
          const on = x.id === here
          return (
            <li key={x.id} className={cx('rg-wst-tab', on && 'on')} data-el="workspace-tab" data-id={x.id}>
              <button type="button" className="rg-wst-b" aria-current={on ? 'true' : undefined} data-hint={`${x.name} · ${x.dir}`} onClick={() => switchTo(x.id)}>
                <span className="rg-wst-n">{x.name || x.dir}</span>
              </button>
              <button type="button" className="rg-wst-x" aria-label={`Close ${x.name}`} data-hint="Close the tab: the workspace is saved and stays in My Workspaces" onClick={() => close(x.id)}><Icon name="x" size={12} /></button>
            </li>
          )
        })}
        {adding && (
          <li className="rg-wst-tab on" data-el="workspace-tab-adding">
            <button type="button" className="rg-wst-b" aria-current="true"><span className="rg-wst-n">New workspace</span></button>
            <button type="button" className="rg-wst-x" aria-label="Close New workspace" data-hint={left ? 'Close: back to the workspace you left' : 'Close: back to My Workspaces'} onClick={back}><Icon name="x" size={12} /></button>
          </li>)}
      </ul>
      {!adding && <button type="button" className="rg-wst-new" aria-label="New workspace" data-hint="New workspace" data-el="workspace-tab-new" onClick={() => rig.openTab(NEW_HOME, { replace: true })}><Icon name="plus" size={14} /></button>}
    </nav>
  )
}
