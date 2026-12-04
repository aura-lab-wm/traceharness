/* Rig · openWorkspaces.js — the workspaces open in tabs (the switcher in the top bar), in the order they were
   opened, kept in this browser ('rig.ws.open'). Each entry is { id, name, dir }: enough to draw a tab without
   asking the server. Storage that is blocked keeps the tabs for this visit only. */
import { useSyncExternalStore } from 'react'
import { WS_ID } from './route'

const KEY = 'rig.ws.open'
const MAX = 20
const listeners = new Set()
// a copy: a listener may unsubscribe while the others are told
const tell = () => { const ls = Array.from(listeners); for (const l of ls) l() }
const clean = (e) => ({ id: e.id, name: typeof e.name === 'string' ? e.name : '', dir: typeof e.dir === 'string' ? e.dir : '' })
function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(v) ? v.filter((e) => e && WS_ID.test(String(e.id))).map(clean).slice(0, MAX) : []
  } catch { return [] }
}
let open = read()
function set(next) {
  open = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* kept for this visit */ }
  tell()
}

export const getOpen = () => open
export function useOpenWorkspaces() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, getOpen, getOpen)
}
/** A workspace opened (or renamed while open): its tab, added at the end or updated in place. */
export function markOpen(entry) {
  if (!entry || !WS_ID.test(String(entry.id))) return
  const e = clean(entry)
  const i = open.findIndex((x) => x.id === e.id)
  if (i < 0) { set([...open, e].slice(-MAX)); return }
  if (open[i].name !== e.name || open[i].dir !== e.dir) set(open.map((x, j) => (j === i ? e : x)))
}
/** Close a tab; returns the id to show instead (the next tab, else the one before), or null. */
export function closeOpen(id) {
  const i = open.findIndex((x) => x.id === id)
  if (i < 0) return null
  const rest = open.filter((x) => x.id !== id)
  set(rest)
  return rest.length ? rest[Math.min(i, rest.length - 1)].id : null
}
/** The saved list (summaries): tabs of deleted workspaces close, the others take their current names. */
export function keepOpen(summaries) {
  if (!Array.isArray(summaries)) return
  const by = new Map(summaries.map((s) => [s.id, s]))
  const next = open.filter((x) => by.has(x.id)).map((x) => clean({ ...x, name: by.get(x.id).name || x.name, dir: by.get(x.id).dir || x.dir }))
  if (JSON.stringify(next) !== JSON.stringify(open)) set(next)
}
/** Tests: read the stored list again, as a reload does. */
export function resetOpen() { open = read(); tell() }
