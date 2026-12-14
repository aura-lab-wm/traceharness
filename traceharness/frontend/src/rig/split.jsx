/* Rig · split.jsx — a list or panel beside the page can be dragged wider or narrower, the same on every page and as the
   left sidebar's edge: the width is kept per place, arrows do the same, a double-click puts the page's usual width back.
   The edge is its own zero-width column between the list and the page (split.css), so no layout has to make room. */
import { useCallback, useRef, useState } from 'react'
import './split.css'

const STEP = 16          // one arrow press
const KEY = (place) => `rig.split.${place}`

/** [width or null, set, reset] for one place: null until the reader drags, so the page keeps its own width rule. */
export function useSplit(place, { min, max }) {
  const clamp = useCallback((w) => Math.round(Math.max(min, Math.min(w, max))), [min, max])
  const [width, setWidth] = useState(() => {
    try {
      const n = Number(localStorage.getItem(KEY(place)))
      return Number.isFinite(n) && n > 0 ? clamp(n) : null
    } catch { return null }
  })
  const set = useCallback((w) => {
    const v = clamp(w)
    setWidth(v)
    try { localStorage.setItem(KEY(place), String(v)) } catch { /* this visit only */ }
  }, [clamp, place])
  const reset = useCallback(() => {
    setWidth(null)
    try { localStorage.removeItem(KEY(place)) } catch { /* nothing kept */ }
  }, [place])
  return [width, set, reset]
}

/** `side` is where the panel sits: a list on the left widens as the edge goes right, a panel on the right as it goes left. */
export function SplitEdge({ side = 'left', width, onWidth, onReset, min, max, label, el }) {
  const ref = useRef(null)
  const dir = side === 'left' ? 1 : -1
  const panel = () => {
    const node = ref.current && ref.current.parentElement
    const other = node && (side === 'left' ? node.previousElementSibling : node.nextElementSibling)
    return width || (other ? Math.round(other.getBoundingClientRect().width) : min)
  }
  const startDrag = (e) => {
    if (e.button) return
    e.preventDefault()
    const x0 = e.clientX, w0 = panel()
    const move = (ev) => onWidth(w0 + dir * (ev.clientX - x0))
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('rg-resizing') }
    document.body.classList.add('rg-resizing')
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    onWidth(panel() + (e.key === 'ArrowRight' ? dir : -dir) * STEP)
  }
  return (
    <div className="rg-resize">
      <div ref={ref} className="rg-resize-edge" role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
        aria-valuenow={width || undefined} aria-valuemin={min} aria-valuemax={max} data-el={el}
        data-hint="Drag to resize; double-click for the usual width" onPointerDown={startDrag} onKeyDown={onKeyDown} onDoubleClick={onReset} />
    </div>
  )
}
