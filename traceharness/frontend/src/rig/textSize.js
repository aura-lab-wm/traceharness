/* Rig · textSize.js — Settings › Appearance › Text size, for the whole console: every font, line height and control
   height the pages take from the root, times the reader's choice. Widths stay as they are, so the layout's own width
   rules keep working; the browser's ⌘ + / ⌘ − still zooms the whole window. */
import { useLayoutEffect } from 'react'

export const TEXT_KEY = 'rig.textSize'
export const TEXT_SIZES = [90, 100, 110, 125, 150]
const FLOOR = 11   // the console's smallest text, at any size

const FS = ['2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', 'title', 'fig-sm', 'fig-md', 'fig-narrow', 'fig', 'logo', 'read', 'read-h2', 'read-title']
const LEAD = ['xs', 'sm', 'md', 'lg', 'xl', 'read', 'read-h2', 'read-title']
const H = ['h-xs', 'h-sm', 'h-md', 'h-lg', 'h-btn', 'h-ctl', 'h-row', 'hit']
export const SCALED = [...FS.map((n) => `--rig-fs-${n}`), ...LEAD.map((n) => `--rig-lead-${n}`), ...H.map((n) => `--rig-${n}`)]

export function readTextSize() {
  try {
    const n = Number(localStorage.getItem(TEXT_KEY))
    return TEXT_SIZES.includes(n) ? n : 100
  } catch { return 100 }
}
export function writeTextSize(n) {
  try { localStorage.setItem(TEXT_KEY, String(n)); return true } catch { return false }
}

const px = (n) => `${Math.round(n * 100) / 100}px`

/** {token: scaled size} for every size `read(token)` gives in px; 100% gives nothing to change. */
export function scaledTokens(read, pct) {
  if (pct === 100) return {}
  const out = {}
  for (const name of SCALED) {
    const m = String(read(name) || '').trim().match(/^(\d*\.?\d+)px$/)
    if (!m) continue
    const v = Number(m[1]) * pct / 100
    out[name] = px(name.startsWith('--rig-fs-') ? Math.max(FLOOR, v) : v)
  }
  return out
}

/** Put the scaled sizes on the root, and again whenever the window crosses a width where the page's own sizes change. */
export function useTextSize(ref, pct) {
  useLayoutEffect(() => {
    const apply = () => {
      const el = ref.current
      if (!el) return
      for (const name of SCALED) el.style.removeProperty(name)
      if (pct === 100) return
      const cs = getComputedStyle(el)
      for (const [name, v] of Object.entries(scaledTokens((n) => cs.getPropertyValue(n), pct))) el.style.setProperty(name, v)
    }
    apply()
    const queries = typeof window.matchMedia === 'function'
      ? ['(min-width:1440px)', '(max-width:767px)', '(pointer:coarse)'].map((q) => window.matchMedia(q)) : []
    for (const q of queries) if (q && q.addEventListener) q.addEventListener('change', apply)
    return () => { for (const q of queries) if (q && q.removeEventListener) q.removeEventListener('change', apply) }
  }, [ref, pct])
}
