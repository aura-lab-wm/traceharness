/* Rig · views/new/flow.js — the new-workspace flow's addresses and words. PURE.

     new                      step 1: three doors
     new:load                 a dataset already on this computer
     new:files                session files or a folder from another agent harness
     new:hf[:benchmark]       Hugging Face: the Hub's trajectory datasets (default), or the benchmark recommender
     new:record[:run|:manage] record sessions now, run a model on the lab's tasks, or manage capture
     new:import[:file|:benchmark|:hf]  the import door before Hugging Face got its own: read as its new home
     new:name:<dir>[:<door>]  step 2: name it; step 3 creates and opens it */
import { makeSpec } from '../../route'
import { fmt } from '../../data'

/** The tab-state key every step of the flow keeps its choices under. */
export const FLOW = 'new'

export const STEPS = Object.freeze([
  { id: 'where', label: 'Where is your data?' },
  { id: 'name', label: 'Name it' },
  { id: 'open', label: 'Open the workspace' },
])
export const stepIndex = (id) => Math.max(0, STEPS.findIndex((s) => s.id === id))

export const DOORS = Object.freeze([
  { id: 'load', title: 'Load existing data', lead: 'Pick a dataset that is already on this computer.', kind: 'recorded', icon: 'database', el: 'door-load' },
  { id: 'files', title: 'Import files', lead: 'Session files or a folder from another agent harness. You see what reads them before anything is saved.', kind: 'imported', icon: 'file', el: 'door-files' },
  { id: 'hf', title: 'Hugging Face', lead: 'The latest trajectory datasets on the Hub, listed here: preview one, then download or load it.', kind: 'imported', icon: 'down', brand: 'Hugging Face', el: 'door-hf' },
  { id: 'record', title: 'Record a new session', lead: 'Capture your own agent sessions, or run a model on the lab\'s tasks. Runs appear as they are written.', kind: 'captured', kinds: ['captured', 'recorded'], icon: 'cap', el: 'door-record' },
])
const DOOR_IDS = DOORS.map((d) => d.id)
/** A door's views; the first is the one its plain address opens. */
export const DOOR_TABS = Object.freeze({ hf: ['hub', 'benchmark'], record: ['now', 'run', 'manage'] })
/** The import door's views before Hugging Face got its own door: where each one lives now. */
const OLD_IMPORT = { file: ['files', null], benchmark: ['hf', 'benchmark'], hf: ['hf', null] }
/** The door an old step-2 address named: `import` is read as the door the dataset came through. */
const nameDoor = (c, dir) => (c === 'import' ? (String(dir).startsWith('hf_') ? 'hf' : 'files') : DOOR_IDS.includes(c) ? c : null)

export function parseFlow(args = []) {
  const [a, b, c] = args
  if (a === 'name' && b) return { step: 'name', door: nameDoor(c, b), tab: null, dir: b }
  if (a === 'import') {
    const [door, tab] = OLD_IMPORT[b] || OLD_IMPORT.hf
    return parseFlow(tab ? [door, tab] : [door])
  }
  if (DOOR_IDS.includes(a)) {
    const tabs = DOOR_TABS[a]
    return { step: 'where', door: a, tab: tabs ? (tabs.includes(b) ? b : tabs[0]) : null, dir: null }
  }
  return { step: 'where', door: null, tab: null, dir: null }
}

export function flowSpec({ step = 'where', door = null, tab = null, dir = null } = {}) {
  if (step === 'name' && dir) return makeSpec('new', 'name', dir, door)
  if (!DOOR_IDS.includes(door)) return 'new'
  const tabs = DOOR_TABS[door]
  return tabs && tab && tab !== tabs[0] && tabs.includes(tab) ? makeSpec('new', door, tab) : makeSpec('new', door)
}

/* ---------------------------------------------------------------- names */
export const NAME_MAX = 120
const AGENT = { claude_code: 'Claude Code', codex: 'Codex', cursor: 'Cursor', agy: 'agy', qwen_code: 'Qwen Code' }
export const agentWords = (names) => (names || []).map((n) => AGENT[n] || String(n))
const listWords = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const clip = (s) => String(s).trim().slice(0, NAME_MAX).trim()

/** A name for the new workspace, from what the data says about itself. */
export function suggestName({ dir = '', row = null, hf = null, agents = null } = {}) {
  if (dir === 'captured' || agents) {
    const who = agentWords(agents || [])
    return clip(who.length ? `${listWords(who)} sessions` : 'My captured sessions')
  }
  const plain = row && typeof row.display_name === 'string' && row.display_name.trim()
  if (plain && plain !== dir) return clip(plain)
  if (hf && hf.includes('/')) return clip(hf.split('/')[1])
  return clip(cap(String(dir).replace(/[_-]+/g, ' ').trim()) || 'New workspace')
}

/** `base`, or `base 2`, `base 3`, … — the first one not in `taken`: the rule the server names a workspace by
 *  when none is given (backend/workspaces_api.py _suggest). A long name is cut so the number still fits. */
export function freeName(base, taken = []) {
  const names = new Set(taken)
  if (!names.has(base)) return base
  const numbered = (n) => `${base.slice(0, NAME_MAX - String(n).length - 1)} ${n}`
  let n = 2
  while (names.has(numbered(n))) n++
  return numbered(n)
}

/* ---------------------------------------------------------------- capture */
const pad2 = (n) => String(n).padStart(2, '0')
/** An epoch second on the reader's own clock, labelled: "08:08:20 local time", with the date first when it is not
 *  today. Every capture time (the Record door, Manage capture) is written this way. */
export function localStamp(at, now = Date.now()) {
  const d = new Date((at || 0) * 1000)
  if (!at || !Number.isFinite(d.getTime())) return '—'
  const n = new Date(now)
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  const day = today ? '' : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} `
  return `${day}${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())} local time`
}
const SHELL_SAFE = /^[\w@%+=:,./~-]+$/
const shq = (s) => (SHELL_SAFE.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`)
/** Seconds between the watcher's passes in the door's command: a session shows on the page within one pass and one
 *  poll. The CLI's own default (60 s) is for a watcher nobody is looking at. */
export const WATCH_EVERY_S = 5
/** The command a terminal runs. With nothing allow-listed a bare --watch or --backfill exits 2, so the defaults are
 *  added; once folders are listed they are left out, so a folder the person removed is not added back. `exact`
 *  ({python, lab, cwd}) names this console's interpreter, lab and, from a checkout, the folder to start in, so any
 *  terminal runs the console's own code. `interval` null leaves the CLI's default. */
export function captureCommand(mode, allowlist, exact = null, interval = WATCH_EVERY_S) {
  const paths = allowlist && allowlist.paths
  const empty = !Array.isArray(paths) || paths.length === 0
  const cd = exact && exact.cwd ? `cd ${shq(exact.cwd)} && ` : ''
  const py = exact && exact.python ? shq(exact.python) : 'python'
  const lab = exact && exact.lab ? ` --lab ${shq(exact.lab)}` : ''
  const every = mode === 'watch' && interval ? ` --interval ${interval}` : ''
  return `${cd}${py} -m traceharness.capture${lab}${empty ? ' --allow-defaults' : ''} --${mode}${every}`
}

/** `traceharness <args>` as this console's own Python runs it, so it works in a terminal where that Python is not
 *  active; the bare form without `exact`. */
export function consoleCommand(args, exact = null) {
  if (!exact || !exact.python) return `traceharness ${args}`
  return `${exact.cwd ? `cd ${shq(exact.cwd)} && ` : ''}${shq(exact.python)} -m traceharness ${args}`
}

/** Captured runs, each once: the index lists finished runs and, since live runs are listed too, open ones marked
 *  `open`; an open run the index does not list yet (status.open_runs) is added. `rows` are the newest index rows. */
export function capturedCount(status, rows) {
  const s = status || {}
  const openListed = (rows || []).filter((r) => r && r.open).length
  return (s.runs_indexed || 0) + Math.max(0, (s.open_runs || 0) - openListed)
}

/* ---------------------------------------------------------------- run a model */
const OUT_UNSAFE = /[^a-zA-Z0-9_-]/g
/** A dataset folder name as the job route takes it: letters, digits, '_' and '-'. */
export const cleanOut = (s) => String(s || '').replace(OUT_UNSAFE, '')
/** Where a new model run is written: `<model>_runs`, then `<model>_runs2`, …, never a dataset already here. */
export function runOutName(models = [], taken = []) {
  const one = models.length === 1 ? String(models[0]).split('/').pop().replace(/\./g, '-') : models.length ? 'models' : 'model'
  const base = (cleanOut(one) || 'model') + '_runs'
  const names = new Set(taken)
  if (!names.has(base)) return base
  let n = 2
  while (names.has(base + n)) n++
  return base + n
}
/** The mock models run offline and bill nothing; every other model is a paid call. */
export const isFree = (model) => String(model).startsWith('mock')
/** A model served on one of your machines (docs/REMOTE.md): $0 and no key; its id is <machine>/<model>. */
export const isServed = (m) => !!m && m.tier === 'served'
export const servedOn = (id) => String(id).split('/')[0]

/* ---------------------------------------------------------------- import */
export const MAX_ROWS = 10_000_000          // the load route's limit (hf_workspace_api.MAX_LIMIT)
/** The load's `limit`: null for every row, else a whole number from 1 to MAX_ROWS. */
export function loadLimit(choice, n) {
  if (choice === 'all') return null
  const v = Math.trunc(Number(n))
  return Number.isFinite(v) ? Math.max(1, Math.min(MAX_ROWS, v)) : 1
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']
export function bytesText(n) {
  if (n == null || !Number.isFinite(+n)) return 'size not stated'
  let v = +n, i = 0
  while (v >= 1000 && i < UNITS.length - 1) { v /= 1000; i++ }
  return i === 0 ? `${Math.round(v)} B` : `${v.toFixed(1)} ${UNITS[i]}`
}
const sameUnit = (a, b) => {
  const [va, ua] = bytesText(a).split(' '), [vb, ub] = bytesText(b).split(' ')
  return ua === ub ? `${va} of ${vb} ${ub}` : `${bytesText(a)} of ${bytesText(b)}`
}

/** A running or finished job in a line: how far it is, and what it has loaded. */
export function jobWords(job) {
  const p = (job && job.progress) || {}
  const c = (job && job.counts) || {}
  const parts = []
  if (p.total != null && p.unit === 'bytes') parts.push(sameUnit(p.done || 0, p.total))
  else if (p.total != null) parts.push(`${fmt.int(p.done || 0)} of ${fmt.int(p.total)}${p.unit ? ' ' + p.unit : ''}`)
  if (c.imported != null) parts.push(`${fmt.plural(c.imported, 'run')} loaded`)
  if (c.skipped) parts.push(`${fmt.int(c.skipped)} skipped`)
  if (c.duplicates) parts.push(`${fmt.int(c.duplicates)} already loaded`)
  return parts.length ? parts.join(' · ') : 'starting'
}
export const jobPct = (job) => {
  const p = (job && job.progress) || {}
  return p.total ? Math.max(0, Math.min(100, (100 * (p.done || 0)) / p.total)) : null
}

/** The datasets here that came from a Hugging Face dataset, as their own record says: loaded from the Hub, or
 *  imported from its files by an adapter made for that one dataset (`hub` in /import/sources).
 *  [{ row, hub, adapter }]; hub is null when a Hub load did not name its dataset, adapter null for a Hub load. */
export function fromHub(rows, sources) {
  const hubOf = new Map((sources || []).filter((s) => s && typeof s.hub === 'string' && s.hub).map((s) => [s.name, s.hub]))
  return (rows || []).flatMap((row) => {
    const o = (row && row.sourceOrigin) || {}
    if (o.via === 'huggingface') return [{ row, hub: o.dataset || null, adapter: null }]
    return o.via === 'file' && hubOf.has(o.adapter) ? [{ row, hub: hubOf.get(o.adapter), adapter: o.adapter }] : []
  })
}

/** Whether a licence lets the data travel, in a sentence. */
export function licenceWords(license, redistributable) {
  if (!license) return 'No licence is stated: the copy is kept on this computer, and exports leave it out.'
  return redistributable
    ? 'A permissive licence: the data may be shared, with credit to the source.'
    : 'Not a permissive licence: the copy is kept on this computer, and exports leave it out.'
}
