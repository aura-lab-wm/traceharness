import { describe, expect, it } from 'vitest'
import { NAV, NAV_ALIASES, FRAME_KINDS, homeOf, navModel, sectionOf } from './navTree'
import { listViews } from './registry'
import { parseSpec } from './route'

const ids = (m) => m.sections.map((s) => s.id)
const kids = (m, id) => m.sections.find((s) => s.id === id).children.map((c) => c.id)
const cond = { dir: 'mini', model: 'acme/beta-2', harness: 'terse' }
const ws = { id: 'w-0123456789ab', name: 'Mini study', dir: 'mini' }

describe('the left list: shared places, then the workspace in focus', () => {
  it('lists My Workspaces and New workspace, the four sections of the workspace, then Harnesses, Learn and Settings', () => {
    expect(NAV.map((s) => s.label)).toEqual(['My Workspaces', 'New workspace', 'Overview', 'Data', 'Analysis', 'My work', 'Harnesses', 'Machines', 'My sessions', 'Learn', 'Settings'])
    expect(NAV.filter((s) => s.dataset).map((s) => s.id)).toEqual(['overview', 'data', 'results', 'work'])
  })
  it('Overview comes first, a page of its own; Data and Results hold one job each; My work is the canvas alone', () => {
    const rows = (id) => NAV.find((s) => s.id === id).children.map((c) => c.label)
    expect(rows('overview')).toEqual([])
    expect(rows('data')).toEqual(['Tasks', 'Runs'])
    expect(rows('results')).toEqual(['Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report'])
    expect(rows('work')).toEqual([])
    expect(NAV.find((s) => s.id === 'work').ws).toBe(true)   // only a saved workspace has a canvas
  })
  it('Harnesses holds Run (One run, Experiments, Runner jobs, Sentinel) and Make a harness; Run setup is no row of its own', () => {
    const h = NAV.find((s) => s.id === 'harnesses')
    expect(h.children.map((c) => [c.group, c.label])).toEqual([
      ['Run', 'One run'], ['Run', 'Experiments'], ['Run', 'Runner jobs'], ['Run', 'Early warning (Sentinel)'],
      ['Make a harness', 'Build a harness'],
      ['Make a harness', 'Saved versions'],
    ])
  })
  it('no row is left for Add data, Results on disk, Datasets, the Map or the old Home', () => {
    const labels = NAV.flatMap((s) => [s.label, ...s.children.map((c) => c.label)])
    for (const gone of ['Add data', 'Import files', 'Public sample', 'Results on disk', 'Which benchmark?', 'Datasets', 'Map', 'Home', 'Run setup', 'Recent runs', 'Family matrix', 'Comparison', 'Experiment'])
      expect(labels, gone).not.toContain(gone)
  })
  it('keeps the old data-el ids where the row still exists', () => {
    const m = navModel({ kind: 'an', args: ['mini', 'outcomes'], dir: 'mini', condition: cond })
    const sec = (id) => m.sections.find((s) => s.id === id)
    const kid = (s, id) => sec(s).children.find((c) => c.id === id).el
    expect(sec('overview').el).toBe('nav-overview outline-overview')
    expect(kid('data', 'tasks')).toBe('outline-tasks nav-tasks')
    expect(kid('data', 'runs')).toBe('outline-runs nav-runs')
    expect(sec('harnesses').el).toBe('nav-harnesses')
    expect(kid('results', 'family')).toBe('outline-family')
    expect(kid('results', 'features')).toBe('outline-features')
    expect(kid('results', 'report')).toBe('outline-report')
    expect(kid('harnesses', 'sentinel')).toBe('nav-sentinel')
    const w = navModel({ kind: 'ws', args: [ws.id], dir: 'mini', condition: cond, workspace: ws })
    expect(w.sections.find((s) => s.id === 'work').el).toBe('nav-work nav-ws-canvas')
    expect(kid('harnesses', 'runs')).toContain('nav-recent-runs')
    expect(kid('harnesses', 'experiments')).toContain('nav-run-setup')
  })
})

describe('every page has one home', () => {
  it('every registered view kind has a home in the left list or the frame', () => {
    for (const v of listViews()) {
      const h = homeOf(v.kind, [])
      expect(h, v.kind).toBeTruthy()
      if (h.section) expect(NAV.some((s) => s.id === h.section), v.kind).toBe(true)
      else expect(Object.keys(FRAME_KINDS), v.kind).toContain(v.kind)
    }
  })
  it('a kind with no home is caught (the check is not vacuous)', () => {
    expect(homeOf('no-such-kind', [])).toBeNull()
  })
  it('each section owns the kinds and analysis views that belong to it', () => {
    const table = [
      ['workspaces', [], 'workspaces'],
      ['new', [], 'new'], ['new', ['import'], 'new'], ['home', [], 'new'], ['canvas', [], 'new'],
      ['sources', [], 'new'], ['sources', ['sample'], 'new'], ['capture', [], 'new'], ['recommend', [], 'new'],
      ['ds', ['mini'], 'overview'], ['tasks', ['mini'], 'data'], ['task', ['mini', 'm', 'h', 't1'], 'data'], ['lanes', ['mini', 'm', 'h', 't1'], 'data'],
      ['field', ['mini'], 'data'], ['run', ['a'], 'data'], ['span', ['a', '1'], 'data'], ['cmp', ['a', 'b'], 'data'], ['fork', ['a'], 'data'],
      ['an', ['mini'], 'results'], ['an', ['mini', 'family'], 'results'], ['an', ['mini', 'delta'], 'results'], ['an', ['mini', 'fit'], 'results'],
      ['an', ['mini', 'outcomes'], 'results'], ['an', ['mini', 'tokens'], 'results'], ['an', ['mini', 'judge'], 'results'],
      ['ws', ['w-0123456789ab'], 'work'], ['q', ['mini'], 'overview'], ['q', ['mini', 'grader'], 'overview'], ['sentinel', [], 'harnesses'],
      ['an', ['mini', 'features'], 'results'], ['an', ['mini', 'report'], 'results'],
      ['an', ['mini', 'setup'], 'harnesses'], ['paused', [], 'harnesses'],
      ['harnesses', [], 'harnesses'], ['shallowCards', [], 'harnesses'], ['shallowWizard', [], 'harnesses'], ['shallowApply', [], 'harnesses'], ['blocks', [], 'harnesses'], ['blocks', ['customize'], 'harnesses'],
      ['guide', ['learn'], 'learn'], ['package', [], 'learn'], ['settings', [], 'settings'], ['live', [], 'live'], ['live', ['ls0123456789abcdef'], 'live'], ['machine', ['here'], 'machines'], ['machine', ['rocco'], 'machines'],
    ]
    for (const [kind, args, want] of table) expect(sectionOf(kind, args), `${kind}:${args.join(':')}`).toBe(want)
    expect(sectionOf('start', [])).toBeNull()
    expect(homeOf('start', [])).toEqual({ frame: 'Help › About TraceHarness' })
  })
  it('the three views of Model × harness are one row', () => {
    for (const v of ['family', 'delta', 'fit']) expect(homeOf('an', ['mini', v]), v).toEqual({ section: 'results', child: 'family' })
    expect(homeOf('an', ['mini', 'setup'])).toEqual({ section: 'harnesses', child: 'experiments' })
    expect(homeOf('ws', ['w-0123456789ab'])).toEqual({ section: 'work', child: null })
    expect(homeOf('sentinel', [])).toEqual({ section: 'harnesses', child: 'sentinel' })
    expect(homeOf('q', ['mini'])).toEqual({ section: 'overview', child: null })
    expect(homeOf('paused', [])).toEqual({ section: 'harnesses', child: 'runs' })
  })
})

describe('the model the list draws', () => {
  it('the groups of the workspace are open; another section only while it holds the page', () => {
    const m = navModel({ kind: 'an', args: ['mini', 'outcomes', 'beta-2', 'terse'], dir: 'mini', condition: cond })
    // no saved workspace: no My work
    expect(ids(m)).toEqual(['workspaces', 'new', 'overview', 'data', 'results', 'harnesses', 'machines', 'live', 'learn', 'settings'])
    expect(m.sections.filter((s) => s.open).map((s) => s.id)).toEqual(['data', 'results'])
    const r = m.sections.find((s) => s.id === 'results')
    expect(r.has).toBe(true)
    expect(r.on).toBe(false)       // the child row is the page; the section only contains it
    expect(r.children.filter((c) => c.on).map((c) => c.id)).toEqual(['outcomes'])
    const h = navModel({ kind: 'harnesses', args: ['view', 'runs'], dir: 'mini', condition: cond })
    expect(h.sections.filter((s) => s.open).map((s) => s.id)).toEqual(['data', 'results', 'harnesses'])
  })
  it('Comparison and Experiment mark the Model × harness row', () => {
    for (const v of ['family', 'delta', 'fit']) {
      const m = navModel({ kind: 'an', args: ['mini', v], dir: 'mini', condition: cond })
      expect(m.sections.find((s) => s.id === 'results').children.filter((c) => c.on).map((c) => c.id), v).toEqual(['family'])
    }
  })
  it('a group the reader closed stays closed, and still shows the row of the page in view', () => {
    const m = navModel({ kind: 'an', args: ['mini', 'judge'], dir: 'mini', condition: cond, expanded: { results: false } })
    const a = m.sections.find((s) => s.id === 'results')
    expect(a.open).toBe(false)
    expect(a.children.filter((c) => c.on).map((c) => c.id)).toEqual(['judge'])
  })
  it('the Harnesses views each mark their own row; Customize marks One run; Run setup marks Experiments', () => {
    const on = (kind, args) => navModel({ kind, args, dir: 'mini', condition: cond }).sections.find((s) => s.id === 'harnesses').children.filter((c) => c.on).map((c) => c.id)
    expect(on('harnesses', [])).toEqual(['one'])
    expect(on('harnesses', ['view', 'experiments'])).toEqual(['experiments'])
    expect(on('harnesses', ['view', 'runs'])).toEqual(['runs'])
    expect(on('harnesses', ['view', 'file'])).toEqual(['one'])       // the configuration file is One run's, reached from it
    expect(on('harnesses', ['view', 'versions'])).toEqual(['versions'])
    expect(on('shallowWizard', [])).toEqual(['build'])        // six questions start a harness on Build a harness
    expect(on('shallowCards', [])).toEqual(['build'])         // an app's copy is a start of Build a harness
    expect(on('blocks', [])).toEqual(['build'])
    expect(on('blocks', ['customize'])).toEqual(['one'])
    expect(on('shallowApply', [])).toEqual(['build'])               // one prompt, six shells: a button of Fixed harnesses
    expect(on('an', ['mini', 'setup'])).toEqual(['experiments'])
  })
  it('rows carry the dataset and condition in focus', () => {
    const m = navModel({ kind: 'workspaces', args: [], dir: 'mini', condition: cond })
    const spec = (id) => m.sections.find((s) => s.id === id).spec
    expect(spec('workspaces')).toBe('workspaces')
    expect(spec('new')).toBe('new')
    expect(spec('overview')).toBe('ds:mini:beta-2:terse')
    expect(spec('data')).toBe('tasks:mini:beta-2:terse')
    expect(spec('results')).toBe('an:mini:family:beta-2:terse')
    expect(spec('harnesses')).toBe('harnesses')
    expect(spec('learn')).toBe('guide:learn')
    expect(spec('settings')).toBe('settings')
    const row = (s, id) => m.sections.find((x) => x.id === s).children.find((c) => c.id === id).spec
    expect(row('data', 'tasks')).toBe('tasks:mini:beta-2:terse')
    expect(row('data', 'runs')).toBe('field:mini:acme/beta-2:terse')
    expect(row('results', 'family')).toBe('an:mini:family:beta-2:terse')
    expect(row('results', 'judge')).toBe('an:mini:judge:beta-2:terse')
    expect(row('results', 'features')).toBe('an:mini:features:beta-2:terse')
    expect(row('results', 'report')).toBe('an:mini:report:beta-2:terse')
    expect(row('harnesses', 'sentinel')).toBe('sentinel')
    expect(row('harnesses', 'experiments')).toBe('harnesses:view:experiments')
    expect(row('harnesses', 'runs')).toBe('harnesses:view:runs')
  })
  it('with a workspace in focus, My work opens its canvas; without one there is no My work', () => {
    const m = navModel({ kind: 'ds', args: ['mini'], dir: 'mini', condition: cond, workspace: ws })
    const a = m.sections.find((s) => s.id === 'work')
    expect(a.spec).toBe('ws:w-0123456789ab')
    expect(kids(m, 'work')).toEqual([])
    expect(ids(navModel({ kind: 'ds', args: ['mini'], dir: 'mini', condition: cond }))).not.toContain('work')
  })
  it('with no dataset, the pages that need one are not listed and the groups lead to My Workspaces', () => {
    const m = navModel({ kind: 'workspaces', args: [], dir: null, condition: null })
    expect(m.sections.find((s) => s.id === 'data').spec).toBe('workspaces')
    expect(kids(m, 'results')).toEqual([])
    expect(kids(m, 'harnesses')).toContain('sentinel')
  })
  it('every row leads to a registered kind', () => {
    const kinds = new Set(listViews().map((v) => v.kind))
    const m = navModel({ kind: 'workspaces', args: [], dir: 'mini', condition: cond, workspace: ws, expanded: { harnesses: true } })
    for (const s of m.sections) {
      expect(kinds.has(parseSpec(s.spec).kind), s.id).toBe(true)
      for (const c of s.children) expect(kinds.has(parseSpec(c.spec).kind), `${s.id}/${c.id}`).toBe(true)
    }
  })
})

describe('old names stay findable', () => {
  it('each renamed or folded page keeps its old name as an alias that leads to the same page', () => {
    const olds = NAV_ALIASES.map((a) => a.old)
    for (const old of ['Results', 'Analysis › Questions', 'Analysis › Sentinel', 'Condition matrix', 'Matrix', 'Family matrix', 'Comparison', 'Experiment', 'Change vs baseline', 'Patterns', 'Model vs harness', 'Many runs', 'Run setup', 'Recent runs', 'Set up a run', 'App copies', 'Build from blocks', 'Customize minimal harness', 'Trajectories', 'Trajectory explorer', 'Canvas', 'Answer 6 questions', 'App menu', 'Home', 'Datasets', 'Add data', 'Import files', 'Public sample', 'Results on disk', 'Which benchmark?'])
      expect(olds, old).toContain(old)
    for (const a of NAV_ALIASES) expect(a.now, a.old).toBeTruthy()
  })
  it('an alias names the page it leads to, by the name the page now uses', () => {
    const now = Object.fromEntries(NAV_ALIASES.map((a) => [a.old, a.now]))
    expect(now['Condition matrix']).toBe('Model × harness')
    expect(now['Set up a run']).toBe('One run')
    expect(now['Customize minimal harness']).toBe('Advanced settings')
    expect(now.Canvas).toBe('Map')
    expect(now['Results on disk']).toBe('New workspace › Load existing data')
    expect(now['Recent runs']).toBe('Runner jobs')
    expect(now.Results).toBe('Analysis')
    expect(now['Analysis › Questions']).toBe('Overview › Questions')
    expect(now['Analysis › Sentinel']).toBe('Harnesses › Sentinel')
  })
})

describe('Results is now Analysis', () => {
  it('the numbers section is called Analysis, and its old name finds it', () => {
    expect(NAV.find((s) => s.id === 'results').label).toBe('Analysis')
    expect(NAV_ALIASES.find((x) => x.old === 'Results')).toMatchObject({ now: 'Analysis', an: 'family' })
    // the live name wins over the old alias for My work; the two pages now under it are their real paths
    for (const gone of ['Analysis', 'Analysis › Trajectory features', 'Analysis › Report']) expect(NAV_ALIASES.some((x) => x.old === gone), gone).toBe(false)
    expect(NAV_ALIASES.some((x) => x.now.startsWith('Results ›'))).toBe(false)
  })
  it('no Learn article, tour or glossary row sends the reader to Results', () => {
    const files = [...Object.entries(import.meta.glob('./learn/articles/*.json', { query: '?raw', import: 'default', eager: true })),
      ...Object.entries(import.meta.glob(['./tours/*.js', './Tour.jsx', './TourOffer.jsx', './learn/glossary.js', './views/start/*.jsx', './views/dataset.jsx', './views/analysis.jsx', './PaletteDialog.jsx'], { query: '?raw', import: 'default', eager: true }))]
    expect(files.length).toBeGreaterThan(10)
    const hits = files.filter(([, t]) => /Results ›|Click Results|Results, then|'Results'|Results holds|'Results ·|its Results page|Results counts/.test(t)).map(([f]) => f)
    expect(hits).toEqual([])
  })
  it('no Learn article points at the strip under the top bar: a workspace\'s pages are in the sidebar', () => {
    const files = Object.entries(import.meta.glob('./learn/articles/*.json', { query: '?raw', import: 'default', eager: true }))
    const hits = files.filter(([, t]) => /under the workspace's tab|strip under the top bar/.test(t)).map(([f]) => f)
    expect(hits).toEqual([])
  })
})
