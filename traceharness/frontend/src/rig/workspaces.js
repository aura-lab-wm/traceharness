/* ====================================================================================
   Rig · workspaces.js — saved workspaces on this side: the list, the one in focus, and its state.

   A workspace is one dataset plus what the reader did with it (backend/workspaces_api.py keeps it as one
   file in the lab folder). While one is in focus (the hash's w=):
     * its layout (panes, tabs, c / o / sel / dock) follows the hash and is saved as it changes;
     * the per-tab state (context.js tabStore), the pins (caseFile.js, bound to it), where each tab was
       scrolled (navMemory.js), its notes, run reviews and canvas live here and are saved with it;
   saving is debounced (SAVE_MS), forced before another workspace opens, and on leaving the page.

   API   useWorkspaces() · useWorkspace(id) · useActiveWorkspace() · useWorkspaceNotes()
         createWorkspace(dir, name?) · openWorkspace(id) · closeWorkspace() · deleteWorkspace(id) · restoreWorkspace(id)
         pinItem(item) · unpinItem(id) · addNote(text, ref?) · updateNote(id, text) · removeNote(id)
         saveCanvas({cards, links}) · readReview(dir, runId) · writeReview(dir, runId, note)
         flushWorkspace() — save now · getActive() — the store outside React
   The shell (workspaceSession.js) connects it to the hash: setNavigator, activate, deactivate, noteRoute.
   ==================================================================================== */
import { useSyncExternalStore } from 'react'
import { api, IS_STATIC } from '../api'
import { useApi, invalidate } from './data'
import { exportTabState, importTabState, subscribeTabState } from './context'
import { bindCase, unbindCase, globalItems, pin, unpin } from './caseFile'
import { exportTabScrolls, importTabScrolls, subscribeScroll } from './navMemory'
import { DEFAULT_STATE, WS_ID, encArg, parseHash, parseSpec, toHash } from './route'
import { inWorkspace } from './navTree'
import { FLOW } from './views/new/flow'

export const SAVE_MS = 800
const KEEPALIVE_MAX = 60 * 1024
// a save refused for an older revision is merged with the newer one and sent again, this many times
const RETRIES = 3
const ARG_KEYS = ['c', 'o', 'sel', 'dock']
const EMPTY_STATE = Object.freeze({ panes: [], focus: 0, args: {}, tab_state: [], pins: [], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {} })

const INITIAL = Object.freeze({ id: null, doc: null, status: 'idle', error: null, saving: false, dirty: false, gen: 0, savedAt: null })
let store = INITIAL
let pending = null      // the id being opened
let lastRoute = ''      // the layout last saved or seen, as JSON
let base = null         // { name, state } as the server last had it: the common ancestor of a merge
let timer = null
let inflight = null
let navigate = null     // the shell's commit, for opening a workspace's layout
const listeners = new Set()
const emit = (patch) => { store = { ...store, ...patch }; const ls = [...listeners]; for (const l of ls) l() }
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l) }

export const getActive = () => store
export const isOpening = (id) => pending === id
export function setNavigator(fn) { navigate = typeof fn === 'function' ? fn : null }

/* ------------------------------------------------------------------ the server */
const checked = (id) => {
  if (!WS_ID.test(String(id || ''))) throw new Error('not a workspace id')
  return id
}
const listChanged = () => invalidate('/workspaces')
// a workspace asked for by its id carries the private opt-in (api.optsIn), so one on the captured store opens, saves
// and reloads like any other; the list of every workspace does not ask for private runs

/* ------------------------------------------------------------------ layout <-> saved state */
/** The c / o / sel / dock arguments of a route, written as the hash writes them. */
export function argsOf(route) {
  const h = toHash({ ...DEFAULT_STATE, panes: [{ tabs: ['x'], active: 0 }], cond: route.cond, oracle: route.oracle, sel: route.sel, dock: route.dock })
  const q = h.includes('?') ? h.slice(h.indexOf('?') + 1) : ''
  const out = {}
  for (const kv of q.split('&')) {
    const i = kv.indexOf('=')
    if (i > 0 && ARG_KEYS.includes(kv.slice(0, i))) out[kv.slice(0, i)] = kv.slice(i + 1)
  }
  return out
}
const ownPage = (t) => { const { kind, args } = parseSpec(t); return inWorkspace(kind, args) }
/** What a workspace keeps of a route: its own pages (Overview, Data, Analysis) by pane, the focus and the arguments.
 *  null when none of them is in view (My Workspaces, New workspace, Harnesses, Settings…): the last layout stays. */
export function layoutOf(route) {
  const kept = []
  let focus = 0
  ;(route.panes || []).forEach((p, i) => {
    const tabs = p.tabs.filter(ownPage)
    if (!tabs.length) return
    if (i === (route.focus || 0)) focus = kept.length
    kept.push({ tabs, active: Math.max(0, tabs.indexOf(p.tabs[p.active])) })
  })
  return kept.length ? { panes: kept, focus, args: argsOf(route) } : null
}
/** The route that opens a saved workspace: its layout, else its canvas on its dataset. */
export function routeOf(doc) {
  const st = doc.state || EMPTY_STATE
  const panes = (st.panes || []).length ? st.panes : [{ tabs: ['ws:' + doc.id], active: 0 }]
  const base = toHash({ ...DEFAULT_STATE, panes, focus: st.focus || 0 })
  const args = { c: encArg(doc.dir), ...cleanArgs(st.args) }
  const q = ARG_KEYS.filter((k) => args[k]).map((k) => `${k}=${args[k]}`)
  const r = parseHash(base + (base.includes('?') ? '&' : '?') + q.join('&'))
  return { ...r, w: doc.id }
}

/* ------------------------------------------------------------------ open, close, save */
const docState = () => (store.doc && store.doc.state) || EMPTY_STATE
function setDocState(patch) {
  if (!store.doc) return
  emit({ doc: { ...store.doc, state: { ...docState(), ...patch } } })
  markDirty()
}
function markDirty() {
  if (!store.id || IS_STATIC) return
  if (!store.dirty) emit({ dirty: true })
  clearTimeout(timer)
  timer = setTimeout(() => { timer = null; flushWorkspace() }, SAVE_MS)
}
/** Called by the shell with every route while this workspace is in focus. */
export function noteRoute(route) {
  if (!store.id || route.w !== store.id) return
  const kept = layoutOf(route)
  if (!kept) return
  const layout = JSON.stringify(kept)
  if (layout === lastRoute) return
  lastRoute = layout
  setDocState(JSON.parse(layout))
}
const cleanArgs = (a) => Object.fromEntries(ARG_KEYS.filter((k) => a && typeof a[k] === 'string' && a[k]).map((k) => [k, a[k]]))

/* ------------------------------------------------------------------ merging two windows' saves */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/** One item, three ways: a side that added, changed or removed it since `b` wins over the other side's untouched copy. */
function pick(b, o, t) {
  if (o && t) return same(o, b) ? t : o
  if (o) return b && same(o, b) ? null : o
  return b && same(t, b) ? null : t
}
function mergeBy(key, base = [], ours = [], theirs = []) {
  const m = (xs) => new Map((xs || []).filter(Boolean).map((x) => [key(x), x]))
  const b = m(base), o = m(ours), t = m(theirs)
  return [...new Set([...o.keys(), ...t.keys()])].map((k) => pick(b.get(k), o.get(k), t.get(k))).filter(Boolean)
}
const byId = (x) => x.id
const linkKey = (l) => `${l.from}>${l.to}>${l.kind}`
const entries = (o) => Object.entries(o || {})
/** `ours` with the pins, notes, run notes and board merged against `theirs` since `common`; the layout stays ours. */
export function mergeState(common, ours, theirs) {
  const c = common || EMPTY_STATE, cc = c.canvas || EMPTY_STATE.canvas, oc = ours.canvas || EMPTY_STATE.canvas, tc = theirs.canvas || EMPTY_STATE.canvas
  return {
    ...ours,
    pins: mergeBy(byId, c.pins, ours.pins, theirs.pins),
    notes: mergeBy(byId, c.notes, ours.notes, theirs.notes),
    reviews: Object.fromEntries(mergeBy(([k]) => k, entries(c.reviews), entries(ours.reviews), entries(theirs.reviews))),
    canvas: { ...tc, ...oc, cards: mergeBy(byId, cc.cards, oc.cards, tc.cards), links: mergeBy(linkKey, cc.links, oc.links, tc.links) },
  }
}
// the New workspace flow is about a workspace that does not exist yet: what is typed there is never one's state
const ownTabState = (entries) => (Array.isArray(entries) ? entries : []).filter((e) => !e || e.spec !== FLOW)
function capture() {
  const st = docState()
  return { ...st, tab_state: ownTabState(exportTabState()), scroll: exportTabScrolls() }
}

/** Save now (when anything changed). Resolves when the server has it; never rejects. Saves go one at a time; one
 *  refused because another window saved first is merged with that save (mergeState) and sent again. */
export async function flushWorkspace({ keepalive = false } = {}) {
  clearTimeout(timer); timer = null
  while (inflight) await inflight
  if (!store.id || !store.dirty || !store.doc || IS_STATIC) return
  const id = store.id
  const send = async (revision, name, state) => {
    const body = { revision, name, state }
    // a browser refuses a keepalive request over 64 KB: a bigger one goes as a plain request
    return api(`/workspaces/${checked(id)}`, { method: 'PATCH', body, keepalive: keepalive && JSON.stringify(body).length < KEEPALIVE_MAX })
  }
  const run = async () => {
    emit({ saving: true, dirty: false })
    const state = capture()
    const ourName = store.doc.name
    let common = base || { name: ourName, state }
    let body = state, name = ourName, revision = store.doc.revision, merged = false
    try {
      let saved
      for (let tries = 0; !saved; tries++) {
        try {
          saved = await send(revision, name, body)
        } catch (e) {
          if (!e || e.status !== 409 || tries >= RETRIES) throw e
          const theirs = await api(`/workspaces/${checked(id)}`)
          body = mergeState(common.state, body, theirs.state)
          if (name === common.name) name = theirs.name
          common = { name: theirs.name, state: theirs.state }
          revision = theirs.revision
          merged = true
        }
      }
      base = { name: saved.name, state: body }
      if (store.id === id) {
        // what was done here while the save was on its way is laid over what the server now has
        if (merged) {
          const st = mergeState(state, docState(), body)
          bindCase(st.pins, onPins)
          emit({ doc: { ...store.doc, state: st } })
        }
        emit({ doc: { ...store.doc, revision: saved.revision, updated_at: saved.updated_at, name: store.doc.name === ourName ? saved.name : store.doc.name }, saving: false, error: null, savedAt: saved.updated_at })
      }
      listChanged()
    } catch (e) {
      // kept dirty: the next change, or the next flush, tries again
      if (store.id === id) emit({ saving: false, dirty: true, error: e })
    }
  }
  inflight = run()
  try { await inflight } finally { inflight = null }
}

function onPins(items) { setDocState({ pins: items }) }
let unsubs = []
function apply(doc) {
  importTabState(ownTabState(doc.state.tab_state))
  importTabScrolls(doc.state.scroll)
  bindCase(doc.state.pins, onPins)
  lastRoute = JSON.stringify({ panes: doc.state.panes, focus: doc.state.focus, args: cleanArgs(doc.state.args) })
  base = { name: doc.name, state: doc.state }
  for (const off of unsubs) off()
  unsubs = [subscribeTabState(markDirty), subscribeScroll(markDirty)]
  emit({ id: doc.id, doc, status: 'ready', error: null, dirty: false, saving: false, gen: store.gen + 1 })
}

/** Bring workspace `id` into focus: save the one in focus, fetch this one and put its state back. With
 *  `applyRoute`, its saved layout is opened too (from My Workspaces); without, the hash already says it. */
export async function activate(id, { applyRoute = false } = {}) {
  if (!WS_ID.test(String(id || '')) || IS_STATIC) return null
  if (store.id === id && store.status === 'ready') {
    if (applyRoute && navigate) navigate(routeOf(store.doc))
    return store.doc
  }
  pending = id
  await flushWorkspace()
  emit({ status: 'loading', error: null })
  try {
    const doc = await api(`/workspaces/${checked(id)}/open`, { method: 'POST' })
    if (pending !== id) return null
    if (applyRoute && navigate) navigate(routeOf(doc))   // before the scroll memory is replaced (the shell keeps the old page's)
    apply(doc)
    listChanged()
    return doc
  } catch (e) {
    if (pending === id) { release(); emit({ ...INITIAL, gen: store.gen, status: 'error', error: e }) }
    return null
  } finally {
    if (pending === id) pending = null
  }
}
export const openWorkspace = (id) => activate(id, { applyRoute: true })

function release() {
  for (const off of unsubs) off()
  unsubs = []
  base = null
  unbindCase()
}
/** No workspace in focus (a hash without w=): save, and the browser's own pins come back. */
export async function deactivate() {
  if (!store.id) return
  await flushWorkspace()
  release()
  emit({ ...INITIAL, gen: store.gen })
}

/** Leave the workspace in focus for My Workspaces: the address drops w=, and the shell saves it on the way out. */
export function closeWorkspace() {
  if (!navigate || typeof location === 'undefined') return
  navigate({ ...parseHash(location.hash), panes: [{ tabs: ['workspaces'], active: 0 }], focus: 0, w: null })
}

/* ------------------------------------------------------------------ create, delete */
/** Old pins (the browser's case file) that belong to `dir`. */
export function pinsOf(dir, items = globalItems()) {
  const names = (s) => String(s || '').split(/[:~]/).slice(1)
  return items.filter((x) => x && (x.dir === dir || names(x.id).includes(dir) || names(x.spec).includes(dir)))
}
/** Create a workspace on dataset `dir` (a name is suggested by the server when none is given). The pins
 *  this browser kept for that dataset move into it. Resolves with the new workspace. */
export async function createWorkspace(dir, name) {
  const body = { dir, state: { pins: pinsOf(dir) } }
  const n = typeof name === 'string' ? name.trim() : ''
  if (n) body.name = n
  const doc = await api('/workspaces', { method: 'POST', body })
  listChanged()
  return doc
}
export async function deleteWorkspace(id) {
  if (store.id === id) {
    await deactivate()
    // the address no longer names it, or the shell would open it again
    if (navigate && typeof location !== 'undefined') navigate({ ...parseHash(location.hash), w: null })
  }
  const out = await api(`/workspaces/${checked(id)}`, { method: 'DELETE' })
  listChanged()
  return out
}
export async function restoreWorkspace(id) {
  const out = await api(`/workspaces/${checked(id)}/restore`, { method: 'POST' })
  listChanged()
  return out
}
/** Rename the workspace in focus; the name travels with the next save. */
export function renameWorkspace(name) {
  const n = String(name || '').trim()
  if (!store.doc || !n) return
  emit({ doc: { ...store.doc, name: n } })
  markDirty()
}

/* ------------------------------------------------------------------ pins, notes, reviews, canvas */
export const pinItem = (item) => pin(item)
export const unpinItem = (id) => unpin(id)
let noteSeq = 0
const noteId = () => `n-${Date.now().toString(36)}${(noteSeq++).toString(36)}`
export function addNote(text, ref = null) {
  const t = String(text || '').trim()
  if (!store.doc || !t) return null
  const note = { id: noteId(), text: t, at: new Date().toISOString(), ref }
  setDocState({ notes: [...docState().notes, note] })
  return note
}
export function updateNote(id, text) { setDocState({ notes: docState().notes.map((n) => (n.id === id ? { ...n, text: String(text) } : n)) }) }
export function removeNote(id) { setDocState({ notes: docState().notes.filter((n) => n.id !== id) }) }
export function saveCanvas({ cards = [], links = [] } = {}) { setDocState({ canvas: { cards, links } }) }

/** The run note kept in the workspace in focus for dataset `dir`, else null (the browser's own copy applies). */
export function readReview(dir, runId) {
  if (!store.doc || store.doc.dir !== dir) return null
  return docState().reviews[runId] || null
}
/** Keep a run note in the workspace in focus; false when none is in focus for `dir`. */
export function writeReview(dir, runId, note) {
  if (!store.doc || store.doc.dir !== dir) return false
  setDocState({ reviews: { ...docState().reviews, [runId]: { text: note.text || '', status: note.status === 'reviewed' ? 'reviewed' : 'unreviewed', saved: note.saved || null } } })
  return true
}

/* ------------------------------------------------------------------ hooks */
const summaries = (data) => (data && Array.isArray(data.workspaces) ? data.workspaces : null)
/** Every saved workspace: { data: summaries[] | null, error, loading, reload }. */
export function useWorkspaces() {
  const r = useApi(IS_STATIC ? null : '/workspaces')
  return { ...r, data: summaries(r.data) }
}
export function useActiveWorkspace() { return useSyncExternalStore(subscribe, getActive, getActive) }
/** One workspace's document: the live one when it is in focus, else from the server. */
export function useWorkspace(id) {
  const ws = useActiveWorkspace()
  const live = ws.id === id && ws.doc
  const r = useApi(!live && !IS_STATIC && WS_ID.test(String(id || '')) ? `/workspaces/${id}` : null)
  return live ? { data: ws.doc, error: null, loading: false, reload: r.reload } : r
}
export function useWorkspaceNotes() { const ws = useActiveWorkspace(); return (ws.doc && ws.doc.state.notes) || [] }

/** Tests: forget the workspace in focus and every timer, as a reload does. */
export function resetWorkspaces() {
  clearTimeout(timer); timer = null; inflight = null; pending = null; lastRoute = ''; navigate = null; base = null
  for (const off of unsubs) off()
  unsubs = []
  store = INITIAL
  const ls = [...listeners]
  for (const l of ls) l()
}
