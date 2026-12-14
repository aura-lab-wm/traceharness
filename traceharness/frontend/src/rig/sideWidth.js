/* Rig · sideWidth.js — the left sidebar's width, as the reader dragged it (WorkspaceSidebar's edge). Narrower than
   SIDE_SNAP it folds to the icon rail; out of the rail past SIDE_SNAP it opens again, never narrower than SIDE_MIN. */
export const SIDEW_KEY = 'rig.sideW'
export const SIDE_MIN = 180, SIDE_DEFAULT = 220, SIDE_MAX = 420
export const SIDE_SNAP = 128   // halfway between the rail and SIDE_MIN
export const SIDE_STEP = 16    // one arrow press
export const RAIL_W = 76       // the rail's width when the page cannot measure it

export const clampSide = (w) => Math.round(Math.max(SIDE_MIN, Math.min(w, SIDE_MAX)))
export function readSideW() {
  try {
    const n = Number(localStorage.getItem(SIDEW_KEY))
    return Number.isFinite(n) && n > 0 ? clampSide(n) : SIDE_DEFAULT
  } catch { return SIDE_DEFAULT }
}
export function keepSideW(w) { try { localStorage.setItem(SIDEW_KEY, String(w)) } catch { /* this visit only */ } }
