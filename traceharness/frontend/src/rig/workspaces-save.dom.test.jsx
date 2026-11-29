// @vitest-environment jsdom
/* Saving a workspace: leaving it for a page that belongs to no workspace keeps its last layout, and a save that
   meets a newer revision on the server re-reads it, merges, and tries again, so neither side loses anything. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { activate, addNote, removeNote, flushWorkspace, getActive, layoutOf, noteRoute, pinItem, renameWorkspace, resetWorkspaces, saveCanvas, writeReview } from './workspaces'
import { parseHash } from './route'
import { reloadCase } from './caseFile'
import { resetTabState } from './context'

const ID = 'w-0000000000aa'
const base = () => ({
  version: 1, id: ID, name: 'Study', dir: 'live', revision: 1,
  state: { panes: [{ tabs: ['tasks:live'], active: 0 }], focus: 0, args: {}, tab_state: [], scroll: {},
    pins: [{ id: 'run:p', kind: 'run', label: 'p' }], notes: [{ id: 'n-keep', text: 'keep' }, { id: 'n-gone', text: 'mine to delete' }],
    reviews: { r1: { text: 'first', status: 'reviewed', saved: null } }, canvas: { cards: [{ id: 'c-ds', kind: 'dataset' }], links: [] } },
})
const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })

/** One workspace on a server that another window also writes to: `other(doc)` is applied before the given PATCHes
 *  (1-based) are answered, as if that window saved first. */
function server(other = {}) {
  let doc = base()
  let patches = 0
  const log = []
  const fetch = vi.fn(async (url, o = {}) => {
    const method = (o.method || 'GET').toUpperCase()
    const body = o.body ? JSON.parse(o.body) : null
    log.push(`${method} ${String(url).replace(/^\/api/, '')}${body ? ` @${body.revision}` : ''}`)
    if (String(url).endsWith('/open')) { doc = { ...doc, revision: doc.revision + 1 }; return reply(200, doc) }
    if (method === 'GET') return reply(200, doc)
    if (method === 'PATCH') {
      patches += 1
      if (other[patches]) doc = { ...other[patches](doc), revision: doc.revision + 1 }
      if (body.revision !== doc.revision) return reply(409, { detail: { message: 'this workspace changed since it was read', revision: doc.revision } })
      doc = { ...doc, name: body.name || doc.name, revision: doc.revision + 1, state: { ...doc.state, ...body.state } }
      return reply(200, doc)
    }
    return reply(405, {})
  })
  return { fetch, log, get doc() { return doc } }
}
const ids = (xs) => xs.map((x) => x.id).sort()

afterEach(() => { resetWorkspaces(); resetTabState(); localStorage.clear(); reloadCase(); vi.unstubAllGlobals() })

describe('leaving a workspace keeps the page it was on', () => {
  it('a route of pages that belong to no workspace is no layout', () => {
    for (const tab of ['workspaces', 'new', 'new:load', 'harnesses', 'shallowCards', 'settings', 'guide:learn', 'home'])
      expect(layoutOf(parseHash(`#/rig/${tab}?w=${ID}`), ID)).toBeNull()
    expect(layoutOf(parseHash(`#/rig/tasks:live?w=${ID}`), ID).panes).toEqual([{ tabs: ['tasks:live'], active: 0 }])
  })
  it('My Workspaces, New workspace or Harnesses in view leave the saved layout as it was', async () => {
    const s = server()
    vi.stubGlobal('fetch', s.fetch)
    await act(async () => { await activate(ID) })
    for (const tab of ['workspaces', 'new:load', 'harnesses']) act(() => { noteRoute(parseHash(`#/rig/${tab}?w=${ID}`)) })
    await act(async () => { await flushWorkspace() })
    expect(getActive().doc.state.panes).toEqual([{ tabs: ['tasks:live'], active: 0 }])
    expect(s.doc.state.panes).toEqual([{ tabs: ['tasks:live'], active: 0 }])
    expect(s.log.filter((l) => l.startsWith('PATCH'))).toEqual([])
  })
  it('a workspace page next to a shared one is kept, and it is the page in view', async () => {
    const s = server()
    vi.stubGlobal('fetch', s.fetch)
    await act(async () => { await activate(ID) })
    act(() => { noteRoute(parseHash(`#/rig/ds:live+!workspaces?w=${ID}`)) })
    await act(async () => { await flushWorkspace() })
    expect(s.doc.state.panes).toEqual([{ tabs: ['ds:live'], active: 0 }])
  })
})

describe('a save that meets a newer revision', () => {
  it('keeps what the other window added, renamed and deleted, and what this one did', async () => {
    const s = server({
      1: (d) => ({ ...d, name: 'Renamed there', state: { ...d.state,
        notes: [...d.state.notes.filter((n) => n.id !== 'n-keep'), { id: 'n-theirs', text: 'from there' }],
        pins: [...d.state.pins, { id: 'run:t', kind: 'run', label: 't' }],
        reviews: { ...d.state.reviews, r2: { text: 'there', status: 'unreviewed', saved: null } },
        canvas: { cards: [...d.state.canvas.cards, { id: 'c-t', kind: 'note' }], links: [{ from: 'c-ds', to: 'c-t', kind: 'about' }] } } }),
    })
    vi.stubGlobal('fetch', s.fetch)
    await act(async () => { await activate(ID) })
    act(() => {
      addNote('from here')
      removeNote('n-gone')
      pinItem({ id: 'run:h', kind: 'run', label: 'h' })
      writeReview('live', 'r3', { text: 'here', status: 'reviewed' })
      saveCanvas({ cards: [...getActive().doc.state.canvas.cards, { id: 'c-h', kind: 'note' }], links: [] })
      noteRoute(parseHash(`#/rig/field:live?w=${ID}`))
    })
    await act(async () => { await flushWorkspace() })
    const st = s.doc.state
    expect(s.log.filter((l) => l.startsWith('PATCH')).length).toBe(2)
    expect(s.doc.name).toBe('Renamed there')
    expect(st.notes.map((n) => n.text).sort()).toEqual(['from here', 'from there'])
    expect(ids(st.pins)).toEqual(['run:h', 'run:p', 'run:t'])
    expect(Object.keys(st.reviews).sort()).toEqual(['r1', 'r2', 'r3'])
    expect(ids(st.canvas.cards)).toEqual(['c-ds', 'c-h', 'c-t'])
    expect(st.canvas.links).toEqual([{ from: 'c-ds', to: 'c-t', kind: 'about' }])
    expect(st.panes).toEqual([{ tabs: ['field:live'], active: 0 }])
    // this window now holds the merged state and the server's revision
    expect(getActive().doc.revision).toBe(s.doc.revision)
    expect(getActive().doc.state.notes.map((n) => n.text).sort()).toEqual(['from here', 'from there'])
    expect(getActive().dirty).toBe(false)
  })
  it('a rename here wins over the name there', async () => {
    const s = server({ 1: (d) => ({ ...d, name: 'There' }) })
    vi.stubGlobal('fetch', s.fetch)
    await act(async () => { await activate(ID) })
    act(() => { renameWorkspace('Here') })
    await act(async () => { await flushWorkspace() })
    expect(s.doc.name).toBe('Here')
  })
  it('tries again when the other window saves again while it merges', async () => {
    const s = server({
      1: (d) => ({ ...d, state: { ...d.state, notes: [...d.state.notes, { id: 'n-a', text: 'a' }] } }),
      2: (d) => ({ ...d, state: { ...d.state, notes: [...d.state.notes, { id: 'n-b', text: 'b' }] } }),
    })
    vi.stubGlobal('fetch', s.fetch)
    await act(async () => { await activate(ID) })
    act(() => { addNote('here') })
    await act(async () => { await flushWorkspace() })
    expect(s.doc.state.notes.map((n) => n.text).sort()).toEqual(['a', 'b', 'here', 'keep', 'mine to delete'])
    expect(getActive().dirty).toBe(false)
    expect(getActive().error).toBeNull()
  })
  it('a change made while a save is on its way is saved after it', async () => {
    const s = server()
    let release
    const gate = new Promise((r) => { release = r })
    const slow = vi.fn(async (url, o = {}) => { if ((o.method || '') === 'PATCH') await gate; return s.fetch(url, o) })
    vi.stubGlobal('fetch', slow)
    await act(async () => { await activate(ID) })
    act(() => { addNote('first') })
    let first
    act(() => { first = flushWorkspace() })
    act(() => { addNote('second') })
    const second = flushWorkspace()
    release()
    await act(async () => { await Promise.all([first, second]) })
    expect(s.doc.state.notes.map((n) => n.text)).toEqual(['keep', 'mine to delete', 'first', 'second'])
    expect(s.log.filter((l) => l.includes('409'))).toEqual([])
  })
  it('a note written here while a merged save is on its way stays, and is saved next', async () => {
    const s = server({ 1: (d) => ({ ...d, state: { ...d.state, notes: [...d.state.notes, { id: 'n-there', text: 'there' }] } }) })
    let release
    const gate = new Promise((r) => { release = r })
    vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => { if ((o.method || '') === 'PATCH') await gate; return s.fetch(url, o) }))
    await act(async () => { await activate(ID) })
    act(() => { addNote('before') })
    let first
    act(() => { first = flushWorkspace() })
    act(() => { addNote('during') })
    release()
    await act(async () => { await first })
    expect(getActive().doc.state.notes.map((n) => n.text).sort()).toEqual(['before', 'during', 'keep', 'mine to delete', 'there'])
    await act(async () => { await flushWorkspace() })
    expect(s.doc.state.notes.map((n) => n.text).sort()).toEqual(['before', 'during', 'keep', 'mine to delete', 'there'])
  })
})
