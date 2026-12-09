/* Rig · overviewShape.js — the shapes the Overview draws from a condition's runs: tasks grouped by the app in their
   name, tokens per run in log bins, the tasks whose runs differ most in tokens, and a pass rate per group. Pure. */
import { verdict } from './data'

const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true })
const MAX_GROUPS = 24

/** Tasks grouped by the app or suite in their id: the prefix every id shares goes, then the trailing number
 *  (`osworld-multi-apps-43` → `multi-apps`). Ids that carry no such name are one unnamed group. */
export function taskGroups(tasks) {
  const ids = [...(tasks || [])].sort(natural)
  if (!ids.length) return []
  const one = [{ name: '', tasks: ids }]
  const parts = ids.map((t) => t.split('-'))
  let shared = 0
  while (parts.every((p) => p.length > shared + 1 && p[shared] === parts[0][shared])) shared++
  const by = new Map()
  for (const [i, t] of ids.entries()) {
    const rest = parts[i].slice(shared).join('-')
    const name = rest.replace(/[-_]?\d+$/, '')
    if (!name || name === rest) return one
    if (!by.has(name)) by.set(name, [])
    by.get(name).push(t)
  }
  if (by.size < 2 || by.size > MAX_GROUPS || by.size * 2 > ids.length) return one
  return [...by.entries()].sort((a, b) => natural(a[0], b[0])).map(([name, list]) => ({ name, tasks: list }))
}

const tokensOf = (r) => (r.in != null && r.out != null ? r.in + r.out : null)

/** Tokens per run in `n` equal bins of a log scale, pass, fail and ungraded apart; null under two recorded runs. */
export function tokenBins(runs, oracle, n = 10) {
  const rec = (runs || []).map((r) => ({ tok: tokensOf(r), v: verdict(r, oracle) })).filter((x) => x.tok > 0)
  if (rec.length < 2) return null
  const lo = Math.log10(Math.min(...rec.map((x) => x.tok))), hi = Math.log10(Math.max(...rec.map((x) => x.tok)))
  const span = hi - lo || 1
  const bins = Array.from({ length: n }, (_, i) => ({ lo: Math.round(10 ** (lo + (span * i) / n)), hi: Math.round(10 ** (lo + (span * (i + 1)) / n)), p: 0, f: 0, u: 0 }))
  for (const x of rec) {
    const b = bins[Math.min(n - 1, Math.floor(((Math.log10(x.tok) - lo) / span) * n))]
    b[x.v === true ? 'p' : x.v === false ? 'f' : 'u']++
  }
  return { bins, n: rec.length, max: Math.max(...bins.map((b) => b.p + b.f + b.u)) }
}

/** The tasks whose runs differ most in tokens: costliest ÷ cheapest over the runs that recorded them, widest first. */
export function widestGaps(rows, oracle, n = 6) {
  const out = []
  for (const x of rows || []) {
    const runs = x.l.map((r) => ({ rep: r.rep, tok: tokensOf(r), v: verdict(r, oracle) })).filter((r) => r.tok > 0)
    if (runs.length < 2) continue
    const toks = runs.map((r) => r.tok)
    out.push({ t: x.t, ratio: Math.max(...toks) / Math.min(...toks), runs })
  }
  return out.sort((a, b) => b.ratio - a.ratio).slice(0, n)
}

/** Each group's pass rate over graded runs, hardest first, with how many of its tasks pass every run. */
export function groupRates(groups, rows) {
  const byTask = new Map((rows || []).map((x) => [x.t, x.o]))
  return groups.map((g) => {
    const os = g.tasks.map((t) => byTask.get(t)).filter(Boolean)
    const p = os.reduce((a, o) => a + o.p, 0), known = os.reduce((a, o) => a + o.known, 0)
    return { name: g.name, tasks: g.tasks.length, clean: os.filter((o) => o.p > 0 && !o.f && !o.u).length, p, known, rate: known ? p / known : null }
  }).sort((a, b) => (a.rate ?? 2) - (b.rate ?? 2) || natural(a.name, b.name))
}
