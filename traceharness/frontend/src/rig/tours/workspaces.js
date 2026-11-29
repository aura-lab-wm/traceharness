/* Rig · tours/workspaces.js — the page tours of My Workspaces and of a workspace's canvas. PURE.
   Each walks its page top to bottom (pageTours.js says how a step is written). */
import { HEAD } from './words'

export const WORKSPACE_TOURS = {
  workspaces: [
    { id: 'head', title: 'My Workspaces', spots: [[HEAD]], body: 'Each workspace keeps one dataset and everything you pinned and wrote about it, on this computer. New workspace, at the right, starts one.' },
    { id: 'tools', title: 'Show, sort, trash', loaded: '[data-el="workspaces-list"]', spots: [['[data-tour="workspaces-tools"]']],
      body: 'How many there are and how many are open in tabs; cards or a compact list; the order; and the trash, where a deleted workspace waits to be restored.' },
    { id: 'card', title: 'One workspace', loaded: '[data-el="workspaces-list"]', spots: [['[data-el="workspace-card"]', '[data-el="workspace-row"]', '[data-el="workspaces-empty"]']],
      body: 'A map of its board, its dataset and where the data came from, the counts, its models, pins and notes, and when it was last opened. Its foot has Open, Rename and Delete.' },
  ],
  ws: [
    { id: 'tabs', title: 'Open workspaces', loaded: '[data-el="workspace-canvas"]', spots: [['[data-tour="workspace-tabs"]']],
      body: 'Every workspace open now: a tab brings one back as you left it, × closes it, + starts another.' },
    { id: 'head', title: 'This workspace', spots: [[HEAD]], body: 'Its name, dataset and badge, the cell in focus and whether it is saved; Add a note, Ask a question and Rename.' },
    { id: 'board', title: 'Three lanes', loaded: '[data-el="workspace-canvas"]', spots: [['.rg-wsc-jump']],
      body: 'Data, Results and Analysis. Pins from this workspace’s pages land in them; solid lines show where a result comes from, dashed ones what a note is about.' },
    { id: 'card', title: 'A card', loaded: '[data-el="workspace-canvas"]', spots: [['[data-el="board-card"][data-kind="dataset"]']],
      body: ({ q }) => (q.has('[data-el="workspace-board"]') ? 'After the tour, drag a card or move it with the arrow keys; Enter opens its page. Its place is saved.'
        : 'Each card opens its page with Enter or its Open button. On a wider screen the cards can be moved.') },
    { id: 'tools', title: 'Zoom and map', loaded: '[data-el="workspace-canvas"]', spots: [['[data-tour="board-tools"]', '[data-el="board-minimap-box"]']],
      body: 'Zoom with −, + and Fit. The map shows the part in view; a click on it goes there.' },
  ],
}
