/* Rig · views/workspaces.jsx — the pages of saved workspaces (workspaces.js):
     workspaces   My Workspaces (canvas/MyWorkspaces.jsx): every saved workspace as a card with a map of its board
     (new, the new-workspace flow, is views/new.jsx)
     ws:<id>      a workspace's canvas (canvas/CanvasPage.jsx): its dataset, pins and notes on a board */
import { getActive } from '../workspaces'
import { MyWorkspaces } from '../canvas/MyWorkspaces'
import { CanvasPage } from '../canvas/CanvasPage'

const SOURCE_WORDS = { recorded: 'Recorded', imported: 'Imported', captured: 'Captured' }

/** The dataset badge: how the data got here, and from where. */
export function SourceBadge({ source, el = 'source-badge' }) {
  if (!source || !SOURCE_WORDS[source.kind]) return null
  const from = source.dataset || source.agent || source.adapter || null
  return <span className="rg-tag" data-el={el} data-kind={source.kind}>{SOURCE_WORDS[source.kind]}{from ? ` · ${from}` : ''}</span>
}

const wsDoc = (id) => { const a = getActive(); return a.doc && a.doc.id === id ? a.doc : null }
export const views = {
  workspaces: { tag: 'ws', title: () => 'My Workspaces', render: MyWorkspaces, crumbs: () => [['My Workspaces']], outsideGuided: () => true,
    palette: () => [{ title: 'My Workspaces', detail: 'every saved workspace', spec: 'workspaces', keywords: 'workspaces saved open' }] },
  ws: { tag: 'ws', title: (args) => (wsDoc(args[0]) ? wsDoc(args[0]).name : 'Workspace'), render: CanvasPage,
    crumbs: (args) => [['My Workspaces', 'workspaces'], [wsDoc(args[0]) ? wsDoc(args[0]).name : 'Workspace']],
    ctx: (args) => (wsDoc(args[0]) ? { dir: wsDoc(args[0]).dir } : {}), outsideGuided: () => true },
}
