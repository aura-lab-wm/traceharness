/* The board's model (board.js): which cards a workspace has, where new ones land, the lines between them,
   moving, zoom and the reading order on a phone. Every name and value here is invented. */
import { describe, expect, it } from 'vitest'
import {
  CARDS_MAX, DATA_ID, LANES, LANE_TOP, GAP, cardIdOfPin, laneOf, syncCanvas, sameCanvas, moveCard, nudgeCard, setAbout, aboutOf,
  BOARD_PAD, boundsOf, fitZoom, isFitted, zoomIn, zoomOut, ZOOM_MIN, ZOOM_MAX, linkPath, readingOrder, withHeights, projectCards, isBareCanvas,
} from './board'

const DIR = 'toy_runs'
const run = (id, model = 'acme/alpha', harness = 'base') => ({ id: `run:${id}`, kind: 'run', label: `run ${id}`, spec: `run:${id}`, dir: DIR, run: id, model, harness, value: 'alpha · base · passed' })
const step = (rid, seq) => ({ id: `event:${rid}:${seq}`, kind: 'event', label: `${rid} #${seq}`, spec: `span:${rid}:${seq}`, dir: DIR, run: rid, seq })
const cell = (model = 'acme/alpha', harness = 'base') => ({ id: `cell:${DIR}:${model}:${harness}`, kind: 'cell', label: 'cell', spec: 'ds:x', dir: DIR, model, harness, value: '50.0% · 2/4' })
const fig = (name) => ({ id: `figure:${DIR}:${name}`, kind: 'figure', label: name, spec: `an:${DIR}:${name}`, dir: DIR })
const answer = (q) => ({ id: `answer:${DIR}:${q}`, kind: 'answer', label: q, spec: `q:${DIR}:${q}`, dir: DIR })
const note = (id, text = 'a note') => ({ id, text, at: '2026-01-01T00:00:00Z', ref: null })
const EMPTY = { cards: [], links: [] }
const sync = (pins = [], notes = [], canvas = EMPTY) => syncCanvas({ dir: DIR, pins, notes, canvas })
const byId = (c, id) => c.cards.find((x) => x.id === id)

describe('the cards of a workspace', () => {
  it('a pin card id is short, plain and the same every time, whatever the pin id holds', () => {
    const id = cardIdOfPin('cell:toy:meta-llama/Llama 3.1 8B:base line')
    expect(id).toMatch(/^p-[0-9a-f]{16}$/)
    expect(cardIdOfPin('cell:toy:meta-llama/Llama 3.1 8B:base line')).toBe(id)
    expect(cardIdOfPin('cell:toy:other')).not.toBe(id)
  })
  it('the dataset, every pin and every note get a card in the lane of their kind', () => {
    const c = sync([run('r1'), step('r1', 3), cell(), fig('fit'), answer('repeats')], [note('n-1')])
    expect(c.cards.map((x) => [x.kind, laneOf(x.kind).id])).toEqual([
      ['dataset', 'data'], ['run', 'data'], ['event', 'data'], ['cell', 'results'], ['figure', 'results'], ['answer', 'analysis'], ['note', 'analysis']])
    expect(byId(c, DATA_ID)).toMatchObject({ kind: 'dataset', ref: DIR, x: LANES[0].x, y: LANE_TOP })
    expect(byId(c, cardIdOfPin('run:r1')).ref).toBe('run:r1')
    expect(byId(c, 'n-1').ref).toBe('n-1')
  })
  it('a new card lands under the lowest card of its lane; a moved card keeps its place', () => {
    const first = sync([fig('a')])
    const a = byId(first, cardIdOfPin(fig('a').id))
    expect([a.x, a.y]).toEqual([LANES[1].x, LANE_TOP])
    const moved = moveCard(first, a.id, 900, 700)
    const second = sync([fig('a'), fig('b')], [], moved)
    expect(byId(second, a.id)).toMatchObject({ x: 900, y: 700 })
    const b = byId(second, cardIdOfPin(fig('b').id))
    // the moved card left the Results column, so b starts at the top of it
    expect([b.x, b.y]).toEqual([LANES[1].x, LANE_TOP])
    const third = sync([fig('a'), fig('b'), fig('c')], [], second)
    const c = byId(third, cardIdOfPin(fig('c').id))
    expect(c.y).toBe(b.y + b.h + GAP)
  })
  it('a card whose pin or note is gone leaves the board with its lines; the dataset card stays', () => {
    const c = setAbout(sync([fig('a')], [note('n-1')]), 'n-1', cardIdOfPin(fig('a').id))
    const after = sync([], [note('n-1')], c)
    expect(after.cards.map((x) => x.id)).toEqual([DATA_ID, 'n-1'])
    expect(after.links).toEqual([])
  })
  it('the same pins, notes and places give an equal board (nothing to save)', () => {
    const c = sync([run('r1'), fig('a')], [note('n-1')])
    expect(sameCanvas(sync([run('r1'), fig('a')], [note('n-1')], c), c)).toBe(true)
    expect(sameCanvas(moveCard(c, DATA_ID, 5, 5), c)).toBe(false)
  })
  it('a board holds at most as many cards as a workspace file may keep', () => {
    const many = Array.from({ length: 1200 }, (_, i) => fig(`f${i}`))
    const c = sync(many, [note('n-1')])
    expect(c.cards.length).toBe(CARDS_MAX)
    expect(c.cards[0].id).toBe(DATA_ID)
  })
  it('a bare board (the dataset card where it starts, nothing else) is not worth saving', () => {
    expect(isBareCanvas(sync())).toBe(true)
    expect(isBareCanvas(moveCard(sync(), DATA_ID, 40, LANE_TOP))).toBe(false)
    expect(isBareCanvas(sync([], [note('n-1')]))).toBe(false)
  })
})

describe('the lines', () => {
  const kinds = (c) => c.links.map((l) => [l.from, l.to, l.kind])
  it('a result comes from the runs of its cell when they are pinned, else from the dataset', () => {
    const lone = sync([cell()])
    expect(kinds(lone)).toEqual([[cardIdOfPin(cell().id), DATA_ID, 'from']])
    const withRuns = sync([run('r1'), run('r2'), run('r3', 'acme/beta'), cell()])
    expect(kinds(withRuns)).toEqual([[cardIdOfPin(cell().id), cardIdOfPin('run:r1'), 'from'], [cardIdOfPin(cell().id), cardIdOfPin('run:r2'), 'from']])
  })
  it('a step comes from its run when the run is pinned, else from the dataset; a figure and an answer from the dataset', () => {
    expect(kinds(sync([step('r1', 3)]))).toEqual([[cardIdOfPin(step('r1', 3).id), DATA_ID, 'from']])
    expect(kinds(sync([run('r1'), step('r1', 3)]))).toEqual([[cardIdOfPin(step('r1', 3).id), cardIdOfPin('run:r1'), 'from']])
    expect(kinds(sync([fig('fit'), answer('q1')]))).toEqual([[cardIdOfPin(fig('fit').id), DATA_ID, 'from'], [cardIdOfPin(answer('q1').id), DATA_ID, 'from']])
  })
  it('a run is data: it draws no line of its own', () => {
    expect(sync([run('r1')]).links).toEqual([])
  })
  it('a note is about one card; setting it again replaces the line, null removes it', () => {
    const c0 = sync([fig('a'), fig('b')], [note('n-1')])
    const a = cardIdOfPin(fig('a').id), b = cardIdOfPin(fig('b').id)
    const c1 = setAbout(c0, 'n-1', a)
    expect(aboutOf(c1, 'n-1')).toBe(a)
    const c2 = setAbout(c1, 'n-1', b)
    expect(c2.links.filter((l) => l.kind === 'about')).toEqual([{ from: 'n-1', to: b, kind: 'about' }])
    expect(aboutOf(setAbout(c2, 'n-1', null), 'n-1')).toBe(null)
    expect(c0.links.some((l) => l.kind === 'about')).toBe(false)   // the old board is not changed
  })
  it('an "about" line kept on the board survives a sync; one to a card that is gone does not', () => {
    const a = cardIdOfPin(fig('a').id)
    const c = setAbout(sync([fig('a')], [note('n-1')]), 'n-1', a)
    expect(aboutOf(sync([fig('a')], [note('n-1')], c), 'n-1')).toBe(a)
    expect(aboutOf(sync([fig('b')], [note('n-1')], c), 'n-1')).toBe(null)
  })
  it('a line runs from the side of one card to the facing side of the other', () => {
    const left = { x: 0, y: 0, w: 100, h: 50 }, right = { x: 300, y: 100, w: 100, h: 50 }
    expect(linkPath(right, left).d.startsWith('M300 125')).toBe(true)
    expect(linkPath(right, left).d.endsWith('100 25')).toBe(true)
    expect(linkPath(left, right).d.startsWith('M100 25')).toBe(true)
    // one above the other: bottom to top
    const below = { x: 0, y: 200, w: 100, h: 50 }
    expect(linkPath(below, left).d.startsWith('M50 200')).toBe(true)
    expect(linkPath(below, left).d.endsWith('50 50')).toBe(true)
  })
})

describe('moving, measuring, zooming', () => {
  it('moving and nudging return a new board with whole-number places', () => {
    const c = sync()
    const m = moveCard(c, DATA_ID, 10.6, 20.2)
    expect(byId(m, DATA_ID)).toMatchObject({ x: 11, y: 20 })
    expect(byId(c, DATA_ID)).toMatchObject({ x: LANES[0].x, y: LANE_TOP })
    expect(byId(nudgeCard(m, DATA_ID, -10, 50), DATA_ID)).toMatchObject({ x: 1, y: 70 })
    expect(moveCard(c, 'nope', 1, 1)).toBe(c)
  })
  it('measured heights replace the estimates only when they differ by more than a few pixels', () => {
    const c = sync([fig('a')])
    const id = cardIdOfPin(fig('a').id)
    const h = byId(c, id).h
    expect(withHeights(c, { [id]: h + 2 })).toBe(c)
    expect(byId(withHeights(c, { [id]: h + 40.4 }), id).h).toBe(h + 40)
  })
  it('a card that grew pushes the cards under it in its column down by as much; others stay', () => {
    const c0 = sync([run('r1'), run('r2'), fig('a')])
    const r1 = cardIdOfPin('run:r1'), r2 = cardIdOfPin('run:r2'), a = cardIdOfPin(fig('a').id)
    const before = Object.fromEntries(c0.cards.map((x) => [x.id, { ...x }]))
    const grown = withHeights(c0, { [DATA_ID]: before[DATA_ID].h + 100 })
    expect(byId(grown, r1).y).toBe(before[r1].y + 100)
    expect(byId(grown, r2).y).toBe(before[r2].y + 100)
    expect(byId(grown, a).y).toBe(before[a].y)                        // another lane
    expect(byId(grown, DATA_ID).y).toBe(before[DATA_ID].y)
    // a card that shrank pulls nothing up
    const shrunk = withHeights(c0, { [DATA_ID]: before[DATA_ID].h - 100 })
    expect(byId(shrunk, r1).y).toBe(before[r1].y)
  })
  it('the bounds hold every card and the lane heads; Fit makes them fit the view, never above 100%', () => {
    const c = moveCard(sync([fig('a')]), DATA_ID, -200, 1500)
    const b = boundsOf(c.cards)
    expect(b.minX).toBe(-200 - BOARD_PAD)
    expect(b.minY).toBe(0)
    expect(b.maxY).toBeGreaterThanOrEqual(1500 + byId(c, DATA_ID).h)
    expect(b.maxX).toBeGreaterThanOrEqual(LANES[2].x + LANES[2].w)
    const z = fitZoom(b, 800, 600)
    expect((b.maxX - b.minX) * z).toBeLessThanOrEqual(800)
    expect((b.maxY - b.minY) * z).toBeLessThanOrEqual(600)
    expect(fitZoom({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, 2000, 2000)).toBe(1)
    expect(fitZoom({ minX: 0, minY: 0, maxX: 1e6, maxY: 1e6 }, 100, 100)).toBe(ZOOM_MIN)
  })
  it('Fit has nothing to do when the zoom is the fit zoom and the view sits at the top left', () => {
    const b = { minX: 0, minY: 0, maxX: 1600, maxY: 800 }
    expect(isFitted(b, 0.5, { w: 800, h: 600, left: 0, top: 0 })).toBe(true)
    expect(isFitted(b, 0.5, { w: 800, h: 600, left: 40, top: 0 })).toBe(false)     // scrolled: Fit brings it back
    expect(isFitted(b, 0.75, { w: 800, h: 600, left: 0, top: 0 })).toBe(false)    // zoomed in
    expect(isFitted(b, 1, { w: 0, h: 0, left: 0, top: 0 })).toBe(false)           // not measured yet
  })
  it('zoom steps up and down and stops at its ends', () => {
    expect(zoomIn(1)).toBeGreaterThan(1)
    expect(zoomOut(1)).toBeLessThan(1)
    expect(zoomIn(ZOOM_MAX)).toBe(ZOOM_MAX)
    expect(zoomOut(ZOOM_MIN)).toBe(ZOOM_MIN)
    expect(zoomIn(0.37)).toBeGreaterThan(0.37)
  })
  it('a small map keeps every card inside its box and keeps their order', () => {
    const c = sync([fig('a'), run('r1')], [note('n-1')])
    const rects = projectCards(c.cards.map((x) => [x.kind, x.x, x.y, x.w, x.h]), { w: 160, h: 100 })
    expect(rects.length).toBe(c.cards.length)
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0); expect(r.y).toBeGreaterThanOrEqual(0)
      expect(r.x + r.w).toBeLessThanOrEqual(160.001); expect(r.y + r.h).toBeLessThanOrEqual(100.001)
    }
    expect(rects.map((r) => r.kind)).toEqual(c.cards.map((x) => x.kind))
  })
})

describe('reading order on a phone', () => {
  it('each lane in turn, top to bottom then left to right, wherever a card was dragged', () => {
    let c = sync([fig('a'), fig('b'), run('r1')], [note('n-1')])
    c = moveCard(c, cardIdOfPin(fig('b').id), LANES[1].x, 10)       // b dragged above a
    c = moveCard(c, 'n-1', LANES[0].x, 5000)                         // a note dragged into the Data column
    const order = readingOrder(c.cards)
    expect(order.map((s) => s.lane.id)).toEqual(['data', 'results', 'analysis'])
    expect(order[0].cards.map((x) => x.id)).toEqual([DATA_ID, cardIdOfPin('run:r1')])
    expect(order[1].cards.map((x) => x.id)).toEqual([cardIdOfPin(fig('b').id), cardIdOfPin(fig('a').id)])
    expect(order[2].cards.map((x) => x.id)).toEqual(['n-1'])           // its lane is its kind's, not where it was dropped
  })
})

describe('the lanes match the workspace sections', () => {
  it('pinned cells sit under Analysis, notes under Notes; the ids saved boards use stay', () => {
    expect(LANES.map((l) => [l.id, l.label])).toEqual([['data', 'Data'], ['results', 'Analysis'], ['analysis', 'Notes']])
  })
})
