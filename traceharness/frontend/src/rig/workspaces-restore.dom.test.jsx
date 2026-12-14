// @vitest-environment jsdom
/* Come back and find it as it was. Workspace A on study_v04: the cell changed, a search on Runs, two runs
   pinned, a note. Workspace B on llma4se_live: other changes. The app is reloaded (every in-memory store
   dropped), A is opened from My Workspaces, and every piece of A is back while nothing of B leaked in.
   The server is a small in-memory copy of backend/workspaces_api.py (ids, revisions, 409 on a stale one). */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { parseHash, toHash } from './route'
import { getItems } from './caseFile'
import { peekTabState } from './context'
import { flushWorkspace, getActive, renameWorkspace, resetWorkspaces, writeReview } from './workspaces'
import { readReviewNote } from './views/trajectory'
import { reviewKey } from '../workspace/workspaceFacts'
import { noteScroll, recallTab, resetNavMemory } from './navMemory'

const A_DIR = 'study_v04', B_DIR = 'llma4se_live'

/** rigFixture's tiny dataset under two names. */
function twoDatasets() {
  const f = rigFixture()
  const out = {}
  for (const [k, v] of Object.entries(f)) {
    if (k === '/overview') continue
    if (k.includes(MINI)) { out[k.replace(MINI, A_DIR)] = v; out[k.replace(MINI, B_DIR)] = v } else out[k] = v
  }
  const row = f['/overview'].results[0]
  out['/overview'] = { ...f['/overview'], results: [{ ...row, name: A_DIR }, { ...row, name: B_DIR }] }
  return out
}

function fakeServer() {
  const docs = new Map()
  let n = 0
  const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })
  const summary = (d) => ({ id: d.id, name: d.name, dir: d.dir, source: d.source, opened_at: d.opened_at, revision: d.revision,
    counts: { pins: d.state.pins.length, notes: d.state.notes.length, cards: d.state.canvas.cards.length },
    dataset: { runs: 16, tasks: 2, source: d.source }, missing: false })
  const empty = () => ({ panes: [], focus: 0, args: { c: null, o: null, sel: null, dock: null }, tab_state: [], pins: [], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {} })
  const fetch = async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const method = (opts.method || 'GET').toUpperCase()
    const body = opts.body ? JSON.parse(opts.body) : null
    const m = /^\/workspaces(?:\/(w-[0-9a-f]{12}))?(\/open|\/restore)?$/.exec(u)
    if (!m) return reply(404, { detail: `not served: ${u}` })
    const [, id, tail] = m
    if (!id && method === 'GET') return reply(200, { workspaces: [...docs.values()].map(summary).sort((a, b) => String(b.opened_at).localeCompare(String(a.opened_at))) })
    if (!id && method === 'POST') {
      const wid = 'w-' + (++n).toString(16).padStart(12, '0')
      const doc = { version: 1, id: wid, name: body.name || body.dir, dir: body.dir, source: { kind: 'recorded', via: 'runner' }, created_at: 'now', opened_at: null, revision: 1, state: { ...empty(), ...body.state } }
      docs.set(wid, doc)
      return reply(200, doc)
    }
    const doc = docs.get(id)
    if (!doc) return reply(404, { detail: 'no such workspace' })
    if (method === 'GET') return reply(200, doc)
    if (tail === '/open') { const next = { ...doc, opened_at: new Date(Date.now() + n++).toISOString(), revision: doc.revision + 1 }; docs.set(id, next); return reply(200, next) }
    if (method === 'PATCH') {
      if (body.revision !== doc.revision) return reply(409, { detail: { message: 'this workspace changed since it was read', revision: doc.revision } })
      const next = { ...doc, name: body.name || doc.name, revision: doc.revision + 1, state: { ...doc.state, ...body.state } }
      docs.set(id, next)
      return reply(200, next)
    }
    if (method === 'DELETE') { docs.delete(id); return reply(200, { id, trashed: true }) }
    return reply(405, { detail: 'not here' })
  }
  return { fetch, docs }
}

/** Show `spec` in the focused pane, as a link would: the tab already open comes forward. */
function showTab(spec) {
  act(() => {
    const s = parseHash(location.hash)
    const p = s.panes[s.focus]
    const i = p.tabs.indexOf(spec)
    if (i >= 0) p.active = i
    else { p.tabs.splice(p.active + 1, 0, spec); p.active += 1 }
    history.pushState(null, '', toHash(s))
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
}
const wOf = () => parseHash(location.hash).w

async function createFromNew(dir, name) {
  showTab('new:load')
  const row = await waitFor(() => { const r = document.querySelector(`[data-el="new-load-row"][data-dir="${dir}"]`); expect(r).toBeTruthy(); return r })
  fireEvent.click(row.querySelector('[data-el="new-load-use"]'))
  const input = await waitFor(() => { const i = document.querySelector('[data-el="new-workspace-name"]'); expect(i).toBeTruthy(); return i })
  fireEvent.change(input, { target: { value: name } })
  const before = wOf()
  fireEvent.click(document.querySelector('[data-el="new-workspace-create"]'))
  await waitFor(() => { expect(wOf()).toMatch(/^w-[0-9a-f]{12}$/); expect(wOf()).not.toBe(before) })
  await waitFor(() => expect(document.querySelector('[data-el="workspace-canvas"]')).toBeTruthy())
  return wOf()
}
function changeHarnessTo(dir, harness) {
  showTab('ds:' + dir)
  fireEvent.click(screen.getByRole('button', { name: 'Change model, harness or oracle' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Change model, harness or oracle' })).getByRole('button', { name: harness }))
}
function searchRuns(dir, text) {
  showTab('field:' + dir)
  fireEvent.change(document.querySelector('[data-el="field-search"] input, input[data-el="field-search"]'), { target: { value: text } })
}
function addNote(text) {
  if (!document.querySelector('[data-el="workspace-note-input"]')) fireEvent.click(document.querySelector('[data-el="workspace-add-note"]'))
  const input = document.querySelector('[data-el="workspace-note-input"]')
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(document.querySelector('[data-el="workspace-note-add"]'))
}

afterEach(() => { resetWorkspaces(); resetNavMemory(); resetRig() })

describe('a saved workspace comes back as it was left', () => {
  it('after B was used and the app reloaded, opening A restores its cell, Runs search, pins, note and scroll', async () => {
    const server = fakeServer()
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch })
    await waitFor(() => expect(document.querySelector('[data-el="workspaces-list"]')).toBeTruthy())

    // ---- workspace A on study_v04
    const A = await createFromNew(A_DIR, 'Study A')
    expect(getActive().doc.dir).toBe(A_DIR)
    changeHarnessTo(A_DIR, 'terse')
    const condA = parseHash(location.hash).cond
    expect(condA).toMatchObject({ dir: A_DIR, harness: 'terse' })
    searchRuns(A_DIR, 't2')
    const pins = [...document.querySelectorAll('[data-el="field-run-list"] button[aria-label^="Pin run"]')].slice(0, 2)
    expect(pins.length).toBe(2)
    const pinned = pins.map((b) => b.getAttribute('aria-label').replace(/^Pin /, ''))
    pins.forEach((b) => fireEvent.click(b))
    expect(getItems().map((x) => x.label)).toEqual(pinned)
    showTab('ws:' + A)
    addNote('flaky on t2 under terse')
    // where Runs was scrolled (jsdom has no layout: a real browser records it from the page, see the e2e check)
    act(() => noteScroll('0|field:' + A_DIR, 420, 0, true))
    expect(document.querySelectorAll('[data-el="workspace-note"]').length).toBe(1)

    // ---- workspace B on llma4se_live: opening it saves A first
    const B = await createFromNew(B_DIR, 'Live B')
    expect(B).not.toBe(A)
    const savedA = server.docs.get(A).state
    expect(savedA.pins.map((p) => p.label)).toEqual(pinned)
    expect(savedA.notes.map((x) => x.text)).toEqual(['flaky on t2 under terse'])
    expect(savedA.tab_state).toContainEqual({ spec: 'field:' + A_DIR, key: 'q', value: 't2' })
    expect(getItems()).toEqual([])                      // B starts with its own (empty) pins
    expect(peekTabState('field:' + A_DIR, 'q')).toBe(undefined)
    changeHarnessTo(B_DIR, 'baseline')
    searchRuns(B_DIR, 't1')
    showTab('ws:' + B)
    addNote('B only')

    // ---- leave the page (B is saved), then reload: every in-memory store is gone
    await act(async () => { window.dispatchEvent(new Event('pagehide')); await flushWorkspace() })
    expect(server.docs.get(B).state.notes.map((x) => x.text)).toEqual(['B only'])
    cleanup(); resetWorkspaces(); resetNavMemory()
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch })
    expect(getItems()).toEqual([])
    const card = await waitFor(() => { const c = document.querySelector(`[data-el="workspace-card"][data-id="${A}"]`); expect(c).toBeTruthy(); return c })
    expect(document.querySelectorAll('[data-el="workspace-card"]').length).toBe(2)
    expect(card.textContent).toContain('2 pins')
    fireEvent.click(within(card).getByRole('button', { name: 'Open' }))
    await waitFor(() => expect(wOf()).toBe(A))

    // ---- every piece of A is back
    const r = parseHash(location.hash)
    expect(r.cond).toEqual(condA)
    expect(r.panes[0].tabs).toEqual(['ws:' + A, 'ds:' + A_DIR + ':alpha-1:terse', 'field:' + A_DIR])
    expect(r.panes[0].tabs).not.toContain('workspaces')
    await waitFor(() => expect(document.querySelector('[data-el="workspace-canvas"]')).toBeTruthy())
    expect([...document.querySelectorAll('[data-el="workspace-pin"]')].map((x) => x.querySelector('h3').textContent)).toEqual(pinned)
    expect([...document.querySelectorAll('[data-el="workspace-note"]')].map((x) => x.firstChild.textContent)).toEqual(['flaky on t2 under terse'])
    expect(getItems().map((x) => x.label)).toEqual(pinned)
    expect(recallTab('0|field:' + A_DIR)).toEqual({ top: 420, win: 0 })
    showTab('field:' + A_DIR)
    const search = document.querySelector('[data-el="field-search"] input, input[data-el="field-search"]')
    expect(search.value).toBe('t2')
    expect(document.body.textContent).not.toContain('B only')
  })

  it('a hash without w= leaves the console as it was: no workspace request, the browser pins', async () => {
    const server = fakeServer()
    const { requests } = renderRig('#/rig/field:' + A_DIR, { data: twoDatasets(), storage: { 'rig.case': JSON.stringify([{ id: 'run:x', kind: 'run', label: 'global pin' }]) } })
    expect(getItems().map((x) => x.label)).toEqual(['global pin'])
    expect(getActive().id).toBe(null)
    expect(requests.filter((q) => q.url.includes('/workspaces'))).toEqual([])
    expect(server.docs.size).toBe(0)
  })

  it('a reload on a hash that names a workspace brings its state back without changing the address', async () => {
    const server = fakeServer()
    const doc = (await (await server.fetch('/api/workspaces', { method: 'POST', body: JSON.stringify({ dir: A_DIR, name: 'Linked' }) })).json())
    server.docs.set(doc.id, { ...doc, state: { ...doc.state, tab_state: [{ spec: 'field:' + A_DIR, key: 'q', value: 'deep' }],
      pins: [{ id: 'run:p1', kind: 'run', label: 'kept pin', dir: A_DIR }] } })
    const hash = `#/rig/field:${A_DIR}?w=${doc.id}`
    renderRig(hash, { data: twoDatasets(), fetchImpl: server.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    await waitFor(() => expect(document.querySelector('[data-el="field-search"] input, input[data-el="field-search"]').value).toBe('deep'))
    expect(location.hash).toBe(hash)
    expect(getItems().map((x) => x.label)).toEqual(['kept pin'])
  })

  it('pins this browser kept for a dataset move into a new workspace of that dataset', async () => {
    const server = fakeServer()
    const old = [{ id: 'run:a1', kind: 'run', label: 'old A pin', dir: A_DIR }, { id: 'run:b1', kind: 'run', label: 'old B pin', dir: B_DIR },
      { id: `figure:${A_DIR}:fit`, kind: 'figure', label: 'old A figure' }]
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch, storage: { 'rig.case': JSON.stringify(old) } })
    const A = await createFromNew(A_DIR, 'Migrated')
    expect(server.docs.get(A).state.pins.map((p) => p.label)).toEqual(['old A pin', 'old A figure'])
    expect(getItems().map((p) => p.label)).toEqual(['old A pin', 'old A figure'])
    expect(JSON.parse(localStorage.getItem('rig.case')).length).toBe(3)   // the browser's list is kept as it was
  })

  it('deleting the workspace last in focus: the address names no workspace and the list drops its card', async () => {
    const server = fakeServer()
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch })
    const A = await createFromNew(A_DIR, 'Gone soon')
    showTab('workspaces')
    // My Workspaces is in no workspace: A is saved and left first
    await waitFor(() => expect(getActive().id).toBe(null))
    const card = await waitFor(() => { const c = document.querySelector(`[data-el="workspace-card"][data-id="${A}"]`); expect(c).toBeTruthy(); return c })
    fireEvent.click(within(card).getByRole('button', { name: /^More for / }))
    fireEvent.click(within(card).getByRole('menuitem', { name: 'Delete' }))
    await waitFor(() => expect(wOf()).toBe(null))
    expect(getActive().id).toBe(null)
    await waitFor(() => expect(server.docs.has(A)).toBe(false))
    await waitFor(() => expect(document.querySelector(`[data-el="workspace-card"][data-id="${A}"]`)).toBe(null))
  })

  it('run notes are kept per workspace; the browser\u2019s old note shows until one is written there', async () => {
    const server = fakeServer()
    localStorage.setItem(reviewKey(A_DIR, 'r1'), JSON.stringify({ text: 'old browser note', status: 'reviewed' }))
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch })
    const A = await createFromNew(A_DIR, 'Reviews')
    expect(readReviewNote(A_DIR, 'r1')).toMatchObject({ text: 'old browser note', status: 'reviewed' })
    act(() => { expect(writeReview(A_DIR, 'r1', { text: 'kept in A', status: 'unreviewed' })).toBe(true) })
    expect(readReviewNote(A_DIR, 'r1')).toMatchObject({ text: 'kept in A', status: 'unreviewed' })
    expect(writeReview(B_DIR, 'r9', { text: 'not this dataset' })).toBe(false)
    await act(async () => { await flushWorkspace() })
    expect(server.docs.get(A).state.reviews.r1).toMatchObject({ text: 'kept in A' })
    expect(JSON.parse(localStorage.getItem(reviewKey(A_DIR, 'r1'))).text).toBe('old browser note')
  })

  it('a rename travels with the next save', async () => {
    const server = fakeServer()
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch })
    const A = await createFromNew(A_DIR, 'Before')
    act(() => renameWorkspace('  After  '))
    await act(async () => { await flushWorkspace() })
    expect(server.docs.get(A).name).toBe('After')
    expect(document.querySelector('[data-el="workspace-canvas"] h1').textContent).toBe('After')
  })

  it('a save refused as stale keeps both windows’ notes', async () => {
    const server = fakeServer()
    renderRig('#/rig/workspaces', { data: twoDatasets(), fetchImpl: server.fetch })
    const A = await createFromNew(A_DIR, 'Shared')
    addNote('mine')
    // another window saved first
    const cur = server.docs.get(A)
    server.docs.set(A, { ...cur, revision: cur.revision + 5, state: { ...cur.state, notes: [{ id: 'n-other', text: 'theirs', at: '' }] } })
    await act(async () => { await flushWorkspace() })
    expect(server.docs.get(A).state.notes.map((x) => x.text).sort()).toEqual(['mine', 'theirs'])
    expect(getActive().error).toBe(null)
  })
})
