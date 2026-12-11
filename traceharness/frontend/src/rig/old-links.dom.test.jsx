// @vitest-environment jsdom
/* Old links keep working: every registered route kind, and
   every legacy address App.jsx rewrites, opens a real page (a retired one its new home, redirects.js), and the
   top bar marks that page's home (with no workspace open, a workspace's own page marks its section and page in the strip
   of the dataset in focus). */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import App, { legacyToRig } from '../App'
import { renderRig, resetRig } from '../../test/rig-testing'
import { listViews, getView } from './registry'
import { doorsOf } from './redirects'
import { homeOf, NAV_BY_ID } from './navTree'
import { parseSpec } from './route'

afterEach(resetRig)

/** One address per registered kind, plus the other views a kind has (an analysis view, a Harnesses view). */
const SAMPLES = {
  home: ['home'], ds: ['ds:mini', 'ds:mini:beta-2:terse'],
  start: ['start'],
  an: ['family', 'outcomes', 'tokens', 'delta', 'features', 'judge', 'fit', 'report', 'setup'].map((v) => `an:mini:${v}`),
  q: ['q:mini', 'q:mini:grader'], tasks: ['tasks:mini'], task: ['task:mini:alpha-1:baseline:t1', 'task:mini:alpha-1:baseline:t1:1'],
  lanes: ['lanes:mini:alpha-1:baseline:t1'],
  field: ['field:mini'], run: ['run:a00003'], span: ['span:a00003:1'], cmp: ['cmp:a00000:a00001', 'cmp'], fork: ['fork:a00000'], paused: ['paused'],
  harnesses: ['harnesses', 'harnesses:view:experiments', 'harnesses:view:versions', 'harnesses:view:file', 'harnesses:view:runs'],
  shallowWizard: ['shallowWizard'], shallowCards: ['shallowCards'], blocks: ['blocks', 'blocks:customize'], shallowApply: ['shallowApply'],
  sources: ['sources', 'sources:sample', 'sources:disk', 'sources:import', 'sources:capture'], capture: ['capture'], recommend: ['recommend'],
  sentinel: ['sentinel'], live: ['live', 'live:ls0123456789abcdef'], canvas: ['canvas'], settings: ['settings'], guide: ['guide', 'guide:learn', 'guide:glossary'], package: ['package'],
  workspaces: ['workspaces'], new: ['new', 'new:load', 'new:files', 'new:hf', 'new:hf:benchmark', 'new:import', 'new:import:file', 'new:import:benchmark', 'new:record', 'new:record:manage', 'new:name:mini:load'], ws: ['ws:w-000000000001'], machine: ['machine:here', 'machine:rocco', 'machine'],
}

/** The retired addresses and the page each opens now: the Add data pages are the doors of New workspace, Run setup
 *  is part of Harnesses › Experiments (with its dataset as c=). */
const MOVED_TO = {
  sources: 'new:files', 'sources:import': 'new:files', 'sources:sample': 'new:hf', recommend: 'new:hf:benchmark',
  'new:import': 'new:hf', 'new:import:file': 'new:files', 'new:import:benchmark': 'new:hf:benchmark',
  capture: 'new:record:manage', 'sources:capture': 'new:record:manage', 'sources:disk': 'new:load',
  'an:mini:setup': 'harnesses:view:experiments', home: 'new:load',
}
const HASH_NOW = { 'an:mini:setup': '#/rig/harnesses:view:experiments?c=mini' }
// an Add data page goes to its door once New workspace draws it; the stand-in page (views/workspaces.jsx) draws none
const DOORS = doorsOf(getView('new'))
const DOOR_OF = { 'new:hf': 'hf', 'new:hf:benchmark': 'hf', 'new:files': 'files', 'new:record:manage': 'record', 'new:load': 'load' }
const now = (spec) => { const to = MOVED_TO[spec]; return to && (!DOOR_OF[to] || DOORS.includes(DOOR_OF[to])) ? to : spec }
const hashNow = (spec) => (now(spec) !== spec && HASH_NOW[spec]) || '#/rig/' + now(spec)

/** The labels the top bar and the strip under it mark for a page: its place, and its page in the strip (Harnesses, and a
 *  workspace's own sections, drawn for the dataset in focus with no workspace open); 'Help' for a frame page. */
function expectedMark(spec) {
  const { kind, args } = parseSpec(spec)
  const h = homeOf(kind, args)
  if (!h) return undefined
  if (h.frame) return h.frame.startsWith('Help') ? ['Help'] : []
  const s = NAV_BY_ID[h.section]
  const c = h.child && s.children.find((x) => x.id === h.child)
  return c ? [s.label, c.label] : [s.label]
}
const marked = () => [...document.querySelectorAll('[data-el="topbar"] [aria-current], .rg-wsnav [aria-current]')].map((b) => b.getAttribute('aria-label'))

function expectOpens(container, spec) {
  const doc = container.querySelector('.rg-doc')
  expect(doc, spec).toBeTruthy()
  expect(container.querySelector('[data-el="pending-view"]'), spec).toBeFalsy()
  expect(container.textContent, spec).not.toMatch(/This view failed while drawing/)
  return doc
}

describe('every registered kind still opens at its address', () => {
  it('has a sample address for every registered kind (a new kind must be added here)', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(listViews().map((v) => v.kind).sort())
  })
  const all = Object.values(SAMPLES).flat()
  it.each(all)('%s opens and the top bar marks its home', (spec) => {
    const { container } = renderRig('#/rig/' + spec)
    const doc = expectOpens(container, spec)
    expect(doc.dataset.spec).toBe(now(spec))
    expect(location.hash).toBe(hashNow(spec))
    const want = expectedMark(now(spec))
    expect(want, spec).not.toBeUndefined()
    expect(marked(), spec).toEqual(want)
  })
})

/* Every `case` label of legacyToRig, with one hash that reaches it. The list is checked against App.jsx. */
const LEGACY = [
  ['', 'workspaces'], ['#/home', 'home'], ['#/studies', 'home'], ['#/new', 'home'],
  ['#/workspace?dataset=mini', 'ds:mini'], ['#/designs/x?dataset=mini', 'ds:mini'], ['#/workspace', 'home'],
  ['#/s/mini', 'ds:mini'], ['#/s/mini/family', 'an:mini:family'], ['#/s/mini/overview', 'ds:mini'], ['#/s/mini/run', 'an:mini:setup'],
  ['#/s/mini/new', 'an:mini:setup'], ['#/s/mini/measure', 'an:mini:outcomes'], ['#/s/mini/attribute', 'an:mini:delta'],
  ['#/s/mini/judge', 'an:mini:judge'], ['#/s/mini/experiment', 'an:mini:fit'], ['#/s/mini/close', 'an:mini:report'],
  ['#/field/mini', 'field:mini'], ['#/field/mini?run=a00003', 'run:a00003'],
  ['#/run/mini/a00003', 'run:a00003'], ['#/spans/mini/a00003', 'run:a00003'], ['#/span/mini/a00003/1', 'span:a00003:1'],
  ['#/compare/mini/a00000/a00001', 'cmp:a00000:a00001'], ['#/compare/mini', 'field:mini'], ['#/fork/mini/a00000', 'fork:a00000'],
  ['#/load', 'sources'], ['#/start', 'guide'], ['#/fixed', 'shallowCards'], ['#/minimal', 'shallowWizard'], ['#/customize', 'blocks:customize'],
  ['#/canvas', 'canvas'], ['#/sentinel', 'sentinel'], ['#/sources', 'sources'], ['#/capture', 'capture'], ['#/settings', 'settings'], ['#/package', 'package'],
  ['#/no-such-page', 'home'],
]

describe('every App.jsx rewrite still lands on a page', () => {
  it('names every case of legacyToRig', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/App.jsx'), 'utf8')   // vitest runs from the frontend folder
    const body = src.slice(src.indexOf('export function legacyToRig'), src.indexOf('function normalise'))
    const cases = [...body.matchAll(/case '([^']+)'/g)].map((m) => m[1])
    const steps = [...src.matchAll(/^\s+(\w+): (?:'[a-z]+'|null),?/gm)].map((m) => m[1])
    const covered = new Set(LEGACY.map(([h]) => h.replace(/^#\/?/, '').split(/[/?]/)[0]))
    for (const c of cases) expect(covered.has(c), `case '${c}'`).toBe(true)
    const stepCovered = new Set(LEGACY.filter(([h]) => h.startsWith('#/s/mini/')).map(([h]) => h.split('/')[3]))
    for (const s of ['family', 'overview', 'run', 'new', 'measure', 'attribute', 'judge', 'experiment', 'close']) expect(stepCovered.has(s), s).toBe(true)
    expect(steps.length).toBeGreaterThan(0)
  })
  it.each(LEGACY)('%s opens %s', (from, spec) => {
    expect(legacyToRig(from)).toBe('#/rig/' + spec)
    const { container } = renderRig(from || '#/', { Root: App })
    expect(location.hash).toBe(hashNow(spec))
    expectOpens(container, now(spec))
    expect(marked(), from).toEqual(expectedMark(now(spec)))
  })
})
