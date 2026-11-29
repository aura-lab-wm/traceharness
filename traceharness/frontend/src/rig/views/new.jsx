/* Rig · views/new.jsx — `new`: the new-workspace flow (views/new/). Where is your data? (three doors: load,
   import, record), then a name, then the workspace opens with the data loaded. Addresses: views/new/flow.js. */
import { NewFlow } from './new/NewFlow'
import { parseFlow, flowSpec, DOORS } from './new/flow'

const DOOR_TITLE = Object.fromEntries(DOORS.map((d) => [d.id, d.title]))
const TAB_TITLE = { file: 'A file or folder', benchmark: 'Which benchmark?', manage: 'Manage capture' }

function crumbs(args) {
  const f = parseFlow(args)
  const head = [['My Workspaces', 'workspaces']]
  if (f.step === 'name') return [...head, ['New workspace', 'new'], ['Name it']]
  if (!f.door) return [...head, ['New workspace']]
  const sub = f.tab && TAB_TITLE[f.tab]
  return [...head, ['New workspace', 'new'], sub ? [DOOR_TITLE[f.door], flowSpec({ door: f.door })] : [DOOR_TITLE[f.door]], ...(sub ? [[sub]] : [])]
}

export const views = {
  new: {
    tag: 'new',
    title: (args) => { const f = parseFlow(args); return f.step === 'name' ? 'Name the workspace' : f.door ? DOOR_TITLE[f.door] : 'New workspace' },
    render: NewFlow,
    crumbs,
    outsideGuided: () => true,
    palette: () => [
      { title: 'New workspace', detail: 'load, import or record data, then name it', spec: 'new', keywords: 'workspace create new add data' },
      { title: 'Load existing data', detail: 'a dataset already on this computer', spec: 'new:load', keywords: 'datasets results on disk load' },
      { title: 'Import a dataset', detail: 'from Hugging Face or a file', spec: 'new:import', keywords: 'import hugging face download sample public' },
      { title: 'Import files', detail: 'a session file or folder from another agent harness', spec: 'new:import:file', keywords: 'import files folder adapter' },
      { title: 'Which benchmark?', detail: 'a pick, a runner-up and a "not this" from a visible rule table', spec: 'new:import:benchmark', keywords: 'recommend choose benchmark dataset swe-bench' },
      { title: 'Record a new session', detail: 'capture your own agent sessions on this computer', spec: 'new:record', keywords: 'capture record session watcher' },
      { title: 'Manage capture', detail: 'the watcher, captured runs, pause and resume', spec: 'new:record:manage', keywords: 'capture watcher pause resume sessions' },
    ],
  },
}
