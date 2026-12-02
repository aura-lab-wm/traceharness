/* Rig · tours/new.js — the page tours of the new-workspace flow: its three doors, each door's views, and step 2. PURE.
   Each walks its page top to bottom (pageTours.js says how a step is written). */
const STEPS = { id: 'steps', title: 'Three steps', spots: [['[data-el="new-steps"]']], body: 'Where the data is, a name, then the workspace opens with the data loaded.' }
const DOORS = { id: 'doors', title: 'Four doors', spots: [['[data-el="new-doors"]']], body: 'Load data already here, import session files, take a dataset from Hugging Face, or record your own sessions. Each says the badge its data gets.' }

export const NEW_TOURS = {
  newDoors: [
    { id: 'head', title: 'New workspace', spots: [['[data-el="new-head"]']], body: 'A workspace is one dataset and what you do with it, kept on this computer.' },
    STEPS, DOORS,
  ],
  newLoad: [
    DOORS,
    { id: 'count', title: 'On this computer', spots: [['[data-el="new-load-count"]']], body: 'The datasets and runs here, and their folder; the Map draws them as one tree.' },
    { id: 'find', title: 'Find a dataset', spots: [['[data-el="dataset-search"], [data-el="dataset-filter"]']],
      body: 'Filter by name, model or harness, and narrow by kind; every header sorts. After the tour, ↑ ↓ move and ↵ uses one.' },
    { id: 'row', title: 'One row per dataset', spots: [['[data-el="new-load-row"]']],
      body: 'Its kind, runs, tasks, models, harnesses, pass rate and date. After the tour, hover the pass rate for what it pools.' },
    { id: 'notes', title: 'Two folded notes', spots: [['[data-el~="harness-workflow"], [data-el="dataset-kind-about"]']], body: 'Three ways to design a harness from the evidence, and what the dataset kinds and the pass rate mean.' },
  ],
  newImport: [
    { id: 'tabs', title: 'Two tabs', spots: [['[data-el="new-hf-tabs"]']], body: 'The Hub’s trajectory datasets, or a rule table that picks a benchmark.' },
    { id: 'search', title: 'Narrow it', spots: [['[data-el="hf-search"]']], body: 'A name in the form owner/name, or words that narrow the list and search the whole Hub.' },
    { id: 'latest', title: 'Latest on the Hub', spots: [['[data-el="hf-latest"]']], body: 'Every dataset the Hub tags as agent traces or names traj, newest first. Sort it, keep only the tagged ones, and Show more.' },
    { id: 'suggested', title: 'Suggested', spots: [['[data-el="hf-suggested"], [data-el="hf-formats"]']], body: 'Recorded agent runs from the catalog, with rows, licence and access; under them, what each format keeps.' },
    { id: 'preview', title: 'The preview', spots: [['[data-el="hf-main"]']],
      body: 'The datasets here from Hugging Face and what a load does; a pick shows its rows, size, licence and format before anything is saved.' },
    { id: 'more', title: 'A ready sample', spots: [['[data-el="hf-swe-sample"]']], body: 'Public SWE-agent runs, downloaded as one dataset.' },
  ],
  newImportFile: [
    DOORS,
    { id: 'import', title: 'A file or folder', spots: [['[data-el="import-trace"]']], body: 'Session files from another agent harness. Inspect names the adapter that reads them; each session becomes one run.' },
    { id: 'imported', title: 'Imported so far', spots: [['[data-el="files-imported"]']], body: 'The datasets that came in by an import, with their source; Use one to name a workspace on it.' },
  ],
  newBenchmark: [
    { id: 'tabs', title: 'Which benchmark?', spots: [['[data-el="new-hf-tabs"]']], body: 'A tab of the Hugging Face door: a rule table you can read picks a public benchmark. A pick’s Preview opens it on The Hub tab.' },
    { id: 'form', title: 'Your goal', spots: [['[data-tour="rec-goal"]']], body: 'Run tasks or analyse recorded runs. The fields under it add a model, its cutoff date, a budget and hours; the picks follow.' },
    { id: 'cards', title: 'The picks', spots: [['[data-el="rec-cards"]']], body: 'Recommended, runner-up and avoid, each with its score, subset and estimate.' },
    { id: 'sizing', title: 'Sizing', spots: [['[data-el="rec-sizing"]']], body: 'How many tasks and runs detect the difference you asked for, with the formula.' },
    { id: 'table', title: 'Why these three', spots: [['[data-el="rec-table"]']], body: 'Every dataset in the catalog, best first, with the rules that add, subtract or exclude.' },
    { id: 'method', title: 'Method paragraph', spots: [['[data-el="rec-method"]']], body: 'The choice written for a paper, to copy, or as JSON.' },
  ],
  newRecord: [
    { id: 'tabs', title: 'Record now, or manage', spots: [['[data-el="new-record-tabs"]']], body: 'Start recording here; the watcher, its controls and every captured run are under Manage capture.' },
    { id: 'agents', title: 'Which agents', spots: [['[data-el="record-agents"]']], body: 'Each agent’s usual session folder, and whether it is on this computer. Capture reads only the ticked ones.' },
    { id: 'command', title: 'The command', spots: [['[data-el="record-command"]']], body: 'Run it in a terminal; it asks before it reads anything.' },
    { id: 'live', title: 'Live status', spots: [['[data-el="record-live"]']], body: 'Whether the watcher runs, its folders and any error.' },
    { id: 'runs', title: 'Runs as they are written', spots: [['[data-el="record-runs"]']], body: 'A session still being written is marked live; finished ones follow.' },
    { id: 'use', title: 'Use these sessions', spots: [['[data-el="record-use"]']], body: 'Goes to the name once a run is captured.' },
  ],
  newManage: [
    { id: 'tabs', title: 'Record now, or manage', spots: [['[data-el="new-record-tabs"]']], body: 'Start recording on the first tab; this one keeps what capture has done.' },
    { id: 'what', title: 'Session capture', spots: [['[data-tour="capture-intro"]']], body: 'Your own sessions, read back as runs. They stay private to this computer.' },
    { id: 'watcher', title: 'The watcher', spots: [['[data-el="capture-watcher"]']], body: 'Its state, pause, resume and capture now, and its housekeeping commands.' },
    { id: 'exchange', title: 'Another computer', spots: [['[data-el="capture-exchange"]']], body: 'Export your captured runs to a zip, and import it elsewhere.' },
  ],
  newName: [
    STEPS,
    { id: 'data', title: 'What came in', spots: [['[data-el="new-name-data"]']], body: 'The dataset with its badge and counts.' },
    { id: 'name', title: 'Its name', spots: [['[data-el="new-workspace-name"]']], body: 'Suggested from the data; any name works.' },
    { id: 'create', title: 'Create and open', spots: [['[data-el="new-workspace-create"]']], body: 'Saves the workspace on this computer and opens it with the data loaded. Back keeps your choices.' },
  ],
}

/** The tour of a `new` address (views/new/flow.js). */
export function newTourKey(args = []) {
  const [a, b] = args
  if (a === 'name' && b) return 'newName'
  if (a === 'load') return 'newLoad'
  if (a === 'files' || (a === 'import' && b === 'file')) return 'newImportFile'
  if (a === 'hf' || a === 'import') return b === 'benchmark' ? 'newBenchmark' : 'newImport'
  if (a === 'record') return b === 'manage' ? 'newManage' : 'newRecord'
  return 'newDoors'
}
