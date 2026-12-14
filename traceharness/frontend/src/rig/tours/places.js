/* Rig · tours/places.js — the page tours of About TraceHarness, Datasets, the Map, a dataset's Overview and Settings. PURE.
   Each tour walks its page top to bottom (pageTours.js says how a step is written). */
import { HEAD, when, aboveTitle } from './words'

export const PLACE_TOURS = {
  start: [
    { id: 'head', title: 'About TraceHarness', spots: [['[data-el="start-head"]']],
      body: ({ q }) => `What TraceHarness is for. Each count opens the datasets sorted by it; search (⌘K) finds any dataset, task, run or page.${when(q, '[data-el="start-questions"]', ' The questions open their answers.')}` },
    { id: 'facts', title: 'In focus', spots: [['[data-el="start-facts"]']], body: 'The dataset every page reads now. Each underlined name opens its page.' },
    { id: 'run', title: 'A run, phase by phase', spots: [['[data-el="start-run"]']],
      body: 'A real run in five phases; the dashed line is the fix, hatched is work after it. After the tour, pick a phase to see its calls.' },
    { id: 'here', title: 'You are here', spots: [['[data-el="start-you-are-here"]']],
      body: ({ q }) => `Learn's articles, filled as you read them here; each square opens one.${when(q, '[data-el="start-recent"]', ' Beside them, what you opened last.')}` },
    { id: 'cards', title: 'Three ways to start', spots: [['[data-el="start-cards"]']], body: 'See runs step by step, compare harnesses, or make one and run it.' },
    { id: 'datasets', title: 'Datasets', spots: [['[data-el="start-datasets"]']], body: 'The newest datasets; each opens its Overview.' },
  ],
  canvas: [
    { id: 'tools', title: 'The Map', spots: [['[data-tour="canvas-tools"]']], body: 'Datasets, models and conditions as one tree. + Note adds a note; −, +, fit and 1:1 zoom; the last count is the runs running now.' },
    { id: 'map', title: 'Three columns', spots: [['[data-tour="canvas-map"] .rg-ws-col']], body: ({ q }) => `Datasets, then the models of the selected one, then its conditions: that model under each harness, with pass@1${/[+−]\d[\d.]*pp/.test(q.text('[data-tour="canvas-map"]')) ? ' and its paired change against the baseline on the wires' : ''}. A click on a node selects it; a double click opens its page.` },
    { id: 'detail', title: 'The selected condition', spots: [['[data-el="canvas-detail"]']],
      body: ({ q }) => (q.has('[data-el="canvas-detail"] [data-el="empty-state"]') ? 'No condition is selected for this dataset; its buttons open the dataset or pick another.'
        : `Its runs, pass@1, pass^3, flip rate and cost per run${/paired Δ/.test(q.text('[data-el="canvas-detail"]')) ? ', its paired change against the baseline,' : ''} and buttons to open its runs, plan more or wire a comparison.`) },
  ],
  ds: [
    { id: 'head', title: 'Overview', spots: [['[data-el="dataset-head"]']], body: ({ q }) => `The dataset and the cell every page asks about. Change switches the cell.${aboveTitle(q)}` },
    { id: 'stats', title: 'In numbers', spots: [['[data-el="overview-stats"]']],
      body: ({ q }) => `pass@1 here${when(q, '[data-el="dataset-pass1"]', ' and over the dataset')}, mixed tasks, tokens per run, visible ≠ hidden; each links its Analysis page.` },
    { id: 'provenance', title: 'The runs', spots: [['[data-el="overview-provenance"]']], body: 'This cell in counts, and where its runs came from and when.' },
    { id: 'links', title: 'Findings', spots: [['[data-el="findings"]']], body: 'The top answers, problems first; a row opens its runs. The last line: how runs fail.' },
    { id: 'models', title: 'Model performance', spots: [['[data-el="model-performance-table"]']], body: 'Each model under this harness; a name puts it in focus.' },
    { id: 'next', title: 'Tasks, worst first', spots: [['[data-el="where-to-look-next"]']], body: 'Every task as Data › Tasks lists it; a task opens its runs.' },
  ],
  live: [
    { id: 'head', title: 'My sessions', spots: [['[data-el="live-head"]']], body: 'Coding sessions as they are written. Active ones are still being forwarded to this server.' },
    { id: 'list', title: 'Sessions', spots: [['[data-el="live-sessions"]']], body: 'Each row is one session: its agent, its status and when it last wrote. After the tour, open a row to read its events.' },
    { id: 'how', title: 'The sentinel', spots: [['[data-el="live-how"]']], body: 'The command runs on the machine where you code and forwards each new turn, tool call and shell command here.' },
  ],
  settings: [
    { id: 'head', title: 'Settings', spots: [[HEAD]], body: 'What this console keeps, and the keys it can use. A key is needed only for Buddy and for live models.' },
    { id: 'look', title: 'Appearance', spots: [['[data-el="appearance"]']], body: 'The theme and colour-blind safe colours, for this browser.' },
    { id: 'paths', title: 'Paths in use', spots: [['[data-el="paths-in-use"]']], body: 'The folders and the address the server uses.' },
    { id: 'keys', title: 'Keys', spots: [['[data-el="buddy-settings"], [data-el="lab-key"]']], body: 'Buddy’s key, held in this browser, and the lab’s key, held by the server for live models and the judge. Each says whether it is set.' },
    { id: 'learning', title: 'Learning', spots: [['[data-el="student-lab-toggle"], [data-el="narrator-key"]']], body: 'Student Lab turns on the reading guide and lessons; the narrator’s key, held in this browser, calls a model from this page only.' },
    { id: 'agent', title: 'Agents and this console', spots: [['[data-el="agent-connect"], [data-el="about-console"]']], body: 'The commands that let Claude Code, Codex or any MCP client read the datasets, and the version of this console.' },
  ],
}
