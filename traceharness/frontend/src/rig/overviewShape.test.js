import { describe, it, expect } from 'vitest'
import { taskGroups, tokenBins, widestGaps, groupRates } from './overviewShape'

const run = (task, rep, hid, tin, out) => ({ task, rep, hid, vis: hid, in: tin, out })

describe('taskGroups', () => {
  it('names a group after the app in the task id: the shared prefix and the trailing number go', () => {
    const g = taskGroups(['osworld-chrome-14', 'osworld-chrome-2', 'osworld-multi-apps-43', 'osworld-multi-apps-7', 'osworld-vs-code-23', 'osworld-vs-code-1'])
    expect(g.map((x) => x.name)).toEqual(['chrome', 'multi-apps', 'vs-code'])
    expect(g[0].tasks).toEqual(['osworld-chrome-2', 'osworld-chrome-14'])
  })
  it('is one unnamed group when the ids carry no app: a few tasks, or one task per name', () => {
    expect(taskGroups(['t1', 't2'])).toEqual([{ name: '', tasks: ['t1', 't2'] }])
    expect(taskGroups(['t01_slugify', 't02_intervals', 't03_ratelimit']).map((x) => x.name)).toEqual([''])
    expect(taskGroups([])).toEqual([])
  })
})

describe('tokenBins', () => {
  it('bins tokens per run on a log scale and keeps pass, fail and ungraded apart', () => {
    const runs = [run('a', 1, true, 900, 100), run('a', 2, false, 99000, 1000), run('b', 1, true, 9000, 1000), run('b', 2, null, 9000, 1000), run('c', 1, true, null, null)]
    const h = tokenBins(runs, 'hidden', 3)
    expect(h.n).toBe(4)
    expect(h.bins).toHaveLength(3)
    expect(h.bins.map((b) => [b.p, b.f, b.u])).toEqual([[1, 0, 0], [1, 0, 1], [0, 1, 0]])
    expect(h.bins[0].lo).toBe(1000)
    expect(h.bins[2].hi).toBe(100000)
    expect(h.max).toBe(2)
  })
  it('is null when fewer than two runs recorded tokens', () => {
    expect(tokenBins([run('a', 1, true, 5, 5)], 'hidden')).toBeNull()
    expect(tokenBins([], 'hidden')).toBeNull()
  })
})

describe('widestGaps', () => {
  it('ranks tasks by costliest ÷ cheapest run and keeps each run with its verdict', () => {
    const rows = [{ t: 'a', l: [run('a', 1, true, 1000, 0), run('a', 2, false, 50000, 0)] },
      { t: 'b', l: [run('b', 1, true, 1000, 0), run('b', 2, true, 2000, 0)] },
      { t: 'c', l: [run('c', 1, true, 1000, 0)] }, { t: 'd', l: [run('d', 1, true, null, null), run('d', 2, true, 5, 5)] }]
    const g = widestGaps(rows, 'hidden', 5)
    expect(g.map((x) => [x.t, x.ratio])).toEqual([['a', 50], ['b', 2]])
    expect(g[0].runs).toEqual([{ rep: 1, tok: 1000, v: true }, { rep: 2, tok: 50000, v: false }])
    expect(widestGaps(rows, 'hidden', 1)).toHaveLength(1)
  })
})

describe('groupRates', () => {
  it('gives each group its pass rate over graded runs, hardest first, with the tasks that pass every run', () => {
    const rows = [{ t: 'x-a-1', o: { p: 1, f: 1, u: 0, known: 2 } }, { t: 'x-a-2', o: { p: 2, f: 0, u: 0, known: 2 } },
      { t: 'x-b-1', o: { p: 2, f: 0, u: 0, known: 2 } }, { t: 'x-b-2', o: { p: 1, f: 0, u: 1, known: 1 } }]
    const r = groupRates(taskGroups(rows.map((x) => x.t)), rows)
    expect(r).toEqual([{ name: 'a', tasks: 2, clean: 1, p: 3, known: 4, rate: 0.75 }, { name: 'b', tasks: 2, clean: 1, p: 3, known: 3, rate: 1 }])
  })
})
