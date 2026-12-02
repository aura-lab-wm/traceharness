import { describe, expect, it } from 'vitest'
import { redirectSpec, redirectRoute, MOVED, doorsOf } from './redirects'
import { parseHash, toHash } from './route'

describe('retired addresses go to their new home', () => {
  it.each([
    ['sources', 'new:files'], ['sources:import', 'new:files'], ['sources:sample', 'new:hf'], ['recommend', 'new:hf:benchmark'],
    ['new:import', 'new:hf'], ['new:import:hf', 'new:hf'], ['new:import:file', 'new:files'], ['new:import:benchmark', 'new:hf:benchmark'],
    ['capture', 'new:record:manage'], ['sources:capture', 'new:record:manage'], ['sources:disk', 'new:load'],
  ])('%s → %s', (from, to) => {
    expect(redirectSpec(from)).toEqual({ spec: to })
  })
  it('Run setup opens Experiments under Harnesses, on Run setup (plan), with its dataset and condition in focus', () => {
    expect(redirectSpec('an:mini:setup:beta-2:terse')).toEqual({ spec: 'harnesses:plan:view:experiments', cond: { dir: 'mini', model: 'beta-2', harness: 'terse' } })
    expect(redirectSpec('an:mini:setup')).toEqual({ spec: 'harnesses:plan:view:experiments', cond: { dir: 'mini', model: null, harness: null } })
  })
  it('an Add data page waits for its door: until New workspace draws it, the old page opens as it is', () => {
    expect(redirectSpec('sources', [])).toBeNull()
    expect(redirectSpec('capture', ['import'])).toBeNull()
    expect(redirectSpec('capture', ['record'])).toEqual({ spec: 'new:record:manage' })
    expect(redirectSpec('an:mini:setup', []).spec).toBe('harnesses:plan:view:experiments')
    expect(redirectRoute(parseHash('#/rig/sources+recommend'), []).changed).toBe(false)
  })
  it('the doors drawn: the ones a view names, none for the stand-in page, all four for the New workspace flow', () => {
    expect(doorsOf(null)).toEqual([])
    expect(doorsOf({ file: './views/workspaces.jsx' })).toEqual([])
    expect(doorsOf({ file: './views/new.jsx' })).toEqual(['load', 'files', 'hf', 'record'])
    expect(doorsOf({ file: './views/new.jsx', doors: ['hf'] })).toEqual(['hf'])
  })
  it('every current address is left alone', () => {
    for (const s of ['workspaces', 'new', 'new:files', 'new:hf', 'new:hf:benchmark', 'new:record:manage', 'new:load', 'new:name:mini:hf', 'new:name:mini:import', 'start', 'canvas', 'ds:mini', 'an:mini:family', 'an:mini:delta', 'an:mini:fit', 'an:mini:report',
      'q:mini', 'harnesses:view:runs', 'settings', 'guide:learn', 'ws:w-000000000001', 'field:mini', 'run:a1', 'sentinel'])
      expect(redirectSpec(s), s).toBeNull()
  })
  it('the map names every retired address once', () => {
    expect(MOVED.map(([from]) => from)).toEqual(['sources', 'sources:import', 'sources:sample', 'recommend', 'new:import', 'new:import:file', 'new:import:benchmark', 'capture', 'sources:capture', 'sources:disk', 'home[:<sort and kind>]', 'an:<dir>:setup[:<model>:<harness>]'])
  })
  it('Datasets, with or without its sort and kind, is the load door: one list of the datasets', () => {
    expect(redirectSpec('home')).toEqual({ spec: 'new:load' })
    expect(redirectSpec('home:sort.runs,kind.mock')).toEqual({ spec: 'new:load:sort.runs,kind.mock' })   // the list opens as it said
    expect(redirectSpec('home', ['import', 'record'])).toBeNull()
  })
})

describe('a whole route', () => {
  it('rewrites every pane, keeps one tab of a page held twice, and leaves w= as it was', () => {
    const r = parseHash('#/rig/ds:mini+sources+sources:import+!capture|sources:sample+recommend?w=w-000000000001')
    const { route, changed } = redirectRoute(r)
    expect(changed).toBe(true)
    expect(route.panes).toEqual([{ tabs: ['ds:mini', 'new:files', 'new:record:manage'], active: 2 }, { tabs: ['new:hf', 'new:hf:benchmark'], active: 0 }])
    expect(route.w).toBe('w-000000000001')
  })
  it('the condition of an old Run setup address becomes c=', () => {
    const { route } = redirectRoute(parseHash('#/rig/an:mini:setup:beta-2:terse'))
    expect(toHash(route)).toBe('#/rig/harnesses:plan:view:experiments?c=mini:beta-2:terse')
  })
  it('a route with nothing retired is returned as it is', () => {
    const r = parseHash('#/rig/ds:mini+an:mini:delta')
    expect(redirectRoute(r)).toEqual({ route: r, changed: false })
  })
})
