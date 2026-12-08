// @vitest-environment jsdom
/* A workspace's board: the dataset card, a card per pin and per note in three lanes, "comes from" and "about"
   lines, moving cards by drag and by keyboard (kept in the workspace), notes about a card, zoom, Fit and the
   mini-map, the empty board, and the stacked board of a phone. Every name and value here is invented. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../test/rig-testing'
import { workspaceServer } from '../../../test/workspace-server'
import { parseHash } from '../route'
import { flushWorkspace, getActive, resetWorkspaces } from '../workspaces'
import { resetOpen } from '../openWorkspaces'
import { cardIdOfPin, DATA_ID } from './board'

const M1 = 'acme/alpha-1'
const RUN0 = '20260101-000000-a00000'
const PINS = [
  { id: `run:${RUN0}`, kind: 'run', label: 'run a00000 · t1', spec: `run:${RUN0}`, value: 'alpha-1 · baseline · passed (hidden oracle)', dir: MINI, run: RUN0, model: M1, harness: 'baseline', task: 't1' },
  { id: `cell:${MINI}:${M1}:baseline`, kind: 'cell', label: 'alpha-1 · baseline · mini', value: '75.0% · 3/4 known (hidden)', spec: `ds:${MINI}:alpha-1:baseline`, dir: MINI, model: M1, harness: 'baseline' },
  { id: `figure:${MINI}:fit`, kind: 'figure', label: 'Two-factor fit · mini', value: 'model 20% · harness 5% · interaction 1%', spec: `an:${MINI}:fit`, dir: MINI },
]
const NOTE = { id: 'n-1', text: 'baseline flips on t2', at: '2026-01-02T10:00:00Z', ref: null }
const FACTS = { [MINI]: { display_name: 'Mini', runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } } }
const FIG = cardIdOfPin(PINS[2].id), CELL = cardIdOfPin(PINS[1].id), RUN = cardIdOfPin(PINS[0].id)

const card = (id) => document.querySelector(`[data-el="board-card"][data-card-id="${id}"]`)
const lines = (kind) => document.querySelectorAll(`[data-el="board-lines"] path[data-link="${kind}"]`)
const tabs = () => parseHash(location.hash).panes.flatMap((p) => p.tabs)
async function openBoard(state = { pins: PINS, notes: [NOTE] }) {
  const server = workspaceServer(FACTS)
  const doc = server.add(MINI, 'Study board', state)
  renderRig(`#/rig/ws:${doc.id}?w=${doc.id}`, { data: rigFixture(), fetchImpl: server.fetch })
  await waitFor(() => expect(getActive().status).toBe('ready'))
  await waitFor(() => expect(document.querySelector('[data-el="workspace-canvas"]')).toBeTruthy())
  return { server, id: doc.id }
}
const saved = async (server, id) => { await act(async () => { await flushWorkspace() }); return server.docs.get(id).state }

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen(); delete window.matchMedia })

describe('the workspace board', () => {
  it('draws the lanes, the dataset card, a card per pin and note, and the lines between them', async () => {
    await openBoard()
    const board = await waitFor(() => { const b = document.querySelector('[data-el="workspace-board"]'); expect(b).toBeTruthy(); return b })
    expect([...board.querySelectorAll('[data-el="board-lane"]')].map((l) => l.querySelector('h2').textContent)).toEqual(['Data', 'Analysis', 'Notes'])
    const ds = card(DATA_ID)
    expect(ds.getAttribute('data-kind')).toBe('dataset')
    expect(ds.querySelector('.rg-dsb').textContent).toContain(MINI)
    expect(ds.textContent).toContain('16 runs')
    expect(ds.textContent).toContain('Runs made by the TraceHarness runner')
    expect(document.querySelectorAll('[data-el="workspace-pin"]').length).toBe(3)
    expect(card(FIG).textContent).toContain('Two-factor fit · mini')
    expect(card(FIG).textContent).toContain('model 20% · harness 5% · interaction 1%')
    expect(card('n-1').querySelector('[data-el="workspace-note"] blockquote').textContent).toBe('baseline flips on t2')
    // the cell comes from its pinned run, the figure from the dataset
    expect(lines('from').length).toBe(2)
    expect(lines('about').length).toBe(0)
    expect(document.querySelectorAll('[data-el="board-minimap"] rect[data-kind]').length).toBe(5)
  })

  it('Open on a card opens its page; Enter on a focused card does the same', async () => {
    await openBoard()
    fireEvent.click(within(card(FIG)).getByRole('button', { name: 'Open' }))
    await waitFor(() => expect(tabs()).toContain(`an:${MINI}:fit`))
    act(() => { history.back() })
    await waitFor(() => expect(card(CELL)).toBeTruthy())
    card(CELL).focus()
    fireEvent.keyDown(card(CELL), { key: 'Enter' })
    // a result cell opens on its Results page, the cell in focus (a pin kept with an Overview address too)
    await waitFor(() => expect(tabs()).toContain(`an:${MINI}:family:alpha-1:baseline`))
    expect(tabs()).not.toContain(`ds:${MINI}:alpha-1:baseline`)
  })
  it('Open on a result-cell card opens Model × harness with that cell in focus', async () => {
    await openBoard()
    fireEvent.click(within(card(CELL)).getByRole('button', { name: 'Open' }))
    await waitFor(() => expect(tabs()).toContain(`an:${MINI}:family:alpha-1:baseline`))
  })

  it('a note added about a pinned result shows its About line and a dashed line, and is kept in the workspace', async () => {
    const { server, id } = await openBoard()
    fireEvent.click(document.querySelector('[data-el="workspace-add-note"]'))
    const input = await waitFor(() => { const i = document.querySelector('[data-el="workspace-note-input"]'); expect(i).toBeTruthy(); return i })
    fireEvent.change(input, { target: { value: 'fit says the model matters most' } })
    fireEvent.change(document.querySelector('[data-el="workspace-note-about"]'), { target: { value: FIG } })
    fireEvent.click(document.querySelector('[data-el="workspace-note-add"]'))
    await waitFor(() => expect(document.querySelectorAll('[data-el="workspace-note"]').length).toBe(2))
    const added = [...document.querySelectorAll('[data-el="workspace-note"]')].find((n) => n.textContent.includes('fit says'))
    expect(added.querySelector('[data-el="note-about"]').textContent).toBe('About Two-factor fit · mini')
    expect(lines('about').length).toBe(1)
    const st = await saved(server, id)
    const note = st.notes.find((n) => n.text === 'fit says the model matters most')
    expect(st.canvas.links).toContainEqual({ from: note.id, to: FIG, kind: 'about' })
    expect(st.canvas.cards.some((c) => c.id === note.id && c.kind === 'note')).toBe(true)
  })

  it('a note can be linked from its card: Note on a pin card starts a note about it', async () => {
    await openBoard()
    fireEvent.click(within(card(CELL)).getByRole('button', { name: 'Note' }))
    await waitFor(() => expect(document.querySelector('[data-el="workspace-note-about"]').value).toBe(CELL))
  })

  it('dragging a card moves it, and the place is kept in the workspace', async () => {
    const { server, id } = await openBoard()
    const c = card(FIG)
    const x0 = +c.getAttribute('data-x'), y0 = +c.getAttribute('data-y')
    fireEvent.pointerDown(c, { button: 0, pointerId: 1, clientX: 200, clientY: 200 })
    fireEvent.pointerMove(c, { pointerId: 1, clientX: 260, clientY: 230 })
    fireEvent.pointerMove(c, { pointerId: 1, clientX: 320, clientY: 260 })
    fireEvent.pointerUp(c, { pointerId: 1, clientX: 320, clientY: 260 })
    await waitFor(() => expect(+card(FIG).getAttribute('data-x')).toBe(x0 + 120))
    expect(+card(FIG).getAttribute('data-y')).toBe(y0 + 60)
    const st = await saved(server, id)
    expect(st.canvas.cards.find((x) => x.id === FIG)).toMatchObject({ x: x0 + 120, y: y0 + 60 })
  })

  it('at 50% a drag moves the card twice as far on the board as the pointer went', async () => {
    const { server, id } = await openBoard()
    for (let i = 0; i < 4; i++) fireEvent.click(document.querySelector('[data-el="board-zoom-out"]'))
    expect(document.querySelector('[data-el="board-zoom"]').textContent).toBe('50%')
    const x0 = +card(FIG).getAttribute('data-x'), y0 = +card(FIG).getAttribute('data-y')
    fireEvent.pointerDown(card(FIG), { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(card(FIG), { pointerId: 1, clientX: 130, clientY: 110 })
    fireEvent.pointerUp(card(FIG), { pointerId: 1, clientX: 160, clientY: 120 })
    await waitFor(() => expect(+card(FIG).getAttribute('data-x')).toBe(x0 + 120))
    expect(+card(FIG).getAttribute('data-y')).toBe(y0 + 40)
    expect((await saved(server, id)).canvas.cards.find((x) => x.id === FIG)).toMatchObject({ x: x0 + 120, y: y0 + 40 })
  })

  it('while a card is dragged past the top left the other cards stay where they are', async () => {
    await openBoard()
    const before = card(FIG).style.transform
    fireEvent.pointerDown(card(DATA_ID), { button: 0, pointerId: 1, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(card(DATA_ID), { pointerId: 1, clientX: 50, clientY: 100 })
    await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
    expect(+card(DATA_ID).getAttribute('data-x')).toBe(-250)
    expect(card(FIG).style.transform).toBe(before)
    fireEvent.pointerUp(card(DATA_ID), { pointerId: 1, clientX: 50, clientY: 100 })
  })

  it('a note measured while its form is open does not keep the form\'s height', async () => {
    let fire = null
    const RO = class { constructor(cb) { this.cb = cb; this.els = [] } observe(el) { this.els.push(el); if (el.getAttribute && el.getAttribute('data-card-id')) fire = (t) => this.cb([{ target: t }]) } unobserve() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', RO)
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.querySelector && this.querySelector('form') ? 900 : 0 } })
    try {
      await openBoard()
      fireEvent.click(within(card('n-1')).getByRole('button', { name: 'Edit' }))
      act(() => fire(card('n-1')))                                       // measured with the form open
      fireEvent.click(within(card('n-1')).getByRole('button', { name: 'Save note' }))
      await act(async () => { await new Promise((r) => setTimeout(r, 800)) })
      expect(getActive().doc.state.canvas.cards.find((c) => c.id === 'n-1').h).not.toBe(900)
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', desc)
      vi.unstubAllGlobals()
    }
  })

  it('a save refused as stale keeps the other window\'s note and what it is about', async () => {
    const { server, id } = await openBoard()
    const cur = server.docs.get(id)
    const other = { id: 'n-other', text: 'from the other window', at: '', ref: null }
    server.docs.set(id, { ...cur, revision: cur.revision + 3, state: { ...cur.state, notes: [...cur.state.notes, other],
      canvas: { cards: [...cur.state.canvas.cards, { id: 'n-other', kind: 'note', ref: 'n-other', x: 800, y: 600, w: 300, h: 150 }],
        links: [...cur.state.canvas.links, { from: 'n-other', to: FIG, kind: 'about' }] } } })
    card(DATA_ID).focus()
    fireEvent.keyDown(card(DATA_ID), { key: 'ArrowRight' })
    const st = await saved(server, id)
    expect(st.notes.map((n) => n.id)).toContain('n-other')
    expect(st.canvas.links).toContainEqual({ from: 'n-other', to: FIG, kind: 'about' })
  })

  it('pressing on a button inside a card does not drag the card', async () => {
    await openBoard()
    const x0 = +card(FIG).getAttribute('data-x')
    const btn = within(card(FIG)).getByRole('button', { name: 'Open' })
    fireEvent.pointerDown(btn, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(btn, { pointerId: 1, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(btn, { pointerId: 1, clientX: 200, clientY: 100 })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(+card(FIG).getAttribute('data-x')).toBe(x0)
  })

  it('a card measured taller than first guessed keeps its height and pushes the cards under it down', async () => {
    const tall = 900
    const RO = class { constructor(cb) { this.cb = cb } observe(el) { if (el.getAttribute && el.getAttribute('data-card-id')) setTimeout(() => this.cb([{ target: el }]), 0) } unobserve() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', RO)
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.getAttribute('data-card-id') === DATA_ID ? tall : 0 } })
    try {
      const { server, id } = await openBoard()
      const run0 = +card(RUN).getAttribute('data-y')
      await waitFor(() => expect(getActive().doc.state.canvas.cards.find((c) => c.id === DATA_ID).h).toBe(tall), { timeout: 3000 })
      const st = await saved(server, id)
      const ds = st.canvas.cards.find((c) => c.id === DATA_ID), run = st.canvas.cards.find((c) => c.id === RUN)
      expect(run.y).toBeGreaterThanOrEqual(ds.y + tall)
      expect(run.y).toBeGreaterThan(run0)
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', desc)
      vi.unstubAllGlobals()
    }
  })

  it('arrow keys move the focused card; Shift moves it further', async () => {
    const { server, id } = await openBoard()
    const c = card(DATA_ID)
    const x0 = +c.getAttribute('data-x'), y0 = +c.getAttribute('data-y')
    c.focus()
    fireEvent.keyDown(c, { key: 'ArrowRight' })
    fireEvent.keyDown(card(DATA_ID), { key: 'ArrowDown', shiftKey: true })
    await waitFor(() => expect(+card(DATA_ID).getAttribute('data-x')).toBe(x0 + 10))
    expect(+card(DATA_ID).getAttribute('data-y')).toBe(y0 + 50)
    expect(document.activeElement).toBe(card(DATA_ID))
    const st = await saved(server, id)
    expect(st.canvas.cards.find((x) => x.id === DATA_ID)).toMatchObject({ x: x0 + 10, y: y0 + 50 })
  })

  it('zoom steps with − and +, says its percentage, and Fit fits the board', async () => {
    await openBoard()
    const out = document.querySelector('[data-el="board-zoom"]')
    expect(out.textContent).toBe('100%')
    fireEvent.click(document.querySelector('[data-el="board-zoom-in"]'))
    expect(out.textContent).toBe('110%')
    fireEvent.click(document.querySelector('[data-el="board-zoom-out"]'))
    fireEvent.click(document.querySelector('[data-el="board-zoom-out"]'))
    expect(out.textContent).toBe('90%')
    fireEvent.click(document.querySelector('[data-el="board-fit"]'))
    expect(+out.textContent.replace('%', '')).toBeLessThanOrEqual(100)
  })

  it('a lane button goes to its first card; a lane with no card is off and says why', async () => {
    await openBoard({ pins: [PINS[0]], notes: [] })
    const lane = (id) => document.querySelector(`[data-el="board-lane-jump"][data-lane="${id}"]`)
    expect(lane('analysis').disabled).toBe(true)
    expect(lane('analysis').getAttribute('data-hint')).toMatch(/^No card in Notes yet: add a note, or pin an answer from the Overview's questions$/)
    act(() => { fireEvent.click(lane('data')) })
    const focused = document.activeElement.closest('[data-el="board-card"]')
    expect(focused && focused.getAttribute('data-kind')).toBe('dataset')
    expect(focused.classList.contains('sel')).toBe(true)
  })
  it('the header says how the data got here in the one word every page header uses', async () => {
    await openBoard()
    const badge = document.querySelector('[data-el~="workspace-badge"]')
    expect(badge.textContent).toContain('Recorded')
    expect(badge.textContent).not.toContain('Recorded agents')
  })
  it('an empty analysis lane says where notes go; its Add a note opens the form and the hint steps aside', async () => {
    await openBoard({})
    const hint = await waitFor(() => { const e = document.querySelector('[data-el="workspace-notes-empty"]'); expect(e).toBeTruthy(); return e })
    expect(hint.textContent).toMatch(/Nothing written yet/)
    fireEvent.click(within(hint).getByRole('button', { name: 'Add a note' }))
    await waitFor(() => expect(document.querySelector('[data-el="workspace-note-input"]')).toBeTruthy())
    expect(document.querySelector('[data-el="workspace-notes-empty"]')).toBeNull()
  })
  it('an empty board says how to pin things, and opening it writes nothing', async () => {
    const { server, id } = await openBoard({})
    const empty = await waitFor(() => { const e = document.querySelector('[data-el="workspace-board-empty"]'); expect(e).toBeTruthy(); return e })
    expect(empty.textContent).toMatch(/Nothing pinned yet/)
    expect(empty.textContent).toMatch(/Pin/)
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); await flushWorkspace() })
    // the layout is saved as always, the untouched board is not
    expect(server.requests.filter((r) => r.method === 'PATCH' && r.body.state.canvas.cards.length)).toEqual([])
    expect(server.docs.get(id).state.canvas).toEqual({ cards: [], links: [] })
    fireEvent.click(within(empty).getByRole('button', { name: 'See the runs' }))
    await waitFor(() => expect(tabs()).toContain(`field:${MINI}`))
  })
  it('See the results on an empty board opens Results › Model × harness, not the Overview', async () => {
    await openBoard({})
    const empty = await waitFor(() => { const e = document.querySelector('[data-el="workspace-board-empty"]'); expect(e).toBeTruthy(); return e })
    fireEvent.click(within(empty).getByRole('button', { name: 'See the results' }))
    await waitFor(() => expect(tabs()).toContain(`an:${MINI}:family`))
    expect(tabs()).not.toContain(`ds:${MINI}`)
  })

  it('Ask a question opens the questions about this dataset', async () => {
    await openBoard()
    fireEvent.click(document.querySelector('[data-el="workspace-ask"]'))
    await waitFor(() => expect(tabs()).toContain(`q:${MINI}`))
  })
})

describe('the board on a phone', () => {
  it('a pane narrower than a phone stacks the cards too', async () => {
    const RO = class { constructor(cb) { this.cb = cb } observe(el) { if (el.matches && el.matches('[data-el="workspace-canvas"]')) this.cb([{ contentRect: { width: 500 } }]) } unobserve() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', RO)
    try {
      await openBoard()
      await waitFor(() => expect(document.querySelector('[data-el="workspace-stack"]')).toBeTruthy())
      expect(document.querySelector('[data-el="workspace-board"]')).toBe(null)
    } finally { vi.unstubAllGlobals() }
  })

  it('stacks the same cards in reading order, each line written inside its card', async () => {
    window.matchMedia = (q) => ({ matches: q === '(max-width:767px)', media: q, addEventListener() {}, removeEventListener() {} })
    const notes = [NOTE, { id: 'n-2', text: 'check the fit again', at: '2026-01-02T11:00:00Z', ref: null }]
    const canvas = { cards: [], links: [{ from: 'n-2', to: FIG, kind: 'about' }] }
    await openBoard({ pins: PINS, notes, canvas })
    const stack = await waitFor(() => { const s = document.querySelector('[data-el="workspace-stack"]'); expect(s).toBeTruthy(); return s })
    expect(document.querySelector('[data-el="workspace-board"]')).toBe(null)
    expect([...stack.querySelectorAll('[data-el="board-lane"] h2')].map((h) => h.textContent)).toEqual(['Data', 'Analysis', 'Notes'])
    const order = [...stack.querySelectorAll('[data-el="board-card"]')].map((c) => c.getAttribute('data-card-id'))
    expect(order).toEqual([DATA_ID, RUN, CELL, FIG, 'n-1', 'n-2'])
    expect(card(CELL).querySelector('[data-el="card-from"]').textContent).toBe('Comes from run a00000 · t1')
    expect(card(FIG).querySelector('[data-el="card-from"]').textContent).toBe(`Comes from ${MINI}`)
    expect(card('n-2').querySelector('[data-el="note-about"]').textContent).toBe('About Two-factor fit · mini')
    expect(card('n-1').querySelector('[data-el="note-about"]')).toBe(null)
  })
})
