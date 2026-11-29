/* Rig · views/new/flow.js — the new-workspace flow's addresses and words. PURE.

     new                      step 1: three doors
     new:load                 a dataset already on this computer
     new:import[:file|:benchmark]  Hugging Face (default), a local file or folder, or the benchmark recommender
     new:record[:manage]      record sessions now, or manage capture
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
  { id: 'import', title: 'Import a dataset', lead: 'From Hugging Face or a file. You see a preview before anything is saved.', kind: 'imported', icon: 'down', el: 'door-import' },
  { id: 'record', title: 'Record a new session', lead: 'Pick your agents, agree to capture, and start. Runs appear as they are written.', kind: 'captured', icon: 'cap', el: 'door-record' },
])
const DOOR_IDS = DOORS.map((d) => d.id)
/** A door's views; the first is the one its plain address opens. */
export const DOOR_TABS = Object.freeze({ import: ['hf', 'file', 'benchmark'], record: ['now', 'manage'] })

export function parseFlow(args = []) {
  const [a, b, c] = args
  if (a === 'name' && b) return { step: 'name', door: DOOR_IDS.includes(c) ? c : null, tab: null, dir: b }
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
 *  ({python, lab}) names this console's interpreter and lab, for a terminal that would resolve others. */
export function captureCommand(mode, allowlist, exact = null) {
  const paths = allowlist && allowlist.paths
  const empty = !Array.isArray(paths) || paths.length === 0
  const py = exact && exact.python ? shq(exact.python) : 'python'
  const lab = exact && exact.lab ? ` --lab ${shq(exact.lab)}` : ''
  const every = mode === 'watch' ? ` --interval ${WATCH_EVERY_S}` : ''
  return `${py} -m traceharness.capture${lab}${empty ? ' --allow-defaults' : ''} --${mode}${every}`
}

/** Captured runs, each once: the index lists finished runs and, since live runs are listed too, open ones marked
 *  `open`; an open run the index does not list yet (status.open_runs) is added. `rows` are the newest index rows. */
export function capturedCount(status, rows) {
  const s = status || {}
  const openListed = (rows || []).filter((r) => r && r.open).length
  return (s.runs_indexed || 0) + Math.max(0, (s.open_runs || 0) - openListed)
}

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

/** Whether a licence lets the data travel, in a sentence. */
export function licenceWords(license, redistributable) {
  if (!license) return 'No licence is stated: the copy is kept on this computer, and exports leave it out.'
  return redistributable
    ? 'A permissive licence: the data may be shared, with credit to the source.'
    : 'Not a permissive licence: the copy is kept on this computer, and exports leave it out.'
}
