/* Rig · navTree.js — the console's places: the top bar, a workspace's sections, the Harnesses pages. PURE.

   Shared (the top bar): My Workspaces (the app opens on it), New workspace, Harnesses, Machines, My sessions, Learn, Settings.
   Inside the workspace in focus (the hash's w=; without one, the dataset in focus), the sidebar on the left holds
   four sections, one job each:
     Overview  the dataset at a glance: its figures, findings, where the runs came from (opening a dataset lands here),
               and the nine questions those findings answer in full
     Data      what happened: the tasks, every run, one run step by step
     Analysis  how well it went and at what cost: each number has one page (Model × harness, Outcomes,
               Tokens, Judge & integrity, Trajectory features, Report)
     My work   what you make of it: the saved workspace's canvas of pins and notes (a dataset with no workspace has none)
   The Sentinel watches runs for every dataset, so it is a Harnesses page, not a workspace's.
   Every route kind has one home here, or in the frame (About TraceHarness, in Help); a retired address
   is sent to its new home by redirects.js. */
import { makeSpec } from './route'
import { short } from './data'
import { OUTLINE_BY_ID } from './outline'
import { harnessView, harnessSpec } from './harnessViews'
import { LABELS } from '../shared/index.js'

// each page's icon on the folded rail, where it stands without its name
const AN_ICON = { family: 'cmp', outcomes: 'grade', tokens: 'data', judge: 'shield', features: 'flag', report: 'file' }
const an = (id, label = OUTLINE_BY_ID[id].label) => ({ id, label, an: id, el: `outline-${id}`, icon: AN_ICON[id] })
/** The three views of the one Model × harness page: the grid, each harness against the baseline, the fit. */
export const GRID_VIEWS = ['family', 'delta', 'fit']
const LEARN = makeSpec('guide', 'learn')

/** The sections. `kinds` are the route kinds whose pages live in the section; `views` the analysis views
 *  (an:<dir>:<view>) it holds. `dataset` marks the four sections of the workspace in focus. */
export const NAV = [
  // `short`: the word under the icon when the list is folded to its 76 px rail
  { id: 'workspaces', label: 'My Workspaces', short: 'Workspaces', icon: 'home', el: 'nav-workspaces', kinds: ['workspaces'], children: [] },
  // the three doors (load, import, record) are inside the page; the old Add data pages and Datasets live behind them
  { id: 'new', label: 'New workspace', short: 'New', icon: 'plus', el: 'nav-new', tour: 'add-data', kinds: ['new', 'home', 'canvas', 'sources', 'capture', 'recommend'], add: true, children: [] },
  { id: 'overview', label: 'Overview', icon: 'mark', el: 'nav-overview outline-overview', tour: 'nav-overview', kinds: ['ds', 'q'], dataset: true, children: [] },
  { id: 'data', label: 'Data', icon: 'database', el: 'nav-data', tour: 'nav-data', kinds: ['tasks', 'task', 'lanes', 'field', 'run', 'span', 'cmp', 'fork'], dataset: true,
    children: [
      { id: 'tasks', label: 'Tasks', icon: 'tasks', kinds: ['tasks', 'task', 'lanes'], el: 'outline-tasks nav-tasks', tour: 'nav-tasks', needs: true },
      { id: 'runs', label: 'Runs', icon: 'traj', kinds: ['field', 'run', 'span', 'cmp', 'fork'], el: 'outline-runs nav-runs', tour: 'nav-runs', needs: true },
    ] },
  { id: 'results', label: 'Analysis', icon: 'chart', el: 'nav-results', tour: 'nav-results', kinds: [], views: [...GRID_VIEWS, 'outcomes', 'tokens', 'judge', 'features', 'report'], dataset: true,
    children: [
      { ...an('family'), views: GRID_VIEWS },
      an('outcomes'), an('tokens'), an('judge'), an('features'), an('report'),
    ] },
  // only a saved workspace has a canvas, so only a saved workspace shows this section
  { id: 'work', label: 'My work', icon: 'compass', el: 'nav-work nav-ws-canvas', tour: 'nav-work', kinds: ['ws'], dataset: true, ws: true, children: [] },
  { id: 'harnesses', label: 'Harnesses', icon: 'sliders', el: 'nav-harnesses', kinds: ['harnesses', 'shallowCards', 'shallowWizard', 'shallowApply', 'blocks', 'paused', 'sentinel'], views: ['setup'], rule: true,
    children: [
      { id: 'one', group: 'Run', label: 'One run', icon: 'play', view: 'setup', el: 'nav-one-run' },
      // Run setup (planning many runs of a dataset) is part of Experiments
      { id: 'experiments', group: 'Run', label: 'Experiments', icon: 'layout', view: 'experiments', el: 'nav-experiments nav-run-setup' },
      { id: 'runs', group: 'Run', label: 'Runner jobs', icon: 'list', view: 'runs', el: 'nav-runner-jobs nav-recent-runs' },
      // the early-warning model that scores a partial run and can block its submit; not My sessions, which only shows them
      { id: 'sentinel', group: 'Run', label: 'Early warning (Sentinel)', icon: 'sent', spec: 'sentinel', kinds: ['sentinel'], el: 'nav-sentinel' },
      // one way in to make a harness: Build a harness starts from six questions (Minimal harness), an app's copy (Fixed
      // harnesses, with its one-prompt-six-shells preview), a preset or a blank stack; those pages mark this row. The
      // configuration file is a link of One run.
      { id: 'build', group: 'Make a harness', label: 'Build a harness', icon: 'wrench', spec: 'blocks', kinds: ['blocks', 'shallowWizard', 'shallowCards', 'shallowApply'], el: 'nav-build' },
      { id: 'versions', group: 'Make a harness', label: 'Saved versions', icon: 'copy', view: 'versions', el: 'nav-saved-versions' },
    ] },
  // a machine's page (its GPUs, the models that fit, runs on it): this computer's first, the others from the page itself
  // `hint`: the hover line, where the short name does not say what the place is for
  { id: 'machines', label: 'Machines', short: 'Machines', icon: 'monitor', el: 'nav-machines', hint: 'Run open models on this computer, or on a machine you reach by SSH', spec: makeSpec('machine', 'here'), kinds: ['machine'], children: [] },
  { id: 'live', label: 'My sessions', short: 'Sessions', icon: 'pulse', el: 'nav-live', hint: 'Your coding-agent sessions (Claude Code, Codex and others), recorded as you work', kinds: ['live'], children: [] },
  { id: 'learn', label: 'Learn', icon: 'guide', el: 'nav-learn', kinds: ['guide', 'package'], children: [] },
  { id: 'settings', label: 'Settings', icon: 'gear', el: 'nav-settings', kinds: ['settings'], children: [] },
]
export const NAV_BY_ID = Object.fromEntries(NAV.map((s) => [s.id, s]))

/** The sections a workspace holds; every other place is shared by all workspaces. */
export const WORKSPACE_SECTIONS = ['overview', 'data', 'results', 'work']
/** Is this page one of a workspace's own (Overview, Data, Analysis, My work)? */
export function inWorkspace(kind, args = []) { return WORKSPACE_SECTIONS.includes(sectionOf(kind, args)) }

/** Kinds that live in the frame, not the left list: the old Home, now About TraceHarness in Help. */
export const FRAME_KINDS = { start: 'Help › About TraceHarness' }

const anView = (args) => args[1] || 'family'

/** The section a page belongs to, or null for a frame page (About TraceHarness). */
export function sectionOf(kind, args = []) {
  if (kind === 'an') { const v = anView(args); const s = NAV.find((x) => (x.views || []).includes(v)); return s ? s.id : null }
  const s = NAV.find((x) => x.kinds.includes(kind))
  return s ? s.id : null
}

/** The child row a page is, inside its section, or null when the section row itself is the page. */
export function childOf(kind, args = []) {
  if (kind === 'an') {
    const v = anView(args)
    if (GRID_VIEWS.includes(v)) return 'family'
    if (v === 'setup') return 'experiments'
    return OUTLINE_BY_ID[v] ? v : null
  }
  // the configuration file is One run's harness as JSON: it marks One run
  if (kind === 'harnesses') { const v = harnessView(args); return v === 'setup' || v === 'file' ? 'one' : v }
  if (kind === 'blocks') return args[0] === 'customize' ? 'one' : 'build'
  if (kind === 'shallowWizard' || kind === 'shallowCards' || kind === 'shallowApply') return 'build'
  if (kind === 'paused') return 'runs'
  for (const s of NAV) {
    const c = s.children.find((x) => (x.kinds || []).includes(kind))
    if (c) return c.id
  }
  return null
}

/** Where a page lives: { section, child } in the left list, { frame } for About TraceHarness, or null. */
export function homeOf(kind, args = []) {
  const section = sectionOf(kind, args)
  if (section) return { section, child: childOf(kind, args) }
  return FRAME_KINDS[kind] ? { frame: FRAME_KINDS[kind] } : null
}

/** A page that both its section's row and one of its child rows open (Harnesses and its views) names both in its
 *  title, so either row lands on a page that says its name: [section label, child label], e.g. ['Harnesses',
 *  'Experiments']. null for any other page. */
const SHARED_PAGES = new Set(['harnesses'])
/** The Add data tabs, by the names their page still says while it is drawn (New workspace's doors take them in). */
const ADD_TABS = { import: 'Import files', sample: 'Public sample', capture: LABELS.capture_local, disk: 'Results on disk' }
export function pagePath(kind, args = []) {
  if (kind === 'sources' || kind === 'capture') return ['Add data', ADD_TABS[kind === 'capture' ? 'capture' : args[0]] || ADD_TABS.import]
  // the questions have no row of their own: their title says they are the Overview's, whose findings they answer in full
  if (kind === 'q' && !args[1]) return ['Overview', 'Questions']
  if (!SHARED_PAGES.has(kind)) return null
  const home = homeOf(kind, args)
  const s = home && home.section ? NAV_BY_ID[home.section] : null
  const row = s && home.child ? s.children.find((c) => c.id === home.child) : null
  return row ? [s.label, row.label] : null
}

/** The spec a row opens for `dir`, carrying the condition in focus when it is about the same dataset. A
 *  Harnesses view row on a Harnesses page keeps that page's own args (its directive and evidence origin), so
 *  it switches the view of the page in place, and the view in view is that page itself. */
function rowSpec(row, dir, condition, here = {}, workspace = null) {
  const mine = !!(condition && condition.dir === dir && condition.model)
  const cs = mine ? [short(condition.model), condition.harness] : []
  if (row.spec) return row.spec
  if (row.view) return harnessSpec(here.kind === 'harnesses' ? here.args || [] : [], row.view)
  if (row.an) return dir ? makeSpec('an', dir, row.an, ...cs) : 'workspaces'
  switch (row.id) {
    case 'workspaces': return 'workspaces'
    case 'new': return 'new'
    case 'learn': return LEARN
    case 'settings': return 'settings'
    case 'harnesses': return 'harnesses'
    case 'live': return 'live'
    case 'overview': return dir ? makeSpec('ds', dir, ...cs) : 'workspaces'
    case 'data': case 'tasks': return dir ? makeSpec('tasks', dir, ...cs) : 'workspaces'
    case 'runs': return dir ? makeSpec('field', dir, ...(mine ? [condition.model, condition.harness] : [])) : 'workspaces'
    case 'results': return dir ? makeSpec('an', dir, 'family', ...cs) : 'workspaces'
    case 'work': return workspace ? makeSpec('ws', workspace.id) : 'workspaces'
    default: return 'workspaces'
  }
}

/** What the left list draws for the page in view. `expanded` holds the reader's own choices, by section
 *  (true open, false closed). The groups of the workspace are open unless the reader closed one; any
 *  other section is open by that choice, else while it holds the page. A section is `has` when it holds the
 *  page and `on` when its own row is the page. A child is `on` when it is the page; a closed section still
 *  draws that one row, so the page in view is always marked. `workspace` is the saved workspace in focus
 *  ({ id, name, dir }) or null: its canvas is My work, and its dataset is the one the rows open. */
export function navModel({ kind, args = [], dir, condition, expanded = {}, waiting = false, workspace: ws = null }) {
  // a workspace's canvas names its workspace, in focus or not
  const workspace = ws || (kind === 'ws' && args[0] ? { id: args[0] } : null)
  const curSection = sectionOf(kind, args)
  const curChild = childOf(kind, args)
  // a section only a saved workspace has (My work) is left out without one
  const sections = NAV.filter((s) => !s.ws || workspace).map((s) => {
    const has = s.id === curSection
    // while the library loads (`waiting`) a dataset's pages are drawn in place, not yet pressable, so an open
    // section has its full height from the first paint and nothing below it moves when they arrive
    const children = s.children
      .filter((c) => !c.ws || workspace)
      .filter((c) => !(c.needs || c.an) || dir || waiting)
      .map((c) => (!dir && (c.needs || c.an)
        ? { ...c, spec: null, wait: true, on: has && curChild === c.id }
        : { ...c, spec: rowSpec(c, dir, condition, { kind, args }, workspace), on: has && curChild === c.id }))
    const childOn = children.some((c) => c.on)
    const byDefault = s.dataset ? true : has
    return {
      ...s, spec: rowSpec(s, dir, condition, {}, workspace), children, has,
      on: has && !childOn,
      open: children.length > 0 && (expanded[s.id] === undefined ? byDefault : !!expanded[s.id]),
    }
  })
  return { sections }
}

/** The ways into a new workspace, under the top bar's New workspace ▾ (the doors and the tabs they hold). */
export const NEW_MENU = [
  { label: 'Load existing data', spec: makeSpec('new', 'load'), el: 'nav-new-load' },
  { label: 'Import files', spec: makeSpec('new', 'files'), el: 'nav-new-file' },
  { label: 'Hugging Face', spec: makeSpec('new', 'hf'), el: 'nav-new-import' },
  { label: 'Which benchmark?', spec: makeSpec('new', 'hf', 'benchmark'), el: 'nav-new-benchmark' },
  { label: 'Record a new session', spec: makeSpec('new', 'record'), el: 'nav-new-record' },
  { label: 'Run a model', spec: makeSpec('new', 'record', 'run'), el: 'nav-new-run' },
  { label: 'Run on a machine', spec: makeSpec('machine', 'here'), el: 'nav-new-machine' },
  { label: 'Datasets on the Map', spec: 'canvas', el: 'nav-new-map' },
]
/** Where every New workspace button opens (the top bar, the + on the tab row, My Workspaces): the three doors. */
export const NEW_HOME = 'new'

/** What the top bar and the strip under it draw for the page in view (navModel's rows):
 *  `places` My Workspaces, New workspace, Harnesses, Machines, My sessions, Learn; `settings`;
 *  `sections` Overview, Data, Analysis and My work of the workspace in focus, else Overview, Data and Analysis of the
 *  dataset in focus (a page opened with no workspace, or a read-only snapshot, which keeps none), [] with neither;
 *  `strip` the Harnesses section while one of its pages is in view, else null. */
export function topModel({ kind, args = [], dir = null, condition = null, workspace = null, waiting = false }) {
  const d = workspace ? workspace.dir : dir
  const { sections } = navModel({ kind, args, dir: d, condition, workspace, waiting: !d && waiting })
  const by = Object.fromEntries(sections.map((s) => [s.id, s]))
  const add = { ...by.new, spec: NEW_HOME }
  return {
    places: [by.workspaces, add, by.harnesses, by.machines, by.live, by.learn],
    settings: by.settings,
    // while the library loads they are drawn in place, not yet pressable
    sections: workspace || d || waiting ? WORKSPACE_SECTIONS.filter((id) => by[id]).map((id) => (d ? by[id] : { ...by[id], spec: null, wait: true })) : [],
    strip: sectionOf(kind, args) === 'harnesses' ? by.harnesses : null,
  }
}

/** Old and other names of pages, kept findable in ⌘K and the glossary (no word is retired).
 *  `now` is the page's name today; `spec(dir, cs)` opens it, or null when the name is of a control; `act`
 *  names a control ⌘K opens instead ('scope': the model, harness and oracle menu). The 0.6.0 names come from
 *  HANDOUT.md, docs/GUIDE.md and docs/STUDENT_GUIDE.md, which still use them. */
const RUNNER_JOBS = harnessSpec([], 'runs')
export const NAV_ALIASES = [
  { old: 'Results', now: 'Analysis', an: 'family', why: 'the section of numbers was called Results before' },
  { old: 'Family matrix', now: 'Model × harness', an: 'family', why: 'the model × harness grid, now one page with each harness against the baseline and the two-factor fit' },
  { old: 'Condition matrix', now: 'Model × harness', an: 'family', why: 'an earlier name for the model × harness grid' },
  { old: 'Matrix', now: 'Model × harness', an: 'family', why: 'short name for the model × harness grid' },
  { old: 'Comparison', now: 'Model × harness › Against the baseline', an: 'delta', why: 'each harness against the baseline, a tab of Model × harness' },
  { old: 'Change vs baseline', now: 'Model × harness › Against the baseline', an: 'delta', why: 'what the Comparison tab shows: each harness against the baseline' },
  { old: 'Patterns', now: 'Trajectory features', an: 'features', why: 'the page lists step patterns that go with failure' },
  { old: 'Experiment', now: 'Model × harness › Variance and holds', an: 'fit', why: 'the two-factor fit, a tab of Model × harness' },
  { old: 'Model vs harness', now: 'Model × harness › Variance and holds', an: 'fit', why: 'the two-factor fit: how much is the model, how much the harness' },
  { old: 'Run setup', now: 'Harnesses › Experiments', spec: harnessSpec([], 'experiments'), why: 'planning many runs of a dataset is part of Experiments, under Harnesses' },
  { old: 'Many runs', now: 'Harnesses › Experiments', spec: harnessSpec([], 'experiments'), why: 'plan many runs at once (models × harnesses × tasks)' },
  { old: 'Recent runs', now: 'Runner jobs', spec: RUNNER_JOBS, why: 'the jobs this computer’s runner was given; a dataset’s runs are under Data › Runs' },
  { old: 'Set up a run', now: 'One run', spec: 'harnesses', why: 'the Harnesses view that runs one harness, model and task' },
  { old: 'App copies', now: 'Fixed harnesses', spec: 'shallowCards', why: 'TraceHarness copies of six coding apps\' prompts and tools' },
  { old: 'Build from blocks', now: 'Build a harness', spec: 'blocks', why: 'stack the blocks of a harness yourself' },
  { old: 'Customize minimal harness', now: 'Advanced settings', spec: makeSpec('blocks', 'customize'), why: 'Customize is now inside One run › Advanced settings, with its search and saved harnesses' },
  { old: 'Customize', now: 'Advanced settings', spec: makeSpec('blocks', 'customize'), why: 'Customize is now inside One run › Advanced settings' },
  { old: 'Trajectories', now: 'Runs', ds: 'field', why: 'the list of every run' },
  { old: 'Trajectory explorer', now: 'Tasks', ds: 'tasks', why: 'every task with all its runs side by side' },
  { old: 'Canvas', now: 'Map', spec: 'canvas', why: '0.6.0’s Canvas: the node map of datasets, models and conditions, behind New workspace › Load existing data' },
  { old: 'Home', now: 'My Workspaces', spec: 'workspaces', why: 'the page the console opens on; the old Home is About TraceHarness, in Help' },
  { old: 'Datasets', now: 'New workspace › Load existing data', spec: 'home', why: 'every dataset on this computer, to load into a workspace' },
  { old: 'Answer 6 questions', now: 'Guide me', spec: 'harnesses', why: 'the One run button that changes 4 settings of this harness from six answers' },
  { old: 'App menu', now: 'More actions', spec: null, why: 'the ⋯ button in the top bar: panels, view, Student Lab, Settings' },
  { old: 'Compare one prompt across the six TraceHarness shells', now: 'One prompt, six shells', spec: 'shallowApply', why: 'preview one prompt in each of the six fixed harnesses' },
  { old: 'Add data', now: 'New workspace', spec: 'new', why: 'bring runs in: load data on this computer, import a dataset or record a session' },
  { old: 'Sources & capture', now: 'New workspace', spec: 'new', why: '0.6.0\'s page, as the handout and guide name it: import files, a public sample, session capture, results on disk' },
  { old: 'Import files', now: 'New workspace › Import files', spec: makeSpec('new', 'files'), why: 'session files from another agent harness' },
  { old: 'Public sample', now: 'New workspace › Hugging Face', spec: makeSpec('new', 'hf'), why: 'the Hub\'s trajectory datasets, the catalog and the SWE-agent sample' },
  { old: 'Download a public sample', now: 'New workspace › Hugging Face', spec: makeSpec('new', 'hf'), why: 'the handout\'s Sources & capture → Download a public sample: the Hub\'s trajectory datasets, the catalog and the SWE-agent sample' },
  { old: 'Which benchmark?', now: 'New workspace › Hugging Face', spec: makeSpec('new', 'hf', 'benchmark'), why: 'picking a public benchmark from the same catalog' },
  { old: 'Import a dataset', now: 'New workspace › Hugging Face, or Import files', spec: makeSpec('new', 'hf'), why: 'the import door became two: Hugging Face, and Import files for session files on this computer' },
  { old: 'Results on disk', now: 'New workspace › Load existing data', spec: makeSpec('new', 'load'), why: 'the datasets already on this computer' },
  { old: 'Load trajectories', now: 'New workspace', spec: 'new', why: '0.6.0\'s button on Datasets, which opened Sources & capture' },
  { old: LABELS.capture_local, now: 'New workspace › Record a new session', spec: makeSpec('new', 'record', 'manage'), why: 'your own coding-agent sessions on this computer: the watcher, the captured sessions' },
  { old: 'Capture sessions', now: 'New workspace › Record a new session', spec: makeSpec('new', 'record', 'manage'), why: 'an earlier name for Session capture' },
  { old: 'status bar', now: 'Change model, harness or oracle', act: 'scope', why: '0.6.0\'s bottom bar: the dataset, model, harness and oracle are now each page\'s Asking line and its Change menu, the panels are in More actions (⋯), the connection is the dot at the top right' },
  { old: 'stand-in', now: 'Fixed harnesses', spec: 'shallowCards', why: 'TraceHarness\'s own copies of coding apps\' prompts and tools; One run lists them as TraceHarness copies' },
  { old: 'native', now: 'Harnesses', spec: 'harnesses', why: 'a native agent is the installed app itself: One run lists it under Native agents' },
  { old: 'grader', now: 'Judge & integrity', an: 'judge', why: 'what grades a run: the oracle against a stronger one, and the LLM judge' },
  { old: 'family', now: 'Model × harness', an: 'family', why: 'every model × harness cell of the dataset, side by side' },
  { old: 'Analysis › Questions', now: 'Overview › Questions', q: true, why: 'the nine questions the Overview’s findings answer, each in full' },
  { old: 'Analysis › Sentinel', now: 'Harnesses › Sentinel', spec: 'sentinel', why: 'the Sentinel watches runs of every dataset, so it is a Harnesses page' },
]

/** The names a page had before, said under its title ("also called"), because the handout and the guides still
 *  use them. The Map (0.6.0's Canvas) has no page header: it says so in its toolbar. */
const ALSO_CALLED = { field: ['Trajectories'], tasks: ['Trajectories'], sources: ['Sources & capture'], capture: ['Sources & capture'] }
/** The doors of New workspace, by the names of the pages they took in. */
const NEW_DOORS = { files: ['Import files', 'Import a dataset'], hf: ['Public sample', 'Which benchmark?', 'Import a dataset'], record: [LABELS.capture_local, 'Sources & capture'], load: ['Results on disk', 'Datasets'] }
export function alsoCalled(kind, args = []) {
  if (kind === 'an' && GRID_VIEWS.includes(anView(args))) return ['Family matrix', 'Comparison', 'Experiment']
  if (kind === 'new') return NEW_DOORS[args[0]] || ['Add data', 'Sources & capture']
  const names = ALSO_CALLED[kind] || []
  return kind === 'sources' && args[0] === 'sample' ? [...names, 'Download a public sample'] : names
}

/** The spec an alias opens for the dataset in focus, or null (a control, or a dataset page with no dataset). */
export function aliasSpec(a, dir, condition) {
  if (a.an) return dir ? rowSpec({ id: a.an, an: a.an }, dir, condition) : null
  if (a.q) return dir ? makeSpec('q', dir) : null
  if (a.ds) return dir ? rowSpec({ id: a.ds === 'field' ? 'runs' : 'tasks' }, dir, condition) : null
  return a.spec || null
}
