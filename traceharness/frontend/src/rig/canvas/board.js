/* Rig · canvas/board.js — the model of a workspace's board. PURE.

   A board has a card for the dataset, one per pin and one per note (the pins and notes are the content;
   state.canvas only keeps where each card sits and the lines). Cards start in three lanes by kind:
     Data       the dataset, runs, steps
     Analysis   result cells, figures (the lane keeps its id 'results')
     Notes      answers to questions, notes (id 'analysis')
   Lines are { from, to, kind }:
     'from'   a result or a step comes from a card in the Data lane (a run of its cell, its run, or the
              dataset). Worked out again on every sync, never edited by hand.
     'about'  a note is about a card. Set by the reader, kept while both cards exist.
   Every function returns a new board and leaves its input as it was. */

export const DATA_ID = 'data'
export const LANES = Object.freeze([
  Object.freeze({ id: 'data', label: 'Data', fill: 'pin a run or a step from a Data page', ask: 'What happened?', x: 0, w: 300 }),
  Object.freeze({ id: 'results', label: 'Analysis', fill: 'pin a cell or a figure from an Analysis page', ask: 'How well did it go, and at what cost?', x: 380, w: 340 }),
  Object.freeze({ id: 'analysis', label: 'Notes', fill: 'add a note, or pin an answer from the Overview\'s questions', ask: 'What does it mean?', x: 800, w: 300 }),
])
/** Cards start under the lane heads. */
export const LANE_TOP = 96
export const GAP = 24
/** The ground kept around the cards. */
export const BOARD_PAD = 40
const PAD = BOARD_PAD
const KIND_LANE = { dataset: 'data', run: 'data', event: 'data', cell: 'results', figure: 'results', pin: 'results', answer: 'analysis', note: 'analysis' }
// a first guess at a card's height; the board measures the real one
const EST_H = { dataset: 420, run: 230, event: 210, cell: 230, figure: 260, pin: 200, answer: 240, note: 170 }
const PIN_KINDS = ['run', 'event', 'cell', 'figure', 'answer']
/** The most cards a workspace file keeps (backend/workspace_schema.py LIMITS.cards). */
export const CARDS_MAX = 1000
/** At most this many runs of a cell draw a line to it. */
const MAX_FROM = 3

export const laneOf = (kind) => LANES.find((l) => l.id === (KIND_LANE[kind] || 'results'))
export const cardKindOfPin = (pin) => (PIN_KINDS.includes(pin && pin.kind) ? pin.kind : 'pin')

/** FNV-1a over a string from a seed. */
function fnv(s, seed) {
  let h = seed >>> 0
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}
/** A pin's card id: a pin id may hold any character and be long, a card id is short and plain. */
export const cardIdOfPin = (pinId) => { const s = String(pinId); return `p-${fnv(s, 0x811c9dc5)}${fnv(s, 0x9e3779b1)}` }

const overlapsColumn = (c, lane) => c.x < lane.x + lane.w && c.x + c.w > lane.x
const round = (n) => Math.round(Number(n) || 0)

/** The cards a workspace should have, in order: the dataset, the pins, the notes. */
function wanted(dir, pins, notes) {
  const out = [{ id: DATA_ID, kind: 'dataset', ref: String(dir || ''), pin: null }]
  const seen = new Set([DATA_ID])
  for (const p of pins || []) {
    if (out.length >= CARDS_MAX) return out
    if (!p || typeof p.id !== 'string') continue
    const id = cardIdOfPin(p.id)
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ id, kind: cardKindOfPin(p), ref: p.id, pin: p })
  }
  for (const n of notes || []) {
    if (out.length >= CARDS_MAX) return out
    if (!n || typeof n.id !== 'string' || seen.has(n.id)) continue
    seen.add(n.id)
    out.push({ id: n.id, kind: 'note', ref: n.id, pin: null })
  }
  return out
}

/** The 'from' lines: where each result and step comes from. */
function fromLines(want) {
  const runs = want.filter((w) => w.kind === 'run')
  const out = []
  for (const w of want) {
    const p = w.pin
    if (!p || w.kind === 'run') continue
    if (w.kind === 'event') {
      const r = runs.find((x) => x.pin.run != null && x.pin.run === p.run)
      out.push({ from: w.id, to: r ? r.id : DATA_ID, kind: 'from' })
      continue
    }
    const mine = w.kind === 'cell' || (w.kind === 'figure' && p.model && p.harness)
      ? runs.filter((x) => x.pin.model === p.model && x.pin.harness === p.harness && (!p.dir || !x.pin.dir || x.pin.dir === p.dir)).slice(0, MAX_FROM)
      : []
    if (mine.length) for (const r of mine) out.push({ from: w.id, to: r.id, kind: 'from' })
    else out.push({ from: w.id, to: DATA_ID, kind: 'from' })
  }
  return out
}

/** The board for these pins and notes: kept places for cards it already had, new cards under the lowest card of
 *  their lane, 'from' lines worked out again and 'about' lines kept while both ends exist. */
export function syncCanvas({ dir, pins, notes, canvas }) {
  const have = new Map(((canvas && canvas.cards) || []).map((c) => [c.id, c]))
  const want = wanted(dir, pins, notes)
  const placed = []
  for (const w of want) {
    const c = have.get(w.id)
    if (c) placed.push({ id: c.id, kind: w.kind, ref: w.ref, x: c.x, y: c.y, w: c.w, h: c.h })
  }
  for (const w of want) {
    if (have.has(w.id)) continue
    const lane = laneOf(w.kind)
    const below = placed.filter((c) => overlapsColumn(c, lane)).reduce((m, c) => Math.max(m, c.y + c.h + GAP), LANE_TOP)
    placed.push({ id: w.id, kind: w.kind, ref: w.ref, x: lane.x, y: below, w: lane.w, h: EST_H[w.kind] || 150 })
  }
  const order = new Map(want.map((w, i) => [w.id, i]))
  const cards = placed.sort((a, b) => order.get(a.id) - order.get(b.id))
  const ids = new Set(cards.map((c) => c.id))
  const kinds = new Map(cards.map((c) => [c.id, c.kind]))
  const seen = new Set()
  const about = ((canvas && canvas.links) || []).filter((l) => {
    const key = `${l.from}>${l.to}`
    const ok = l.kind === 'about' && kinds.get(l.from) === 'note' && ids.has(l.to) && l.from !== l.to && !seen.has(key)
    seen.add(key)
    return ok
  }).map((l) => ({ from: l.from, to: l.to, kind: 'about' }))
  return { cards, links: [...fromLines(want), ...about] }
}

const sig = (c) => JSON.stringify([(c && c.cards) || [], (c && c.links) || []])
export const sameCanvas = (a, b) => sig(a) === sig(b)
/** Only the dataset card, where it starts: nothing a reader did, so nothing to write. */
export function isBareCanvas(c) {
  const cards = (c && c.cards) || []
  return cards.length === 1 && cards[0].id === DATA_ID && cards[0].x === LANES[0].x && cards[0].y === LANE_TOP && !((c.links || []).length)
}

export function moveCard(canvas, id, x, y) {
  if (!canvas.cards.some((c) => c.id === id)) return canvas
  return { ...canvas, cards: canvas.cards.map((c) => (c.id === id ? { ...c, x: round(x), y: round(y) } : c)) }
}
export function nudgeCard(canvas, id, dx, dy) {
  const c = canvas.cards.find((x) => x.id === id)
  return c ? moveCard(canvas, id, c.x + dx, c.y + dy) : canvas
}
/** Measured heights ({id: px}) in place of the stored ones that are off by more than 4 px. A card that grew
 *  pushes the cards under it in its column down by as much, so a first guess that was short never leaves cards
 *  lying on each other; a card that shrank pulls nothing up. */
export function withHeights(canvas, heights) {
  let cards = canvas.cards
  const grown = cards.filter((c) => heights[c.id] > 0 && Math.abs(heights[c.id] - c.h) > 4).sort((a, b) => a.y - b.y)
  if (!grown.length) return canvas
  for (const g of grown) {
    const cur = cards.find((c) => c.id === g.id)
    const h = round(heights[g.id])
    const by = h - cur.h
    const bottom = cur.y + cur.h
    cards = cards.map((c) => {
      if (c.id === g.id) return { ...c, h }
      const under = by > 0 && c.x < cur.x + cur.w && c.x + c.w > cur.x && c.y >= bottom - 2
      return under ? { ...c, y: c.y + by } : c
    })
  }
  return { ...canvas, cards }
}

/** The card note `noteId` is about, or null. */
export function aboutOf(canvas, noteId) {
  const l = ((canvas && canvas.links) || []).find((x) => x.kind === 'about' && x.from === noteId)
  return l ? l.to : null
}
/** Note `noteId` is about `target` (a card id), or about nothing (null). */
export function setAbout(canvas, noteId, target) {
  const links = canvas.links.filter((l) => !(l.kind === 'about' && l.from === noteId))
  return { ...canvas, links: target && target !== noteId ? [...links, { from: noteId, to: target, kind: 'about' }] : links }
}

/** The box that holds every card and the lane heads. */
export function boundsOf(cards) {
  const right = LANES[LANES.length - 1]
  let minX = 0, minY = 0, maxX = right.x + right.w, maxY = LANE_TOP + 120
  for (const c of cards) {
    minX = Math.min(minX, c.x); minY = Math.min(minY, c.y)
    maxX = Math.max(maxX, c.x + c.w); maxY = Math.max(maxY, c.y + c.h)
  }
  return { minX: minX - PAD, minY, maxX: maxX + PAD, maxY: maxY + PAD }
}

export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 2
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
export const clampZoom = (z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(z) || 1))
export const zoomIn = (z) => STEPS.find((s) => s > z + 0.001) || ZOOM_MAX
export const zoomOut = (z) => [...STEPS].reverse().find((s) => s < z - 0.001) || ZOOM_MIN
/** The zoom that shows the whole box in a view of w × h, never above 100%. */
export function fitZoom(b, w, h) {
  const bw = b.maxX - b.minX, bh = b.maxY - b.minY
  if (!(w > 0) || !(h > 0) || !(bw > 0) || !(bh > 0)) return 1
  return clampZoom(Math.min(1, w / bw, h / bh))
}

/** Fit has nothing to do: the zoom is already the fit zoom of a measured view, scrolled to the top left. */
export function isFitted(b, z, vp) {
  if (!(vp && vp.w > 0 && vp.h > 0)) return false
  return Math.round(fitZoom(b, vp.w, vp.h) * 100) / 100 === z && vp.left < 1 && vp.top < 1
}

/** The path of a line from card a to card b (rects {x, y, w, h}): side to facing side, or bottom to top when
 *  one is above the other; `mid` is its middle. */
export function linkPath(a, b) {
  const acx = a.x + a.w / 2, acy = a.y + a.h / 2, bcx = b.x + b.w / 2, bcy = b.y + b.h / 2
  let sx, sy, ex, ey, vertical = false
  if (a.x >= b.x + b.w) { sx = a.x; sy = acy; ex = b.x + b.w; ey = bcy }
  else if (b.x >= a.x + a.w) { sx = a.x + a.w; sy = acy; ex = b.x; ey = bcy }
  else { vertical = true; sx = acx; ex = bcx; if (a.y > b.y) { sy = a.y; ey = b.y + b.h } else { sy = a.y + a.h; ey = b.y } }
  const r = (n) => Math.round(n)
  if (vertical) {
    const d = Math.max(30, Math.abs(ey - sy) / 2) * (ey > sy ? 1 : -1)
    return { d: `M${r(sx)} ${r(sy)} C${r(sx)} ${r(sy + d)} ${r(ex)} ${r(ey - d)} ${r(ex)} ${r(ey)}`, mid: { x: (sx + ex) / 2, y: (sy + ey) / 2 } }
  }
  const d = Math.max(40, Math.abs(ex - sx) / 2) * (ex > sx ? 1 : -1)
  return { d: `M${r(sx)} ${r(sy)} C${r(sx + d)} ${r(sy)} ${r(ex - d)} ${r(ey)} ${r(ex)} ${r(ey)}`, mid: { x: (sx + ex) / 2, y: (sy + ey) / 2 } }
}

/** The cards lane by lane (by kind), each lane top to bottom then left to right: the order a phone stacks them. */
export function readingOrder(cards) {
  return LANES.map((lane) => ({
    lane,
    cards: cards.filter((c) => laneOf(c.kind).id === lane.id).sort((a, b) => a.y - b.y || a.x - b.x),
  }))
}

/** Map rows [kind, x, y, w, h] drawn into a box {w, h}: [{kind, x, y, w, h}] in the same order, with the scale. */
export function projectCards(rows, box, bounds) {
  const cards = rows.map(([kind, x, y, w, h]) => ({ kind, x, y, w, h }))
  const b = bounds || boundsOf(cards)
  const s = Math.min(box.w / (b.maxX - b.minX), box.h / (b.maxY - b.minY))
  const ox = (box.w - (b.maxX - b.minX) * s) / 2, oy = (box.h - (b.maxY - b.minY) * s) / 2
  return cards.map((c) => ({ kind: c.kind, x: ox + (c.x - b.minX) * s, y: oy + (c.y - b.minY) * s, w: c.w * s, h: c.h * s, s }))
}
