import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { verdict, tally, repeatEvidence, tokStats, normRun, normRuns, joinOutcomes, normOverview, resolveCondition, defaultCondition, harnessesRun, harnessFor, sfx, short, fmt,
  isFailureMode, runHandle, prime, peek, invalidate, resetCache, primeError, load, isOnline } from './data'
import { miniRuns, miniOutcomes } from '../../test/rig-testing'

beforeEach(() => resetCache())

describe('verdicts never count unknown as failure', () => {
  const runs = normRuns(miniRuns(), 'mini')
  it('tallies hidden: 11 pass, 4 fail, 1 unknown, rate over the 15 known', () => {
    const t = tally(runs, 'hidden')
    expect(t).toMatchObject({ p: 11, f: 4, u: 1, n: 16, known: 15 })
    expect(t.rate).toBeCloseTo(11 / 15)
  })
  it('switches suite', () => {
    expect(tally(runs, 'strengthened')).toMatchObject({ p: 10, f: 5, u: 1 })
    expect(tally(runs, 'visible')).toMatchObject({ p: 13, f: 3, u: 0 })
    expect(verdict(runs[9], 'hidden')).toBeNull()
  })
  it('rate is null when nothing is known', () => { expect(tally([{ hid: null }]).rate).toBeNull() })
})

describe('normalisation', () => {
  it('keeps missing usage as null and averages only recorded runs', () => {
    const runs = normRuns(miniRuns(), 'mini')
    expect(runs[3].in).toBeNull()
    const t = tokStats(runs)
    expect(t).toMatchObject({ n: 16, rec: 15 })
    expect(tokStats([]).mean).toBeNull()
  })
  it('an imported run (no started_at, wall 0) has cost and wall ABSENT, not $0.00', () => {
    const r = normRun({ run_id: 'real-1', task_id: 't', harness_id: 'h', model: 'm', started_at: '', wall_ms: 0, cost_usd: 0, hidden_pass: false }, 'real')
    expect(r.cost).toBeNull(); expect(r.wall).toBeNull()
    const m = normRun({ run_id: 'x', started_at: '2026', wall_ms: 10, cost_usd: 0 }, 'd')
    expect(m.cost).toBe(0)   // a measured zero stays zero
  })
  it('joins outcomes modes by run id', () => {
    const raw = miniRuns()
    const runs = joinOutcomes(normRuns(raw, 'mini'), miniOutcomes(raw))
    expect(runs[3].mode).toBe('cutoff_no_patch'); expect(runs[3].lastFinish).toBe('length')
    expect(runs[9].mode).toBe('ungraded')
    expect(isFailureMode('ungraded')).toBe(false); expect(isFailureMode('passed')).toBe(false); expect(isFailureMode('wrong_patch')).toBe(true)
  })
  it('uses refreshed rows and verdicts when the outcomes response stays cached', () => {
    const outcomes = { runs: { a: { mode: 'passed' }, b: { mode: 'ungraded' } } }
    const previous = normRuns([{ run_id: 'a', hidden_pass: false }], 'refresh')
    expect(joinOutcomes(previous, outcomes).map((r) => r.id)).toEqual(['a'])
    const refreshed = normRuns([{ run_id: 'a', hidden_pass: true }, { run_id: 'b', hidden_pass: null }], 'refresh')
    const joined = joinOutcomes(refreshed, outcomes)
    expect(joined.map((r) => r.id)).toEqual(['a', 'b'])
    expect(joined[0].hid).toBe(true)
    expect(joined[1].mode).toBe('ungraded')
    expect(joinOutcomes([refreshed[1]], outcomes).map((r) => r.id)).toEqual(['b'])
    expect(joinOutcomes([], outcomes)).toEqual([])
  })
  it('updates outcome fields without replacing the current run verdict', () => {
    const runs = normRuns([{ run_id: 'a', hidden_pass: true }], 'refresh')
    expect(joinOutcomes(runs, { runs: { a: { mode: 'ungraded' } } })[0].mode).toBe('ungraded')
    expect(joinOutcomes(runs, { runs: { a: { mode: 'passed', ledger: true } } })[0]).toMatchObject({ hid: true, mode: 'passed', hasLedger: true })
  })
  it('labels mock controls and resolves conditions', () => {
    const ov = normOverview({ results: [{ name: 'a', models: ['mock', 'mock-b'], harnesses: ['x', 'baseline'] }, { name: 'b', models: ['z/m2', 'z/m1'], harnesses: ['x'] }] })
    expect(ov.results.map((r) => r.kind)).toEqual(['mock', 'recorded'])
    expect(defaultCondition(ov.results[0])).toEqual({ model: 'mock', harness: 'baseline' })
    expect(resolveCondition(ov.results[1], 'm2', 'nope')).toEqual({ dir: 'b', model: 'z/m2', harness: 'x' })
    expect(resolveCondition(ov.results[1], null, null)).toEqual({ dir: 'b', model: 'z/m1', harness: 'x' })
    // with per-model counts the dataset opens on its biggest model, not the first name (a 1,000-run
    // SWE-agent sample adds llama-405b with a few runs, which sorts before llama-70b)
    const sw = normOverview({ results: [{ name: 's', models: ['swe-agent-llama-405b', 'swe-agent-llama-70b', 'swe-agent-llama-8b'], harnesses: ['swe-agent'],
      model_runs: { 'swe-agent-llama-405b': 28, 'swe-agent-llama-70b': 900, 'swe-agent-llama-8b': 72 } }] })
    expect(defaultCondition(sw.results[0])).toEqual({ model: 'swe-agent-llama-70b', harness: 'swe-agent' })
  })
  it('carries availability and the source of the date, and never invents either (SPEC 4.7, 4.8)', () => {
    const ov = normOverview({ results: [
      { name: 'a', models: ['z/m'], harnesses: ['x'], availability: ['school'], updated: '2026-03-01T10:00:00Z', updated_source: 'runs' },
      { name: 'b', models: ['z/m'], harnesses: ['x'], availability: [], updated: null, updated_source: 'unknown' },
      { name: 'c', models: ['z/m'], harnesses: ['x'] },
      { name: 'd', models: ['z/m'], harnesses: ['x'], availability: ['school', 'elsewhere', 7], updated_source: 'guessed' },
    ] })
    expect(ov.results.map((r) => r.availability)).toEqual([['school'], [], null, ['school']])
    expect(ov.results.map((r) => r.updated_source)).toEqual(['runs', 'unknown', null, null])
    expect(ov.results.map((r) => r.updated)).toEqual(['2026-03-01T10:00:00Z', '', '', ''])
  })
  it('short names and run handles', () => {
    expect(short('openai/gpt-5.6-luna')).toBe('gpt-5.6-luna'); expect(short('mock')).toBe('mock')
    expect(sfx('20260909-033945-c95aff')).toBe('c95aff'); expect(sfx('real-0001-x')).toBe('real-0001-x')
    expect(runHandle({ id: '20260909-033945-c95aff' })).toBe('c95aff')
  })
  it('formats honestly', () => {
    expect(fmt.pct(null)).toBe('—'); expect(fmt.pct(0.953125)).toBe('95.3%'); expect(fmt.pp(-0.142)).toBe('−14.2pp')
    expect(fmt.usd(0)).toBe('$0.0000'); expect(fmt.usd(null)).toBe('—'); expect(fmt.usd(32722.514, 2)).toBe('$32,722.51'); expect(fmt.int(1632)).toBe('1,632')
  })
})

describe('cache', () => {
  it('prime / peek / invalidate', () => {
    prime({ '/overview': { results: [] } })
    expect(peek('/overview')).toEqual({ results: [] })
    invalidate('/over')
    expect(peek('/overview')).toBeUndefined()
  })
  it('load() always resolves, even for a failed path', async () => {
    primeError('/bad', 'boom')
    await expect(load('/bad')).resolves.toBeUndefined()
  })
})

describe('connection: a stopped server is noticed, and a restarted one heals the workbench', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetCache() })
  const answer = (body, status = 200) => ({ ok: status < 400, status, statusText: 'x', headers: { get: () => 'application/json' }, json: async () => body })
  it('nobody listening marks it down; any HTTP answer, even a 404, marks it up and drops what failed', async () => {
    resetCache()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    expect(await load('/results/a/runs')).toBeUndefined()
    expect(isOnline()).toBe(false)
    expect(peek('/results/a/runs')).toBeUndefined()
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).includes('/nope') ? answer({ detail: 'no' }, 404) : answer([1, 2]))))
    expect(await load('/nope')).toBeUndefined()        // a 404 is the server answering
    expect(isOnline()).toBe(true)
    // the path that failed while the server was down was dropped, so it is fetched afresh
    expect(await load('/results/a/runs')).toEqual([1, 2])
  })
  it('an HTTP error alone never reports the server as down', async () => {
    resetCache()
    vi.stubGlobal('fetch', vi.fn(async () => answer({ detail: 'boom' }, 500)))
    await load('/overview')
    expect(isOnline()).toBe(true)
  })
})


describe('repeat evidence counts condition/task slots with two known selected-suite grades', () => {
  const attempt = (task, hid, extra = {}) => ({ task, model: 'm', harness: 'h', hid, vis: null, str: null, ...extra })
  it('does not pool singleton tasks across conditions or count unknowns as agreement', () => {
    expect(repeatEvidence([
      attempt('same-task', true), attempt('same-task', false, { model: 'other' }),
      attempt('same-task', true, { harness: 'other' }), attempt('unknown', null),
    ])).toMatchObject({ total: 4, eligible: 0, excluded: 4, mixed: 0, unknown: 1, rate: null })
  })
  it.each([['hidden', 'hid'], ['visible', 'vis'], ['strengthened', 'str']])('uses only known %s grades and the eligible denominator', (oracle, key) => {
    const evidence = repeatEvidence([
      attempt('mixed', null, { [key]: true }), attempt('mixed', null, { [key]: false }),
      attempt('agree', null, { [key]: true }), attempt('agree', null, { [key]: true }),
      attempt('agree', null), attempt('single', null, { [key]: false }),
    ], oracle)
    expect(evidence).toMatchObject({ total: 3, eligible: 2, excluded: 1, mixed: 1, unknown: 1, rate: .5 })
    expect(evidence.coverage).toBe(`2 of 3 tasks eligible (at least two ${oracle}-oracle grades); 1 excluded; 1 ungraded run.`)
  })
})

describe('a dataset opens on a model and harness that ran together', () => {
  // each model ran under some harnesses only; the step budget is part of the harness id
  const sparse = () => normOverview({ results: [{ name: 's', models: ['acme/beta', 'acme/gamma'], harnesses: ['cu@150', 'pg@150', 'pg@300'],
    model_runs: { 'acme/beta': 12, 'acme/gamma': 15 },
    condition_runs: [['acme/beta', 'cu@150', 12], ['acme/gamma', 'pg@150', 5], ['acme/gamma', 'pg@300', 10]] }] }).results[0]
  it('opens on the biggest model under the harness it ran most, never a pair with no runs', () => {
    expect(defaultCondition(sparse())).toEqual({ model: 'acme/gamma', harness: 'pg@300' })
  })
  it('lists the harnesses a model ran under, most runs first, with their counts', () => {
    expect(harnessesRun(sparse(), 'acme/gamma')).toEqual([['pg@300', 10], ['pg@150', 5]])
    expect(harnessesRun(sparse(), 'acme/beta')).toEqual([['cu@150', 12]])
    expect(harnessesRun(sparse(), 'nobody')).toEqual([])
  })
  it('keeps a harness the model ran under, else moves to the one it ran most', () => {
    expect(harnessFor(sparse(), 'acme/gamma', 'pg@150')).toBe('pg@150')
    expect(harnessFor(sparse(), 'acme/gamma', 'cu@150')).toBe('pg@300')
    expect(harnessFor(sparse(), 'acme/gamma', null)).toBe('pg@300')
  })
  it('prefers baseline when the model ran under it', () => {
    const row = normOverview({ results: [{ name: 'b', models: ['m'], harnesses: ['baseline', 'x'], model_runs: { m: 9 },
      condition_runs: [['m', 'baseline', 2], ['m', 'x', 7]] }] }).results[0]
    expect(defaultCondition(row)).toEqual({ model: 'm', harness: 'baseline' })
  })
  it('a summary without pair counts keeps the earlier choice, and malformed counts are dropped', () => {
    const old = normOverview({ results: [{ name: 'o', models: ['m'], harnesses: ['baseline', 'x'] }] }).results[0]
    expect(defaultCondition(old)).toEqual({ model: 'm', harness: 'baseline' })
    expect(harnessFor(old, 'm', 'x')).toBe('x')
    const bad = normOverview({ results: [{ name: 'b', models: ['m'], harnesses: ['h'], condition_runs: [['m', 'h', -1], 'x', ['m', 3, 2], ['m', 'h', 4]] }] }).results[0]
    expect(bad.condition_runs).toEqual([['m', 'h', 4]])
  })
})
