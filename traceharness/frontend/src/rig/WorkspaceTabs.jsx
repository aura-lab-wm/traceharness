/* Rig · WorkspaceTabs.jsx — the workspace switcher at the top of the document: the workspaces open in tabs
   (openWorkspaces.js), several at once. Switching saves the one in focus and puts the other back as it was left
   (workspaces.js openWorkspace); closing a tab shows the next one, or My Workspaces after the last; "+" starts
   a new workspace. On a phone it is one menu.
   It also keeps the board of the workspace in focus in step with its pins and notes (canvas/board.js), so a
   card pinned on any page has its place on the board and in My Workspaces' map. */
import { useEffect } from 'react'
import { IS_STATIC } from '../api'
import { useRig } from './context'
import { Icon } from './ui'
import { Menu } from './primitives'
import { NEW_HOME } from './navTree'
import { closeWorkspace, openWorkspace, saveCanvas, useActiveWorkspace } from './workspaces'
import { closeOpen, markOpen, useOpenWorkspaces } from './openWorkspaces'
import { isBareCanvas, sameCanvas, syncCanvas } from './canvas/board'
import './canvas/canvas.css'

const cx = (...a) => a.filter(Boolean).join(' ')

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
  const here = rig.state.w || null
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
      </ul>
      <button type="button" className="rg-wst-new" aria-label="New workspace" data-hint="New workspace" data-el="workspace-tab-new" onClick={() => rig.openTab(NEW_HOME, { replace: true })}><Icon name="plus" size={14} /></button>
    </nav>
  )
}
