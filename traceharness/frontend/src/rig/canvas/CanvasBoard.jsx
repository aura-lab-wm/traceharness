/* Rig · canvas/CanvasBoard.jsx — a workspace's board: the dotted ground with three lanes, the cards where they sit,
   the lines between them, zoom (− % + Fit) and a mini-map.
   Cards are dragged with the pointer or moved with the arrow keys (Shift for bigger steps); Enter opens one.
   While a card is dragged only that card and the lines redraw; the place is written once, on release. The
   board is in board units: zoom scales it, the view around it scrolls (drag the ground to pan). */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTabState } from '../context'
import { BoardMap } from './BoardMap'
import { LANES, LANE_TOP, GAP, boundsOf, fitZoom, isFitted, linkPath, zoomIn, zoomOut, clampZoom } from './board'

const cx = (...a) => a.filter(Boolean).join(' ')
const STEP = 10, BIG = 50, SLOP = 3
const INTERACTIVE = 'button, a, input, textarea, select, label, summary, [contenteditable="true"]'
const raf = (f) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(f) : setTimeout(f, 16))
const MINI = { w: 150, h: 64 }

const CardFrame = memo(function CardFrame({ card, x, y, left, top, live, dragging, selected, label, Body, info, onDown, onMove, onUp, onKey, onFocus, observe, keysId }) {
  const ref = useRef(null)
  useEffect(() => observe(ref.current, card.id), [card.id, observe])
  return (
    <article ref={ref} className={cx('rg-wsc-card', `k-${card.kind}`, dragging && 'drag', live && 'live', selected && 'sel')} data-el="board-card" data-card-id={card.id}
      data-kind={card.kind} data-x={x} data-y={y} tabIndex={0} aria-label={label} aria-roledescription="card"
      aria-describedby={live ? keysId : undefined} style={{ transform: `translate(${left}px, ${top}px)`, width: card.w }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey} onFocus={onFocus}>
      {card.kind === 'note' && <span className="rg-pinmark rg-wsc-notepin" aria-hidden="true" />}
      <Body id={card.id} info={info} live={live} />
    </article>
  )
})

/** Which cards are in sight, for the mini-map's line. */
function inView(rects, v) {
  return rects.filter((r) => r.x < v.x + v.w && r.x + r.w > v.x && r.y < v.y + v.h && r.y + r.h > v.y).length
}

/** <Board spec cards links infos Body live onMove onNudge onOpen onSelect onHeights extras selected labelOf jumpRef/>
 *  infos: Map id → info for Body; extras: [{key, lane, node, h?, className?}] drawn under the last card of their lane
 *  (the note form, the empty board's hint); jumpRef.current(laneId) scrolls a lane into view. */
export function Board({ spec, cards, links, infos, Body, live, onMove, onNudge, onOpen, onSelect, onHeights, extras = [], selected, labelOf, jumpRef }) {
  const keysId = useId()
  const view = useRef(null)
  const [vp, setVp] = useState({ w: 0, h: 0, left: 0, top: 0 })
  const [sizes, setSizes] = useState({})
  const [drag, setDrag] = useState(null)
  const [zoomKept, setZoomKept] = useTabState(spec, 'zoom', null)
  const hands = useRef({})
  hands.current = { onMove, onNudge, onOpen, onSelect, onHeights, live }

  // each card where it sits, with its measured height; then where it is drawn, the one being dragged under the
  // pointer. The board's size and zoom follow where cards sit, so nothing rescales or shifts during a drag.
  const sitting = useMemo(() => cards.map((c) => ({ ...c, h: sizes[c.id] || c.h })), [cards, sizes])
  const placed = useMemo(() => sitting.map((c) => (drag && drag.id === c.id ? { ...c, x: drag.x, y: drag.y } : c)), [sitting, drag])
  const extraAt = useMemo(() => extras.map((x) => {
    const lane = LANES.find((l) => l.id === x.lane) || LANES[2]
    const y = sitting.filter((c) => c.x < lane.x + lane.w && c.x + c.w > lane.x).reduce((m, c) => Math.max(m, c.y + c.h + GAP), LANE_TOP)
    return { ...x, x: lane.x, y, w: lane.w, h: x.h || 220 }
  }), [extras, sitting])
  const b = useMemo(() => boundsOf([...sitting, ...extraAt]), [sitting, extraAt])
  const bw = b.maxX - b.minX, bh = b.maxY - b.minY
  const autoZ = vp.w > 0 ? clampZoom(Math.max(0.5, Math.min(1, vp.w / bw))) : 1
  const z = zoomKept == null ? autoZ : clampZoom(zoomKept)

  /* ---- the view: its size, where it is scrolled; zoom keeps the middle of the view in place */
  useEffect(() => {
    const el = view.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => setVp((v) => ({ ...v, w: el.clientWidth, h: el.clientHeight })))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const scrollPending = useRef(null)
  const ticking = useRef(false)
  const onScroll = () => {
    if (ticking.current) return
    ticking.current = true
    raf(() => { ticking.current = false; const el = view.current; if (el) setVp((v) => ({ ...v, left: el.scrollLeft, top: el.scrollTop })) })
  }
  const zoomTo = (nz) => {
    const el = view.current
    const next = clampZoom(nz)
    if (next === z) return                  // a pending scroll would wait for an unrelated zoom change
    if (el) {
      const mx = (el.scrollLeft + el.clientWidth / 2) / z, my = (el.scrollTop + el.clientHeight / 2) / z
      scrollPending.current = { left: mx * next - el.clientWidth / 2, top: my * next - el.clientHeight / 2 }
    }
    setZoomKept(Math.round(next * 100) / 100)
  }
  useLayoutEffect(() => {
    const el = view.current, s = scrollPending.current
    if (!el || !s) return
    scrollPending.current = null
    el.scrollLeft = Math.max(0, s.left); el.scrollTop = Math.max(0, s.top)
  }, [z])
  const fit = () => {
    const el = view.current
    const next = Math.round(fitZoom(b, el ? el.clientWidth : 0, el ? el.clientHeight : 0) * 100) / 100
    if (next === z) { if (el) { el.scrollLeft = 0; el.scrollTop = 0 } }
    else scrollPending.current = { left: 0, top: 0 }
    setZoomKept(next)
  }
  if (jumpRef) {
    jumpRef.current = (laneId) => {
      const el = view.current, lane = LANES.find((l) => l.id === laneId)
      if (el && lane) { el.scrollLeft = Math.max(0, (lane.x - b.minX) * z - 24); el.scrollTop = 0 }
    }
  }
  const jump = (p) => {
    const el = view.current
    if (!el) return
    el.scrollLeft = Math.max(0, (p.x - b.minX) * z - el.clientWidth / 2)
    el.scrollTop = Math.max(0, (p.y - b.minY) * z - el.clientHeight / 2)
  }

  /* ---- measured heights: the lines and the mini-map follow at once, the workspace keeps them a moment later */
  const ro = useRef(null)
  const els = useRef(new Map())
  const heightTimer = useRef(null)
  const pendingH = useRef({})
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined
    ro.current = new ResizeObserver((entries) => {
      const next = {}
      for (const e of entries) {
        const id = e.target.getAttribute('data-card-id')
        if (!id) continue
        // a card with a form open (a note being edited) is as tall as the form for a moment: not kept
        if (e.target.querySelector && e.target.querySelector('form')) { delete pendingH.current[id]; continue }
        next[id] = Math.round(e.target.offsetHeight)
      }
      setSizes((s) => { const changed = Object.entries(next).some(([k, v]) => s[k] !== v); return changed ? { ...s, ...next } : s })
      Object.assign(pendingH.current, next)
      clearTimeout(heightTimer.current)
      heightTimer.current = setTimeout(() => { const h = pendingH.current; pendingH.current = {}; if (hands.current.live && hands.current.onHeights) hands.current.onHeights(h) }, 600)
    })
    for (const el of els.current.values()) ro.current.observe(el)
    return () => { ro.current.disconnect(); ro.current = null; clearTimeout(heightTimer.current) }
  }, [])
  const observe = useCallback((el, id) => {
    if (!el) return undefined
    els.current.set(id, el)
    if (ro.current) ro.current.observe(el)
    return () => { els.current.delete(id); if (ro.current) ro.current.unobserve(el) }
  }, [])

  /* ---- moving a card: pointer drag, arrow keys */
  const start = useRef(null)
  const zRef = useRef(z)
  zRef.current = z
  const byId = useRef(new Map())
  byId.current = new Map(cards.map((c) => [c.id, c]))
  const onDown = useCallback((e) => {
    const id = e.currentTarget.getAttribute('data-card-id')
    if (e.button !== 0 || !hands.current.live || (e.target.closest && e.target.closest(INTERACTIVE))) return
    const c = byId.current.get(id)
    if (!c) return
    start.current = { id, px: e.clientX, py: e.clientY, x0: c.x, y0: c.y, moved: false, el: e.currentTarget }
    if (e.currentTarget.setPointerCapture && e.pointerId != null) { try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* not captured: moves still arrive on the card */ } }
  }, [])
  const at = (s, e) => ({ x: Math.round(s.x0 + (e.clientX - s.px) / zRef.current), y: Math.round(s.y0 + (e.clientY - s.py) / zRef.current) })
  const onMovePtr = useCallback((e) => {
    const s = start.current
    if (!s) return
    if (!s.moved && Math.hypot(e.clientX - s.px, e.clientY - s.py) < SLOP) return
    s.moved = true
    const p = at(s, e)
    s.last = p
    if (s.frame) return
    s.frame = true
    raf(() => { s.frame = false; if (start.current === s) setDrag({ id: s.id, x: s.last.x, y: s.last.y }) })
  }, [])
  const onUp = useCallback((e) => {
    const s = start.current
    start.current = null
    if (!s) return
    if (s.moved && e.type !== 'pointercancel') { const p = at(s, e); hands.current.onMove(s.id, p.x, p.y) }
    setDrag(null)
  }, [])
  const onKey = useCallback((e) => {
    if (e.target !== e.currentTarget) return
    const id = e.currentTarget.getAttribute('data-card-id')
    if (e.key === 'Enter') { e.preventDefault(); hands.current.onOpen(id); return }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (!d || !hands.current.live) return
    e.preventDefault()
    const k = e.shiftKey ? BIG : STEP
    hands.current.onNudge(id, d[0] * k, d[1] * k)
  }, [])
  const onFocus = useCallback((e) => { if (e.target === e.currentTarget) hands.current.onSelect(e.currentTarget.getAttribute('data-card-id')) }, [])

  /* ---- panning: drag the ground */
  const pan = useRef(null)
  const panDown = (e) => {
    const el = view.current
    // the view itself is hit only on its scrollbars, which scroll as they always do
    if (e.button !== 0 || e.target === el || e.target.closest('[data-el="board-card"], .rg-wsc-extra, button, a, input, textarea, select')) return
    pan.current = { px: e.clientX, py: e.clientY, l: el.scrollLeft, t: el.scrollTop }
    if (el.setPointerCapture && e.pointerId != null) { try { el.setPointerCapture(e.pointerId) } catch { /* fine */ } }
  }
  const panMove = (e) => { const p = pan.current; if (!p) return; const el = view.current; el.scrollLeft = p.l - (e.clientX - p.px); el.scrollTop = p.t - (e.clientY - p.py) }
  const panUp = () => { pan.current = null }

  const rectOf = useMemo(() => new Map(placed.map((c) => [c.id, c])), [placed])
  const drawn = links.map((l, i) => {
    const a = rectOf.get(l.from), c = rectOf.get(l.to)
    if (!a || !c) return null
    const off = (r) => ({ x: r.x - b.minX, y: r.y - b.minY, w: r.w, h: r.h })
    const p = linkPath(off(a), off(c))
    return <path key={`${l.from}>${l.to}>${i}`} d={p.d} className={l.kind === 'about' ? 'about' : 'from'} data-link={l.kind} data-from={l.from} data-to={l.to} />
  })
  const vpBoard = { x: b.minX + vp.left / z, y: b.minY + vp.top / z, w: (vp.w || bw * z) / z, h: (vp.h || bh * z) / z }
  const n = placed.length, seen = vp.w ? inView(placed, vpBoard) : n
  const miniRows = placed.map((c) => [c.kind, c.x, c.y, c.w, c.h])
  const idx = new Map(placed.map((c, i) => [c.id, i]))
  const miniLinks = links.filter((l) => idx.has(l.from) && idx.has(l.to)).map((l) => [idx.get(l.from), idx.get(l.to), l.kind])

  return (
    <div className="rg-wsc" data-el="workspace-board">
      <p id={keysId} className="sr-only">Enter opens the card. Arrow keys move it, with Shift in bigger steps.</p>
      <div className="rg-wsc-view rg-board-dots" ref={view} onScroll={onScroll} onPointerDown={panDown} onPointerMove={panMove} onPointerUp={panUp} onPointerCancel={panUp}
        role="region" aria-label="Board: data, results and analysis" data-tour="board">
        <div className="rg-wsc-stage" style={{ width: bw * z, height: bh * z }}>
          <div className="rg-wsc-board" style={{ width: bw, height: bh, transform: `scale(${z})` }}>
            {LANES.map((l) => (
              <section key={l.id} className="rg-wsc-lane" data-el="board-lane" data-lane={l.id} aria-label={l.label} style={{ transform: `translate(${l.x - b.minX}px, ${16 - b.minY}px)`, width: l.w }}>
                <h2>{l.label}</h2><p>{l.ask}</p>
              </section>
            ))}
            <svg className="rg-wsc-lines" data-el="board-lines" width={bw} height={bh} aria-hidden="true">{drawn}</svg>
            {cards.map((c) => {
              const p = rectOf.get(c.id)
              return (
                <CardFrame key={c.id} card={c} x={p.x} y={p.y} left={p.x - b.minX} top={p.y - b.minY} live={live} dragging={!!drag && drag.id === c.id} selected={selected === c.id}
                  label={labelOf(c.id)} Body={Body} info={infos.get(c.id)} onDown={onDown} onMove={onMovePtr} onUp={onUp} onKey={onKey} onFocus={onFocus} observe={observe} keysId={keysId} />
              )
            })}
            {extraAt.map((x) => (
              <div key={x.key} className={cx('rg-wsc-extra', x.className)} style={{ transform: `translate(${x.x - b.minX}px, ${x.y - b.minY}px)`, width: x.w }}>{x.node}</div>
            ))}
          </div>
        </div>
      </div>
      <div className="rg-wsc-foot">
      <div className="rg-wsc-tools" data-tour="board-tools">
        <div className="rg-wsc-zoom" role="group" aria-label="Zoom">
          <button type="button" data-el="board-zoom-out" aria-label="Zoom out" onClick={() => zoomTo(zoomOut(z))}>−</button>
          <output data-el="board-zoom" aria-live="polite">{Math.round(z * 100)}%</output>
          <button type="button" data-el="board-zoom-in" aria-label="Zoom in" onClick={() => zoomTo(zoomIn(z))}>+</button>
          <button type="button" className="fit" data-el="board-fit" onClick={fit} disabled={isFitted(b, z, vp)}
            data-hint={isFitted(b, z, vp) ? 'The whole board is in view' : 'Show the whole board'}>Fit</button>
        </div>
        <p className="rg-wsc-legend" aria-hidden="true">
          <span><svg viewBox="0 0 28 8"><path d="M1 4h26" /></svg>comes from</span>
          <span><svg viewBox="0 0 28 8"><path d="M1 4h26" className="about" /></svg>note is about</span>
        </p>
      </div>
      <div className="rg-wsc-mini" data-el="board-minimap-box">
        <p>{n === 1 && seen === 1 ? 'The card is in view' : seen === n ? `All ${n} cards in view` : `${seen} of ${n} cards in view`}</p>
        <div className="rg-wsc-minimap"><BoardMap rows={miniRows} links={miniLinks} bounds={b} box={MINI} view={vp.w ? vpBoard : null} onJump={jump} el="board-minimap" /></div>
      </div>
      </div>
    </div>
  )
}
