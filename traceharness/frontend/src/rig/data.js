/* ====================================================================================
   Rig · data.js — the live data layer. Every figure in the Rig comes through here.

   CONTRACT
   --------
   * One cache for the whole workbench, keyed by API path (the same path string api() takes,
     e.g. '/results/llma4se_live/runs'). A path is fetched at most once until invalidate()d;
     every component asking for it shares the one request and re-renders when it lands.
   * Static exports (IS_STATIC) are handled by api() itself: reads come from the embedded
     blob, a path the snapshot lacks resolves to `error` ("Not in this static export…"),
     and polling is switched off. Views just render the error state.
   * Every hook returns { data, error, loading, reload }. `data` is null until it arrives;
     `loading` is true only while a request is in flight and nothing is cached yet.
     Hooks accept a null/undefined argument and then do nothing (data null, loading false),
     so they can be called unconditionally.
   * Normalised shapes (same names the prototype's D used):
       Dataset row  { name, runs, harnesses[], models[], tasks[], pass_rate, updated,
                      kind: 'recorded'|'mock',
                      origin,                 // one of datasetInfo.KIND_ORDER (the picker's badge)
                      display_name, summary, description, bundled, source, harness_notes,
                                              //   what the dataset is (backend/dataset_meta.py); null = unknown
                      availability,           // subset of ['school'] (SPEC 4.8), or null
                                              //   when the server did not say (never guessed)
                      updated_source,         // 'runs' | 'unknown' (SPEC 4.7), or null; an empty
                                              //   `updated` is shown as "not recorded"
                      sourceKind, sourceOrigin,   // 'recorded'|'imported'|'captured' and where from, or null
                      taskType }              // 'coding'|'computer_use'|'browser_use' (dataset_meta.task_type_of), or null
       Run          { id, ds, task, harness, model, rep, exit,
                      vis, hid, str,          // true | false | null (null = unknown, never fail)
                      in, out, cost, wall,    // null when not recorded (imports have no ledger
                                              //   cost: cost/wall are null there, never 0)
                      cached,                 // prompt tokens served from a cache; null = not recorded
                      steps, tools, edits, bnd, bkinds[], tests, rtbs, started, error,
                      mode,                   // outcomes mode id (hidden suite) or null
                      cutoffCalls, lastFinish, hasLedger, raw }  // raw = the /runs record
   * Pure helpers (verdict, tally, tokStats, fmt …) are exported for views; use them rather
     than re-deriving, so every screen counts unknowns the same way.
   ==================================================================================== */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { api, IS_STATIC, optsIn, isPrivateDir } from '../api'
import { can } from '../environment'
import { originOf } from './datasetInfo'

/* ------------------------------------------------------------------ cache core */
const cache = new Map()          // key -> { status, data, error, promise }
const listeners = new Set()
let version = 0
const emit = () => { version++; const pending = [...listeners]; for (const l of pending) l() }
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l) }
// a read that opts in to the private store is cached apart from one that does not (api.optsIn decides)
const keyOf = (path) => (optsIn(path) ? 'private:' : '') + path

/* ------------------------------------------------------------------ connection
   Whether the local server answers. fetch() rejects with a TypeError when nothing answers at all
   (server stopped, laptop asleep); any HTTP answer, even a 404, means the server is up. The jobs
   poll (every 5 s) doubles as the heartbeat. When the server comes back, every path that failed
   while it was down is dropped, so the mounted views refetch on their own: restarting
   `python -m traceharness` heals an open workbench with no reload. */
let online = true
const unreachable = (e) => e instanceof TypeError
function markConnection(up) {
  if (up === online) return
  online = up
  if (up) for (const [k, e] of cache.entries()) if (e.status === 'error') cache.delete(k)
  emit()
}
const settle = (error) => markConnection(!(error && unreachable(error)))
/** true while the server answers; false after a request found nobody listening. */
export const isOnline = () => online
export function useConnection() { return useSyncExternalStore(subscribe, isOnline, () => true) }

/** Fetch (once) and cache. Always resolves: with the data, or undefined on error (the error is
 *  in the cache for hooks to render). Safe to fire-and-forget for prefetching. */
export function load(path) {
  const key = keyOf(path)
  const hit = cache.get(key)
  if (hit && (hit.status === 'ok' || hit.status === 'loading')) return hit.promise.then((d) => d, () => undefined)
  const promise = api(path)
  const entry = { status: 'loading', data: hit ? hit.data : null, error: null, promise }
  cache.set(key, entry)
  emit()
  promise.then(
    (data) => { settle(null); if (cache.get(key) === entry) { cache.set(key, { status: 'ok', data, error: null, promise }); emit() } },
    (error) => { settle(error); if (cache.get(key) === entry) { cache.set(key, { status: 'error', data: null, error, promise }); emit() } },
  )
  return promise.catch(() => undefined).then(() => { const e = cache.get(key); return e && e.status === 'ok' ? e.data : undefined })
}

/** Re-render on ANY cache change (the shell uses it so title()/ctx() see newly loaded data). */
export function useCacheVersion() { return useSyncExternalStore(subscribe, () => version, () => 0) }

/** The cached value for a path, or undefined. Synchronous; use in title() functions. */
export function peek(path) {
  const e = cache.get(keyOf(path))
  return e && e.status === 'ok' ? e.data : undefined
}

/** Drop cached paths starting with `prefix` (all when omitted); mounted hooks refetch. */
export function invalidate(prefix = '') {
  for (const k of cache.keys()) if (k.replace(/^private:/, '').startsWith(prefix)) cache.delete(k)
  emit()
}

/** Read cached paths starting with `prefix` again, keeping their data on screen until the new answer lands (a page
 *  never drops back to its loading state); a path that had failed is dropped, so a mounted hook asks again. */
export function refresh(prefix = '') {
  for (const [k, e] of cache) {
    const path = k.replace(/^private:/, '')
    if (!path.startsWith(prefix)) continue
    if (e.status !== 'ok') { cache.delete(k); continue }
    const promise = api(path)
    const entry = { ...e, promise }
    cache.set(k, entry)
    promise.then(
      (data) => { settle(null); if (cache.get(k) === entry) { cache.set(k, { status: 'ok', data, error: null, promise }); emit() } },
      (error) => settle(error),
    )
  }
  emit()
}

/** Tests: seed responses so views render without a network. `{ '/overview': {...} }`. */
export function prime(map) {
  for (const [path, data] of Object.entries(map)) cache.set(path, { status: 'ok', data, error: null, promise: Promise.resolve(data) })
  emit()
}
/** Tests: seed a failure for a path. */
export function primeError(path, message = 'failed') {
  const error = new Error(message)
  const promise = Promise.reject(error); promise.catch(() => {})
  cache.set(path, { status: 'error', data: null, error, promise })
  emit()
}
export function resetCache() { cache.clear(); online = true; jobsSeen = null; emit() }

const NONE = { status: 'none', data: null, error: null }
/** Two polled answers say the same thing (they are small JSON documents). */
export const sameAnswer = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false } }

/** Generic hook: any GET path. opts: { poll: ms } refetches on an interval (never in a static export).
 *  Whether the read carries the private opt-in is api.optsIn's call, from the path. */
export function useApi(path, opts = {}) {
  const key = path ? keyOf(path) : null
  const entry = useSyncExternalStore(subscribe, () => (key ? cache.get(key) || NONE : NONE), () => NONE)
  useEffect(() => {
    if (!path) return
    const e = cache.get(key)
    if (!e) load(path)
  }, [key, entry]) // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => { if (path) { cache.delete(key); load(path) } }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const poll = opts.poll
  useEffect(() => {
    if (!path || !poll || IS_STATIC) return
    const t = setInterval(() => {
      const e = cache.get(key)
      if (e && e.status === 'loading') return
      // keep the old data visible while refetching: swap the entry only when the answer lands, and only
      // when it says something new (an idle console answers the same every 5 s: nothing redraws)
      api(path).then(
        (data) => {
          settle(null)
          const was = cache.get(key)
          if (was && was.status === 'ok' && sameAnswer(was.data, data)) return
          cache.set(key, { status: 'ok', data, error: null, promise: Promise.resolve(data) }); emit()
        },
        (error) => settle(error),
      )
    }, poll)
    return () => clearInterval(t)
  }, [key, poll]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!path) return { data: null, error: null, loading: false, reload }
  return {
    data: entry.status === 'ok' ? entry.data : entry.data ?? null,
    error: entry.status === 'error' ? entry.error : null,
    loading: entry.status === 'loading' || entry.status === 'none',
    reload,
  }
}

/* ------------------------------------------------------------------ pure helpers */
export const short = (m) => (String(m ?? '').includes('/') ? String(m).split('/').slice(1).join('/') : String(m ?? ''))
/** 6-hex suffix of a traceharness run id (20260909-033945-c95aff -> c95aff); other ids unchanged. */
export const sfx = (id) => { const m = /^\d{8}-\d{6}-([0-9a-f]{6})$/.exec(String(id)); return m ? m[1] : String(id) }
const nb = (v) => (v == null ? null : !!v)

/** true / false / null for one run under one suite. null is UNKNOWN, never a failure. */
export function verdict(run, oracle = 'hidden') {
  if (!run) return null
  return oracle === 'visible' ? run.vis : oracle === 'strengthened' ? run.str : run.hid
}
/** Counts under a suite: p pass, f fail, u unknown, known = p+f, rate = p/known (null if none). */
export function tally(list, oracle = 'hidden') {
  let p = 0, f = 0, u = 0
  for (const r of list || []) { const v = verdict(r, oracle); if (v === true) p++; else if (v === false) f++; else u++ }
  return { p, f, u, n: p + f + u, known: p + f, rate: p + f ? p / (p + f) : null }
}
/** Repeat comparisons need two known grades under the selected oracle in a single condition/task. */
export function repeatEvidence(list, oracle = 'hidden') {
  const groups = new Map()
  for (const run of list || []) {
    const key = JSON.stringify([run.model, run.harness, run.task])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(run)
  }
  const counts = [...groups.values()].map((runs) => tally(runs, oracle))
  const eligible = counts.filter((count) => count.known >= 2)
  const mixed = eligible.filter((count) => count.p > 0 && count.f > 0).length
  const unknown = counts.reduce((sum, count) => sum + count.u, 0)
  return {
    total: counts.length, eligible: eligible.length, excluded: counts.length - eligible.length,
    mixed, unknown, rate: eligible.length ? mixed / eligible.length : null,
    coverage: `${eligible.length} of ${counts.length} tasks eligible (at least two ${oracle}-oracle grades); ${counts.length - eligible.length} excluded; ${unknown} ungraded run${unknown === 1 ? '' : 's'}.`,
  }
}
/** Mean available tokens; rec counts supplied values, estimated separates importer estimates from measured usage. */
export function tokStats(list) {
  const rec = (list || []).filter((r) => r.in != null && r.out != null)
  const estimated = rec.filter((r) => r.usageEstimated).length
  return { n: (list || []).length, rec: rec.length, estimated, measured: rec.length - estimated, mean: rec.length ? rec.reduce((a, r) => a + r.in + r.out, 0) / rec.length : null }
}
export const isMockRow = (row) => !!row && (row.models || []).length > 0 && row.models.every((m) => String(m).startsWith('mock'))
export const datasetKind = (row) => (isMockRow(row) ? 'mock' : 'recorded')
export function resolveModel(row, m) {
  if (!row || !m) return null
  return row.models.find((x) => x === m || short(x) === m) || null
}
/** The condition a dataset opens on: the model with the most runs (alphabetical on a tie, or when
 *  the row carries no counts), baseline if it exists. A larger SWE-agent sample adds a model with a
 *  handful of runs that sorts first; opening on it would answer every question from two tasks. */
export function defaultCondition(row) {
  if (!row) return { model: null, harness: null }
  const n = row.model_runs || {}
  const ms = [...row.models].sort((a, b) => (n[b] || 0) - (n[a] || 0) || (a < b ? -1 : a > b ? 1 : 0))
  const model = ms[0] || null
  return { model, harness: harnessFor(row, model, row.harnesses.includes('baseline') ? 'baseline' : row.harnesses[0] || null) }
}
/** The harnesses `model` ran under in this dataset, most runs first: [[harness, runs], ...]; [] when the summary
 *  carries no pair counts (an older server, a static export) or the model ran under none. */
export function harnessesRun(row, model) {
  if (!row || !row.condition_runs) return []
  return row.condition_runs.filter(([m]) => m === model).map(([, h, n]) => [h, n])
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}
/** The harness to show `model` under: `prefer` when the model ran under it, else baseline when it did, else the
 *  harness it ran most. A summary without pair counts keeps `prefer` (the earlier rule). */
export function harnessFor(row, model, prefer) {
  if (!row || !row.condition_runs) return prefer
  const ran = harnessesRun(row, model)
  if (!ran.length) return prefer
  if (prefer && ran.some(([h]) => h === prefer)) return prefer
  if (ran.some(([h]) => h === 'baseline')) return 'baseline'
  return ran[0][0]
}
/** Resolve possibly-short / possibly-invalid model+harness against a dataset row. */
export function resolveCondition(row, model, harness) {
  if (!row) return null
  const d = defaultCondition(row)
  return { dir: row.name, model: resolveModel(row, model) || d.model, harness: row.harnesses.includes(harness) ? harness : d.harness }
}
export const conditionRuns = (runs, model, harness) => (runs || []).filter((r) => r.model === model && r.harness === harness)
/** Failure modes are every outcomes mode except passed/ungraded. */
export const isFailureMode = (mode) => !!mode && mode !== 'passed' && mode !== 'ungraded'
export const metricsCell = (metrics, model, harness) => ((metrics && metrics.cells) || []).find((c) => c.model === model && c.harness === harness) || null

export const fmt = {
  pct: (x, d = 1) => (x == null || Number.isNaN(x) ? '—' : (x * 100).toFixed(d) + '%'),
  pp: (x, d = 1) => {
    if (x == null || Number.isNaN(x)) return '—'
    const v = +(x * 100).toFixed(d)
    return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d) + 'pp'
  },
  int: (n) => (n == null || Number.isNaN(n) ? '—' : Math.round(n).toLocaleString('en-US')),
  fx: (n, d = 2) => (n == null || Number.isNaN(n) ? '—' : (+n).toFixed(d)),
  usd: (x, d = 4) => (x == null || !Number.isFinite(+x) ? '—' : '$' + (+x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })),
  /** "1,240 runs": a whole count gets its thousands separator */
  plural: (n, w, p) => `${Number.isInteger(n) ? n.toLocaleString('en-US') : n} ${n === 1 ? w : p || w + 's'}`,
  /* One percent rule. A rate says how often something happens among the runs or tasks
     that could (pass, flip, recall, agreement): one decimal. A share is one part of a whole split into
     parts (failures by mode, variance, tokens, runs by exit): no decimals. */
  rate: (x) => fmt.pct(x, 1),
  share: (x) => fmt.pct(x, 0),
  /* One fraction rule: "a of b" in a sentence, "a / b" in a table cell, a figure's unit or a tight line. */
  of: (a, b) => `${fmt.int(a)} of ${fmt.int(b)}`,
  frac: (a, b) => `${fmt.int(a)} / ${fmt.int(b)}`,
}

/* ------------------------------------------------------------------ normalisers (memoised) */
const memo = new WeakMap()
function once(obj, tag, fn) {
  if (!obj || typeof obj !== 'object') return fn()
  let m = memo.get(obj); if (!m) memo.set(obj, (m = {}))
  if (!(tag in m)) m[tag] = fn()
  return m[tag]
}

/** Where a dataset is published besides this computer (SPEC 4.8). Unknown words are dropped. */
const PLACES = ['school']
const placesOf = (a) => (Array.isArray(a) ? PLACES.filter((p) => a.includes(p)) : null)
const DATE_SOURCES = ['runs', 'unknown']
export const SOURCE_KINDS = ['recorded', 'imported', 'captured']
export const TASK_TYPE_KEYS = ['coding', 'computer_use', 'browser_use']

const str = (v) => (typeof v === 'string' && v.trim() ? v : null)
/** A plain object from the server, else null (an array or a value is not a lookup table). */
const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)
/** A 95% interval [lo, hi] inside 0..1 with lo <= hi, or null for anything else the server sent. */
export const intervalOf = (ci) => (Array.isArray(ci) && ci.length === 2 && ci.every((v) => typeof v === 'number' && v >= 0 && v <= 1) && ci[0] <= ci[1] ? [ci[0], ci[1]] : null)
export function normOverview(raw) {
  return once(raw, 'ov', () => {
    const results = ((raw && raw.results) || []).map((r) => ({
      name: r.name, runs: r.runs, harnesses: r.harnesses || [], models: r.models || [], model_runs: r.model_runs || null,
      // which model ran under which harness: [[model, harness, runs], ...]; null when the server does not say
      condition_runs: Array.isArray(r.condition_runs) ? r.condition_runs.filter((x) => Array.isArray(x) && typeof x[0] === 'string'
        && typeof x[1] === 'string' && Number.isInteger(x[2]) && x[2] > 0).map(([m, h, n]) => [m, h, n]) : null,
      tasks: r.tasks || [],
      pass_rate: r.pass_rate ?? null, graded: Number.isInteger(r.graded) && r.graded >= 0 ? r.graded : null, pass_ci95: intervalOf(r.pass_ci95),
      updated: r.updated || '', kind: datasetKind(r),
      availability: placesOf(r.availability), updated_source: DATE_SOURCES.includes(r.updated_source) ? r.updated_source : null,
      // what the dataset is, from its own files (backend/dataset_meta.py); null where no file says
      origin: originOf(r), display_name: str(r.display_name), summary: str(r.summary), description: str(r.description),
      bundled: r.bundled === true, source: plainObject(r.source), harness_notes: plainObject(r.harness_notes),
      // how the data got here, for the workspace badge (backend/dataset_meta.py source_of); null when not said
      sourceKind: SOURCE_KINDS.includes(r.source_kind) ? r.source_kind : null, sourceOrigin: plainObject(r.source_origin),
      // what the agents were asked to do, for the task tabs of every dataset list; null when not said
      taskType: TASK_TYPE_KEYS.includes(r.task_type) ? r.task_type : null,
    }))
    return { results, harnesses: (raw && raw.harnesses) || [], tasks: (raw && raw.tasks) || [], key_present: !!(raw && raw.key_present), jobs: (raw && raw.jobs) || [] }
  })
}

// sources whose input_tokens leave the cached prompt out (core/tokens.py CACHE_OUTSIDE_INPUT)
export const CACHE_OUTSIDE_INPUT = new Set(['claude_code', 'kimi_code', 'codex', 'qwen_code'])

/** The whole prompt of a run, cache included, as core.tokens.run_total_tokens counts it. */
function promptOf(r) {
  if (r.input_tokens == null) return null
  const [kind, name] = String(r.provider || '').split(':')
  const source = r.import_source || (kind === 'capture' || kind === 'import' ? name : '')
  return CACHE_OUTSIDE_INPUT.has(source) ? r.input_tokens + (r.cache_read_tokens || 0) + (r.cache_write_tokens || 0) : r.input_tokens
}

export function normRun(r, ds) {
  // Imported third-party trajectories (no started_at, wall_ms 0) carry no cost ledger: the
  // importer writes 0.0 as a placeholder, so cost and wall time are absent, not $0.00.
  const imported = !r.started_at && !r.wall_ms
  return {
    id: r.run_id, ds, task: r.task_id, harness: r.harness_id, model: r.model, rep: r.repeat_index, exit: r.exit_reason,
    vis: nb(r.visible_pass), hid: nb(r.hidden_pass), str: nb(r.strong_pass),
    in: promptOf(r), out: r.output_tokens ?? null, cached: r.cache_read_tokens ?? null,
    usageEstimated: r.provider === 'nebius/SWE-agent-trajectories',
    // a person (or a timeout / cancel that changed what the agent did) decided something mid-run; rows written before the fields existed have neither
    human: !!r.human_intervened || (r.human_interventions || 0) > 0, humanN: r.human_interventions || 0,
    cost: imported ? null : (r.cost_usd ?? null), wall: imported ? null : (r.wall_ms ?? null),
    steps: r.steps, tools: r.tool_calls, edits: r.edits, bnd: r.boundary_events, bkinds: r.boundary_kinds || [],
    tests: r.tests_run_by_agent, rtbs: nb(r.ran_tests_before_submit), started: r.started_at || '', error: r.error || '',
    mode: null, cutoffCalls: null, lastFinish: null, hasLedger: null, modelCalls: null, raw: r,
  }
}
export function normRuns(raw, ds) { return once(raw, 'runs:' + ds, () => (Array.isArray(raw) ? raw : []).map((r) => normRun(r, ds))) }
export function joinOutcomes(runs, outcomes) {
  if (!outcomes || !outcomes.runs) return runs
  // useRuns memoizes both inputs. An outcomes-only cache would retain old rows
  // when a results-only refresh replaces the run index.
  return runs.map((r) => {
    const o = outcomes.runs[r.id]
    return o ? { ...r, mode: o.mode ?? null, cutoffCalls: o.cutoff_calls ?? null, lastFinish: o.last_finish ?? null, hasLedger: o.ledger ?? null, modelCalls: Number.isInteger(o.model_calls) ? o.model_calls : null } : r
  })
}

/* ------------------------------------------------------------------ paths (one place) */
const E = encodeURIComponent
/** ?a=1&b=2 from the set entries, in order; '' when none is set. */
const qs = (o) => { const p = Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${E(v)}`); return p.length ? '?' + p.join('&') : '' }
export const paths = {
  overview: () => '/overview',
  dataset: (dir) => `/results/${E(dir)}`,
  runs: (dir) => `/results/${E(dir)}/runs`,
  runDetail: (dir, id) => `/results/${E(dir)}/runs/${E(id)}`,
  outcomes: (dir) => `/outcomes/${E(dir)}`,
  metrics: (dir, baseline) => `/results/${E(dir)}/metrics${baseline ? '?baseline=' + E(baseline) : ''}`,
  comparisons: (dir, baseline = 'baseline') => `/results/${E(dir)}/comparisons?baseline=${E(baseline)}`,
  experiment: (dir) => `/results/${E(dir)}/experiment`,
  oracle: (dir) => `/results/${E(dir)}/oracle`,
  integrity: (dir, harness) => `/results/${E(dir)}/integrity${harness ? '?harness=' + E(harness) : ''}`,
  report: (dir, harness, model) => `/results/${E(dir)}/report${harness || model ? '?' + [harness && 'harness=' + E(harness), model && 'model=' + E(model)].filter(Boolean).join('&') : ''}`,
  patterns: (dir, harness, outcome) => `/results/${E(dir)}/patterns${qs({ harness, outcome })}`,
  query: (dir, pattern, harness, outcome) => `/results/${E(dir)}/query${qs({ pattern, harness, outcome })}`,
  // the query is appended outside the template so tests_agentlab/test_no_dead_surface.py sees the route
  tokens: (dir, q = {}) => `/results/${E(dir)}/tokens` + qs(q),
  tokensTasks: (dir, q = {}) => `/results/${E(dir)}/tokens/tasks` + qs(q),
  tokensTask: (dir, task, q = {}) => `/results/${E(dir)}/tokens/task/${E(task)}` + qs(q),
  repeats: (dir, harness) => `/repeats/${E(dir)}${harness ? '?harness=' + E(harness) : ''}`,
  runRepeats: (dir, id) => `/repeats/${E(dir)}/run/${E(id)}`,
  harnessVersions: (dir) => `/harness/versions?dir=${E(dir)}`,
  realAnalysis: (dir) => `/real/${E(dir)}/analysis`,
  sentinel: () => '/sentinel', tasks: () => '/tasks', models: () => '/models', settings: () => '/settings',
  status: () => '/status', jobs: () => '/jobs', judge: () => '/judge',
  paused: () => '/paused', pauseConfig: () => '/pause/config',
}

/* ------------------------------------------------------------------ hooks */
export function useOverview() {
  const r = useApi(paths.overview())
  return { ...r, data: r.data ? normOverview(r.data) : null }
}
export function useDatasets() {
  const r = useOverview()
  return { ...r, data: r.data ? r.data.results : null }
}
/** One dataset row; `missing` is true once the overview has loaded without it. The private store is in no
 *  list, so its row is asked for by name, and it is missing when the server says it is not there. */
export function useDataset(dir) {
  const r = useOverview()
  const own = useApi(isPrivateDir(dir) ? paths.dataset(dir) : null)
  const ownRow = useMemo(() => (own.data ? normOverview({ results: [own.data] }).results[0] : null), [own.data])
  if (isPrivateDir(dir)) {
    const gone = !!(own.error && own.error.status === 404)
    return { ...own, data: ownRow, error: gone ? null : own.error, missing: gone }
  }
  const row = r.data && dir ? r.data.results.find((x) => x.name === dir) || null : null
  return { ...r, data: row, missing: !!(r.data && dir && !row) }
}
export function useOutcomes(dir) {
  const r = useApi(dir ? paths.outcomes(dir) : null)
  const data = useMemo(() => {
    if (!r.data) return null
    const meaning = Object.fromEntries((r.data.modes || []).map((m) => [m.id, m]))
    const failures = Object.entries(r.data.counts || {}).filter(([k]) => isFailureMode(k)).reduce((a, [, v]) => a + v, 0)
    return { ...r.data, byId: meaning, failures }
  }, [r.data])
  return { ...r, data }
}
/** Runs of a dataset, normalised and joined with /api/outcomes. The outcomes join is
 *  best-effort: if that endpoint fails, runs still load with mode null (`outcomesError` set). */
export function useRuns(dir) {
  const r = useApi(dir ? paths.runs(dir) : null)
  const o = useApi(dir ? paths.outcomes(dir) : null)
  const data = useMemo(() => (r.data ? joinOutcomes(normRuns(r.data, dir), o.data) : null), [r.data, o.data, dir])
  return { data, error: r.error, loading: r.loading || (o.loading && !o.error), outcomesError: o.error, reload: () => { r.reload(); o.reload() } }
}
export function useRunDetail(dir, id) { return useApi(dir && id ? paths.runDetail(dir, id) : null) }
export function useMetrics(dir, baseline) { return useApi(dir ? paths.metrics(dir, baseline) : null) }
export function useComparisons(dir, baseline = 'baseline') { return useApi(dir ? paths.comparisons(dir, baseline) : null) }
/** Exact directory name `captured`, after trimming slashes (api.isPrivateDir). */
export const isCapturedDir = isPrivateDir
/** Experiment URL. Defaults (model × harness_id, hidden_pass, no hold) stay the bare path so
 *  Report, Comparison, and the question stack keep the response they already prime.
 *  A static export ignores the query: the snapshot was taken without holds. */
export function experimentPath(dir, query) {
  const base = paths.experiment(dir)
  if (!query || IS_STATIC) return base
  const parts = []
  if (query.a && query.a !== 'model') parts.push(`a=${E(query.a)}`)
  if (query.b && query.b !== 'harness_id') parts.push(`b=${E(query.b)}`)
  if (query.outcome && query.outcome !== 'hidden_pass') parts.push(`outcome=${E(query.outcome)}`)
  for (const spec of query.holds || []) if (spec) parts.push(`hold=${E(spec)}`)
  return parts.length ? `${base}?${parts.join('&')}` : base
}
export function useExperiment(dir, query) {
  const path = dir ? experimentPath(dir, query) : null
  return useApi(path)
}
export function useOracle(dir) { return useApi(dir ? paths.oracle(dir) : null) }
export function useIntegrity(dir, harness) { return useApi(dir ? paths.integrity(dir, harness) : null) }
export function useReport(dir, harness, model) { return useApi(dir ? paths.report(dir, harness, model) : null) }
/** Exercise 7 on an imported SWE-agent set (real_features.jsonl); `{error}` for any other dataset. */
export function useRealAnalysis(dir) { return useApi(dir ? paths.realAnalysis(dir) : null) }
export function usePatterns(dir, harness, outcome) { return useApi(dir ? paths.patterns(dir, harness, outcome) : null) }
/** A regex over each run's action string: matched vs the rest. Live server only (a static export has no queries). */
export function useQuery(dir, pattern, harness, outcome) { return useApi(dir && pattern && !IS_STATIC ? paths.query(dir, pattern, harness, outcome) : null) }
export function useRepeats(dir, harness) { return useApi(dir ? paths.repeats(dir, harness) : null) }
/** Token accounting of a dataset (totals, shares, by phase, context growth). `q` = {model, harness} or {}. */
export function useTokens(dir, q) { return useApi(dir ? paths.tokens(dir, q) : null) }
/** Every task's run-to-run token spread, largest first. */
export function useTokenSpread(dir, q) { return useApi(dir ? paths.tokensTasks(dir, q) : null) }
/** The runs of one task side by side: tokens by phase, cumulative curves, where they part. */
export function useTaskTokens(dir, task, q) { return useApi(dir && task ? paths.tokensTask(dir, task, q) : null) }
export function useHarnessVersions(dir) { return useApi(dir ? paths.harnessVersions(dir) : null) }
export function useSentinel() { return useApi(paths.sentinel()) }
export function useTasks() { return useApi(paths.tasks()) }
export function useModels() { return useApi(paths.models()) }
export function useSettings() { return useApi(IS_STATIC ? null : paths.settings()) }
export function useStatus() { return useApi(paths.status()) }
/** A job wrote runs into `dir`: the dataset list and that dataset's answers are read again. */
export function datasetChanged(dir) {
  refresh(paths.overview())
  if (!dir) return
  const d = E(dir)
  for (const prefix of [`/results/${d}/`, `/outcomes/${d}`, `/repeats/${d}`, `/real/${d}/`, `/harness/versions?dir=${d}`]) refresh(prefix)
}
const ACTIVE_JOB = new Set(['queued', 'running'])
// the last status seen of each job; null until the first /jobs answer, whose jobs are only noted
let jobsSeen = null
/** A job seen to end, or one new since the last answer that has already ended, has written its runs. */
function noteJobs(jobs) {
  const first = jobsSeen == null
  if (first) jobsSeen = new Map()
  for (const j of jobs) {
    if (!j || !j.id) continue
    const was = jobsSeen.get(j.id)
    jobsSeen.set(j.id, j.status)
    if (first || ACTIVE_JOB.has(j.status) || (was !== undefined && !ACTIVE_JOB.has(was))) continue
    datasetChanged(j.out)
  }
}
/** Jobs, polled every 5 s by the local console. `running` = run ids executing right now. */
export function useJobs(poll = 5000) {
  const r = useApi(IS_STATIC ? null : paths.jobs(), { poll })
  const data = useMemo(() => {
    const jobs = Array.isArray(r.data) ? r.data : []
    const active = jobs.filter((j) => ACTIVE_JOB.has(j.status))
    return { jobs, active, running: active.reduce((a, j) => a + ((j.running || []).length), 0) }
  }, [r.data])
  useEffect(() => { if (Array.isArray(r.data)) noteJobs(r.data) }, [r.data])
  return { ...r, data }
}

/** Every dataset's runs (for the palette and run lookup). Loads lazily when `enabled`.
 *  Returns { data: Run[], loading, index: { byId, bySfx } } — never null. */
export function useAllRuns(enabled = true) {
  const ov = useOverview()
  const names = enabled && ov.data ? ov.data.results.map((x) => x.name) : []
  const namesKey = names.join('|')
  const snap = useSyncExternalStore(subscribe, () => snapshotRuns(namesKey), () => snapshotRuns(''))
  useEffect(() => { for (const n of namesKey ? namesKey.split('|') : []) if (!cache.get(paths.runs(n))) load(paths.runs(n)) }, [namesKey])
  return enabled && !ov.data ? { ...snap, loading: true } : snap
}
const allRunsSnaps = new Map()
function snapshotRuns(namesKey) {
  const names = namesKey ? namesKey.split('|') : []
  const parts = names.map((n) => cache.get(paths.runs(n)))
  const key = names.map((n, i) => n + ':' + (parts[i] ? parts[i].status : '-')).join('|')
  const hit = allRunsSnaps.get(namesKey)
  if (hit && hit.key === key && hit.parts.every((p, i) => p === parts[i])) return hit.value
  const runs = []
  let loading = false
  for (let i = 0; i < names.length; i++) {
    const e = parts[i]
    if (!e || e.status === 'loading') loading = true
    else if (e.status === 'ok') runs.push(...normRuns(e.data, names[i]))
  }
  const value = { data: runs, loading, index: indexRuns(runs) }
  allRunsSnaps.set(namesKey, { key, parts, value })
  return value
}
function indexRuns(runs) {
  const byId = new Map(), bySfx = new Map(), dup = new Set()
  for (const r of runs) {
    byId.set(r.id, r)
    const s = sfx(r.id)
    if (s !== r.id) { if (bySfx.has(s)) dup.add(s); else bySfx.set(s, r) }
  }
  for (const s of dup) bySfx.delete(s)
  return { byId, bySfx }
}
/** Shortest unambiguous handle for a run: its 6-char suffix when unique, else the full id. */
export function runHandle(run, index) {
  if (!run) return ''
  const s = sfx(run.id)
  if (!index) return s
  return index.bySfx.get(s) === run ? s : run.id
}

/** Synchronous lookup of a run by full id or unique suffix among run indexes ALREADY cached
 *  (no fetch). For title()/ctx(); views should use useFindRun, which loads what is missing. */
export function findRunCached(key) {
  const ov = peek(paths.overview())
  if (!ov || !key) return null
  const snap = snapshotRuns(normOverview(ov).results.map((r) => r.name).join('|'))
  return snap.index.byId.get(key) || snap.index.bySfx.get(key) || null
}

/** Resolve `run:<key>` (full id or unique 6-char suffix) across every dataset.
 *  data: { dir, run } once found; null while searching or when absent (`missing` then true).
 *  `hint` names the dataset the reader came from: when its run list is already loaded and holds the full
 *  id, that is the answer and no other dataset's run list is downloaded. Otherwise (not loaded yet, a
 *  miss, a 6-character suffix) every dataset is searched at once: a hint never adds a wait. */
export function useFindRun(key, hint) {
  const ov = useOverview()
  const hintOk = !!key && !!hint && (isPrivateDir(hint) || (!!ov.data && ov.data.results.some((r) => r.name === hint)))
  const hinted = hintOk ? peek(paths.runs(hint)) : undefined
  const hintHit = Array.isArray(hinted) ? normRuns(hinted, hint).find((r) => r.id === key) || null : null
  const snap = useAllRuns(!!key && !hintHit)
  const hit = key ? hintHit || snap.index.byId.get(key) || snap.index.bySfx.get(key) || null : null
  // A captured session is held back from the overview: after the public sweep misses, ask the
  // private directory by name (full id only), and only where capture runs on this machine. The
  // answer does not hold up "missing": Capture sessions loads that index before it opens a run.
  const swept = !!key && !!ov.data && !snap.loading && !hit
  const cap = useRuns(swept && can('capture.local') ? 'captured' : null)
  if (!key) return { data: null, loading: false, error: null, missing: false }
  if (ov.error) return { data: null, loading: false, error: ov.error, missing: false }
  if (hit) return { data: { dir: hit.ds, run: hit }, loading: false, error: null, missing: false }
  const own = cap.data ? cap.data.find((r) => r.id === key) || null : null
  if (own) return { data: { dir: own.ds, run: own }, loading: false, error: null, missing: false }
  const loading = !ov.data || snap.loading
  return { data: null, loading, error: null, missing: !loading }
}
/** Load the private captured index into the cache (so a run page finds a captured run at once). */
export function loadCaptured() {
  return Promise.all([load(paths.runs('captured')), load(paths.outcomes('captured'))])
}
