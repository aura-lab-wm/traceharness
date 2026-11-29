/* Rig · redirects.js — retired addresses and the page that holds each now. PURE.

   The Add data pages became the doors of New workspace (load, import, record) and Run setup became part of
   Harnesses › Experiments. A link, a bookmark or a reload that names one of them is rewritten once, in place,
   to its new home; every other address opens as it always did (the merged Model × harness page answers to
   an:<dir>:family, :delta and :fit, so those keep their own addresses).
   An Add data page is sent to its door only once the New workspace page draws that door (its view declares
   `doors`): until then the old page opens as it is, so nothing it holds is out of reach. */
import { makeSpec, parseSpec } from './route'
import { harnessSpec } from './harnessViews'

/** Old address → new address, said once for the map in the docs and the test that walks it. */
export const MOVED = Object.freeze([
  ['sources', 'new:import:file', 'Add data › Import files is the file tab of the import door'],
  ['sources:import', 'new:import:file', 'the same page, by its older spelling'],
  ['sources:sample', 'new:import', 'Public sample (the Hugging Face catalog) is the import door'],
  ['recommend', 'new:import:benchmark', 'Which benchmark? is a tab of the import door, over the same catalog'],
  ['capture', 'new:record:manage', 'the whole Session capture page, under the record door'],
  ['sources:capture', 'new:record:manage', 'the same page, by its older spelling'],
  ['sources:disk', 'new:load', 'Results on disk listed the datasets already here: the load door'],
  ['home[:<sort and kind>]', 'new:load', 'Datasets drew the same list as the load door: the load door is the one list'],
  ['an:<dir>:setup[:<model>:<harness>]', 'harnesses:plan:view:experiments (c=<dir>:<model>:<harness>)', 'Run setup plans runs of the dataset in focus, first in Experiments; it opens in view'],
])

/** The door of New workspace an Add data page went to, and the page of that door it opens: [door, spec], or null. */
function doorOf(kind, args) {
  // its sort and kind chip ride along, for the list to open as the old address said
  if (kind === 'home') return ['load', args[0] ? makeSpec('new', 'load', args[0]) : makeSpec('new', 'load')]
  if (kind === 'sources') {
    if (args[0] === 'disk') return ['load', makeSpec('new', 'load')]
    if (args[0] === 'capture') return ['record', makeSpec('new', 'record', 'manage')]
    if (args[0] === 'sample') return ['import', makeSpec('new', 'import')]
    return ['import', makeSpec('new', 'import', 'file')]
  }
  if (kind === 'capture') return ['record', makeSpec('new', 'record', 'manage')]
  if (kind === 'recommend') return ['import', makeSpec('new', 'import', 'benchmark')]
  return null
}
const ALL_DOORS = ['load', 'import', 'record']
/** The doors a New workspace view draws: the ones it names (`doors`), none for the stand-in page of
 *  views/workspaces.jsx, else all three. */
export function doorsOf(view) {
  if (!view) return []
  if (Array.isArray(view.doors)) return view.doors
  return view.file === './views/workspaces.jsx' ? [] : ALL_DOORS
}

/** Where a retired spec goes now: { spec, cond } (cond: the dataset and condition the old address named, for
 *  the c= of the route), or null when the spec is current. `doors` are the doors New workspace draws. */
export function redirectSpec(spec, doors = ALL_DOORS) {
  const s = String(spec || '')
  const { kind, args } = parseSpec(s)
  const door = doorOf(kind, args)
  if (door) return doors.includes(door[0]) ? { spec: door[1] } : null
  if (kind === 'an' && args[1] === 'setup' && args[0]) {
    return { spec: harnessSpec(['plan'], 'experiments'), cond: { dir: args[0], model: args[2] || null, harness: args[3] || null } }
  }
  return null
}

/** A route with every retired tab sent to its new home: { route, changed }. A pane that ends up holding the same
 *  page twice keeps one tab of it; the condition an old Run setup address named becomes the route's c=. */
export function redirectRoute(route, doors = ALL_DOORS) {
  let changed = false
  let cond = route.cond
  const panes = route.panes.map((p) => {
    const tabs = []
    let active = 0
    p.tabs.forEach((t, i) => {
      const r = redirectSpec(t, doors)
      const next = r ? r.spec : t
      if (r) { changed = true; if (r.cond && i === p.active) cond = r.cond }
      const at = tabs.indexOf(next)
      if (at < 0) tabs.push(next)
      if (i === p.active) active = at < 0 ? tabs.length - 1 : at
    })
    return { tabs, active }
  })
  return changed ? { route: { ...route, panes, cond }, changed } : { route, changed }
}
