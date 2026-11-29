/* ====================================================================================
   Rig · context.js — the shell's React context. Views reach the shell ONLY through useRig().

   useRig() returns (full list in /home/claude/rigspec/CONTRACT.md):
     state                      parsed route state (route.js parseHash shape)
     openTab(spec, opts?)       opts: { side: bool (open in the other pane), replace: bool
                                (replace the active tab), chain: {dir,qid}|null (evidence chain;
                                default: a run:/span: tab opened from a chained tab inherits it) }
     replaceTab(spec)           closeTab(pane, i)      focusTab(pane, i)
     rewriteTab(from, to, pane?) rewrites an open tab's spec in place, in one pane (default: the focused
                                one): a page's selections (viewState.js)
     isHere(spec, pane?)        true when spec is the page drawn in that pane as it is shown now (the
                                shell's "you are here": a control that would open it renders inert)
     setDock(id|null)           toggleDock(id)         setPalette(bool)
     maximized                  bool: rail/status bar folded, focused pane only (hash max=1)
     setMax(bool)               toggleMax()            (browser full screen follows on a gesture)
     oracle                     'visible'|'hidden'|'strengthened'       setOracle(oracle)
     openOracle()               opens the status bar's oracle menu (the one oracle control)
     condition                  {dir, model, harness} of the focused tab (resolved) | null; with no
                                dataset tab in focus, the dataset last in focus (stored as 'rig.dataset')
     conditionFor(dir)          {dir, model, harness} remembered for dir, else the default
     setCondition({dir?, model?, harness?})   drives status bar, Asking… sentence and the
                                focused tab (via its view's retarget)
     lab / setLab(bool)         Student Lab (stored as 'hs.studentLab')
     theme ('dark'|'light'|'contrast')    themePref ('dark'|'light'|'contrast'|'system')
                                setTheme(pref) (stored as 'rig.theme'); dark is Graphite, light is
                                Paper, contrast is High contrast
     cvd / setCvd(bool)         colour-blind safe status colours (stored as 'rig.cvd', applied as
                                data-rig-cvd="1": Pass blue, Fail orange)
     startTour()                replays the first-visit tour (Help › Take the tour)
     isMobile                   true at <= 760px
     focusCtx                   ctx() of the focused tab, condition filled in
     selection                  {kind, args} selected in the focused tab (hash sel=), or null
     select(kind, ...args)      select something (null kind clears); the inspector opens on it
     openCondition(anchor)      opens the model × harness menu under `anchor`
     toast(message)             transient status line
   useTabState(spec, key, init) per-tab UI state (search boxes, filters, pages) that survives
                                switching tabs but is NOT deep-linked; a saved workspace keeps it
                                (exportTabState / importTabState).
   usePane()                  { pi, focused, el } of the pane a view is drawn in (el: the pane node,
                                where the inspector slides over)
   ==================================================================================== */
import { createContext, useCallback, useContext, useState } from 'react'

export const RigContext = createContext(null)
export const PaneContext = createContext({ pi: 0, focused: true, el: null })
export function usePane() { return useContext(PaneContext) }

const FALLBACK = {
  state: null, openTab: () => {}, replaceTab: () => {}, closeTab: () => {}, focusTab: () => {}, rewriteTab: () => {}, isHere: () => false,
  maximized: false, setMax: () => {}, toggleMax: () => {},
  setDock: () => {}, toggleDock: () => {}, setPalette: () => {}, oracle: 'hidden', setOracle: () => {}, openOracle: () => {},
  condition: null, conditionFor: (dir) => ({ dir, model: null, harness: null }), setCondition: () => {},
  lab: false, setLab: () => {}, theme: 'dark', themePref: 'dark', setTheme: () => {}, cvd: false, setCvd: () => {}, isMobile: false,
  focusCtx: {}, toast: () => {}, startTour: () => {}, selection: null, select: () => {}, openCondition: () => {}, bumpCrumbs: () => {},
}

export function useRig() { return useContext(RigContext) || FALLBACK }

const tabStore = new Map()
const tabListeners = new Set()
// bumped when a saved workspace puts its own entries back: a page drawn again reads them, not what it held
let tabGen = 0
const tellTabs = () => { const pending = [...tabListeners]; for (const l of pending) l() }
export function useTabState(spec, key, init) {
  const k = spec + '\u0000' + key
  const read = () => (tabStore.has(k) ? tabStore.get(k) : typeof init === 'function' ? init() : init)
  const [st, setSt] = useState(() => ({ k, g: tabGen, v: read() }))
  // a page that stays mounted while its key changes (another event of a ledger, another run of a task) shows
  // the state kept under the new key, not the old one's
  let v = st.v
  if (st.k !== k || st.g !== tabGen) { v = read(); setSt({ k, g: tabGen, v }) }
  const set = useCallback((next) => {
    // kept at once, not in a state updater: a value set just before its page leaves (a step that moves on) stays
    const cur = tabStore.has(k) ? tabStore.get(k) : typeof init === 'function' ? init() : init
    const val = typeof next === 'function' ? next(cur) : next
    tabStore.set(k, val)
    setSt({ k, g: tabGen, v: val })
    tellTabs()
  }, [k]) // eslint-disable-line react-hooks/exhaustive-deps
  return [v, set]
}
export function resetTabState() { tabStore.clear(); tabGen++ }
/** A tab's state outside React (a view's crumbs read whether its step panel is open). */
export const peekTabState = (spec, key) => tabStore.get(spec + '\u0000' + key)

/* A saved workspace keeps the tab state as plain JSON (workspaces.js). A value JSON cannot hold, or one bigger
   than TAB_VALUE_MAX once written, stays in memory for this visit only. */
export const TAB_VALUE_MAX = 64 * 1024
const asJson = (v) => { try { const s = JSON.stringify(v); return s !== undefined && s.length <= TAB_VALUE_MAX ? JSON.parse(s) : undefined } catch { return undefined } }
/** Every entry as [{ spec, key, value }]. */
export function exportTabState() {
  const out = []
  for (const [k, v] of tabStore) {
    const i = k.indexOf('\u0000')
    if (v instanceof Set || v instanceof Map) continue
    const value = asJson(v)
    if (value !== undefined) out.push({ spec: k.slice(0, i), key: k.slice(i + 1), value })
  }
  return out
}
/** Replace the whole store with saved entries; anything malformed is skipped. */
export function importTabState(entries) {
  tabStore.clear()
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e && typeof e.spec === 'string' && typeof e.key === 'string' && e.value !== undefined) tabStore.set(e.spec + '\u0000' + e.key, e.value)
  }
  tabGen++
}
/** Called after every change a page makes to its tab state. */
export function subscribeTabState(fn) { tabListeners.add(fn); return () => tabListeners.delete(fn) }
