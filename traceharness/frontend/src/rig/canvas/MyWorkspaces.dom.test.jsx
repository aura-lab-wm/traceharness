// @vitest-environment jsdom
/* My Workspaces: a card per saved workspace with its board map, dataset badge and where the data came from, the
   dataset's counts, model colours, pins and notes, when it was last opened and whether it is open in a tab;
   Open, Rename, Delete to the trash and Restore; sorting; a compact list; the first-run empty state.
   Counts come from the store's summaries and the overview; every name and value here is invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../test/rig-testing'
import { workspaceServer } from '../../../test/workspace-server'
import { parseHash } from '../route'
import { resetWorkspaces } from '../workspaces'
import { getOpen, resetOpen } from '../openWorkspaces'
import * as env from '../../environment'

const FACTS = {
  [MINI]: { display_name: 'Mini', runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } },
  mock_ctl: { display_name: 'Mock', runs: 2, tasks: 1, models: 1, harnesses: 1, source: { kind: 'imported', via: 'huggingface', dataset: 'acme/agent-runs', license: 'CC BY 4.0' } },
}
function data() {
  const f = rigFixture()
  const [mini, mock] = f['/overview'].results
  f['/overview'] = { ...f['/overview'], results: [{ ...mini, graded: 15, source_kind: 'recorded', source_origin: { via: 'runner' } },
    { ...mock, pass_rate: 0.5, graded: 0, source_kind: 'imported', source_origin: { via: 'huggingface', dataset: 'acme/agent-runs' } }] }
  return f
}
const cards = () => [...document.querySelectorAll('[data-el="workspace-card"]')]
const cardOf = (id) => document.querySelector(`[data-el="workspace-card"][data-id="${id}"]`)
/** Pick an item of a card's or row's More menu. */
// a menu's list opens above the page, so it is found through its button
const more = (box, item) => {
  const b = within(box).getByRole('button', { name: /^More for / })
  fireEvent.click(b)
  fireEvent.click(within(document.getElementById(b.getAttribute('aria-controls'))).getByRole('menuitem', { name: item }))
}
async function show(server, opts = {}) {
  const r = renderRig('#/rig/workspaces', { data: data(), fetchImpl: server.fetch, ...opts })
  await waitFor(() => expect(document.querySelector('[data-el="workspaces-list"]')).toBeTruthy())
  return r
}

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen() })

describe('My Workspaces', () => {
  it('a card shows the board map, the badge and source, the counts, models, pins and notes, and when it was opened', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A', {
      pins: [{ id: 'run:r1', kind: 'run', label: 'run r1' }, { id: `figure:${MINI}:fit`, kind: 'figure', label: 'fit' }],
      notes: [{ id: 'n-1', text: 'look at t2', at: '' }],
      canvas: { cards: [{ id: 'data', kind: 'dataset', x: 0, y: 96, w: 300, h: 300 }, { id: 'p-1', kind: 'run', x: 0, y: 420, w: 300, h: 170 },
        { id: 'p-2', kind: 'figure', x: 380, y: 96, w: 340, h: 160 }, { id: 'n-1', kind: 'note', x: 800, y: 96, w: 300, h: 150 }],
      links: [{ from: 'p-2', to: 'data', kind: 'from' }, { from: 'n-1', to: 'p-2', kind: 'about' }] } })
    server.docs.set(a.id, { ...server.docs.get(a.id), opened_at: new Date().toISOString() })
    await show(server)
    const card = await waitFor(() => { const c = cardOf(a.id); expect(c).toBeTruthy(); return c })
    expect(within(card).getByRole('heading', { name: 'Study A' })).toBeTruthy()
    const badge = card.querySelector('.rg-dsb')
    expect(badge.textContent).toContain(MINI)
    expect(badge.getAttribute('data-kind')).toBe('recorded')
    expect(card.querySelector('[data-el="workspace-source"]').textContent).toBe('Runs made by the TraceHarness runner')
    const facts = card.querySelector('[data-el="workspace-facts"]').textContent
    expect(facts).toContain('16 runs')
    expect(facts).toContain('2 tasks')
    expect(facts).toContain('73.3% pass')                         // 11 of 15 graded, from the overview
    expect(card.querySelector('[data-el="workspace-pass"] i').style.width).toBe('73.3%')
    expect([...card.querySelectorAll('[data-el="workspace-models"] .rg-ent')].map((x) => x.getAttribute('data-name'))).toEqual(['acme/alpha-1', 'acme/beta-2'])
    expect(card.textContent).toContain('2 pins, 1 note')
    expect(card.querySelector('[data-el="workspace-opened"]').textContent).toMatch(/^Opened today, \d\d:\d\d$/)
    const map = card.querySelector('[data-el="workspace-map"]')
    expect(map.querySelectorAll('rect[data-kind]').length).toBe(4)
    expect(map.querySelectorAll('path[data-link="about"]').length).toBe(1)
  })

  it('an imported dataset names where it came from; no pass rate where nothing was graded', async () => {
    const server = workspaceServer(FACTS)
    const b = server.add('mock_ctl', 'From the hub')
    await show(server)
    const card = await waitFor(() => { const c = cardOf(b.id); expect(c).toBeTruthy(); return c })
    expect(card.querySelector('.rg-dsb').getAttribute('data-kind')).toBe('imported')
    expect(card.querySelector('[data-el="workspace-source"]').textContent).toBe('From Hugging Face: acme/agent-runs, CC BY 4.0')
    expect(card.querySelector('[data-el="workspace-facts"]').textContent).not.toContain('pass')
    expect(card.querySelector('[data-el="workspace-pass"]')).toBeNull()
    expect(card.querySelector('[data-el="workspace-opened"]').textContent).toBe('Not opened yet')
    // nothing pinned or written: no words about it, and no picture of a board that holds the dataset alone
    expect(card.textContent).not.toContain('Nothing pinned')
    expect(card.querySelector('[data-el="workspace-map"]')).toBeNull()
  })

  it('cards are sorted by last opened; open ones say so; the count line says how many are open', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Alpha, opened first'), b = server.add('mock_ctl', 'Zed, opened last')
    server.docs.set(a.id, { ...server.docs.get(a.id), opened_at: '2026-01-01T10:00:00Z' })
    server.docs.set(b.id, { ...server.docs.get(b.id), opened_at: '2026-02-01T10:00:00Z' })
    localStorage.setItem('rig.ws.open', JSON.stringify([{ id: a.id, name: 'Alpha, opened first', dir: MINI }]))
    resetOpen()
    await show(server)
    await waitFor(() => expect(cards().length).toBe(2))
    expect(cards().map((c) => c.getAttribute('data-id'))).toEqual([b.id, a.id])
    expect(cardOf(a.id).querySelector('[data-el="workspace-open-tag"]').textContent).toBe('Open in a tab')
    expect(cardOf(b.id).querySelector('[data-el="workspace-open-tag"]')).toBe(null)
    expect(document.querySelector('[data-el="workspaces-count"]').textContent).toBe('2 workspaces, 1 open in a tab')
    fireEvent.change(document.querySelector('[data-el="workspaces-sort"]'), { target: { value: 'name' } })
    expect(cards().map((c) => c.getAttribute('data-id'))).toEqual([a.id, b.id])
  })

  it('Open brings the workspace into focus and opens its tab', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A')
    await show(server)
    const card = await waitFor(() => { const c = cardOf(a.id); expect(c).toBeTruthy(); return c })
    fireEvent.click(within(card).getByRole('button', { name: 'Open' }))
    await waitFor(() => expect(parseHash(location.hash).w).toBe(a.id))
    await waitFor(() => expect(getOpen().map((x) => x.id)).toEqual([a.id]))
  })

  it('a click anywhere on a card opens it; its own buttons keep their own jobs', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A')
    await show(server)
    const card = await waitFor(() => { const c = cardOf(a.id); expect(c).toBeTruthy(); return c })
    more(card, 'Rename')
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(parseHash(location.hash).w).not.toBe(a.id)
    fireEvent.keyDown(within(card).getByRole('textbox', { name: 'New name for Study A' }), { key: 'Escape' })
    fireEvent.click(card.querySelector('[data-el="workspace-facts"]'))
    await waitFor(() => expect(parseHash(location.hash).w).toBe(a.id))
  })

  it('a click on a list row opens that workspace', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A')
    await show(server)
    await waitFor(() => expect(cards().length).toBe(1))
    fireEvent.click(within(document.querySelector('[data-el="workspaces-view"]')).getByRole('button', { name: 'List' }))
    const row = await waitFor(() => { const r = document.querySelector(`[data-el="workspace-row"][data-id="${a.id}"]`); expect(r).toBeTruthy(); return r })
    fireEvent.click(row.querySelector('td.num'))
    await waitFor(() => expect(parseHash(location.hash).w).toBe(a.id))
  })

  it('Rename changes the name in the store; Escape leaves it as it was', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A')
    await show(server)
    const card = await waitFor(() => { const c = cardOf(a.id); expect(c).toBeTruthy(); return c })
    expect(within(card).getByRole('button', { name: 'Open' }).className).toContain('pri')
    more(card, 'Rename')
    const input = within(card).getByRole('textbox', { name: 'New name for Study A' })
    fireEvent.change(input, { target: { value: 'Nope' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(within(card).getByRole('heading', { name: 'Study A' })).toBeTruthy()
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(server.requests.filter((r) => r.method === 'PATCH')).toEqual([])
    more(card, 'Rename')
    fireEvent.change(within(card).getByRole('textbox', { name: 'New name for Study A' }), { target: { value: '  Harness study ' } })
    fireEvent.keyDown(within(card).getByRole('textbox', { name: 'New name for Study A' }), { key: 'Enter' })
    await waitFor(() => expect(server.docs.get(a.id).name).toBe('Harness study'))
    await waitFor(() => expect(within(cardOf(a.id)).getByRole('heading', { name: 'Harness study' })).toBeTruthy())
  })

  it('Delete moves a workspace to the trash and closes its tab; the trash view restores it', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A'), b = server.add('mock_ctl', 'Keep me')
    localStorage.setItem('rig.ws.open', JSON.stringify([{ id: a.id, name: 'Study A', dir: MINI }]))
    resetOpen()
    await show(server)
    const card = await waitFor(() => { const c = cardOf(a.id); expect(c).toBeTruthy(); return c })
    more(card, 'Delete')
    await waitFor(() => expect(cardOf(a.id)).toBe(null))
    expect(server.trash.has(a.id)).toBe(true)
    expect(getOpen()).toEqual([])
    expect(cardOf(b.id)).toBeTruthy()
    fireEvent.click(document.querySelector('[data-el="workspaces-trash"]'))
    const row = await waitFor(() => { const r = document.querySelector(`[data-el="trash-row"][data-id="${a.id}"]`); expect(r).toBeTruthy(); return r })
    expect(row.textContent).toContain('Study A')
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(server.docs.has(a.id)).toBe(true))
    await waitFor(() => expect(document.querySelector(`[data-el="trash-row"][data-id="${a.id}"]`)).toBe(null))
    fireEvent.click(document.querySelector('[data-el="workspaces-trash-back"]'))
    await waitFor(() => expect(cardOf(a.id)).toBeTruthy())
  })

  it('the compact list shows one row per workspace with the same facts and actions', async () => {
    const server = workspaceServer(FACTS)
    const a = server.add(MINI, 'Study A', { pins: [{ id: 'run:r1', kind: 'run', label: 'run r1' }] })
    server.add('mock_ctl', 'From the hub')
    await show(server)
    await waitFor(() => expect(cards().length).toBe(2))
    fireEvent.click(within(document.querySelector('[data-el="workspaces-view"]')).getByRole('button', { name: 'List' }))
    const rows = document.querySelectorAll('[data-el="workspace-row"]')
    expect(rows.length).toBe(2)
    const row = document.querySelector(`[data-el="workspace-row"][data-id="${a.id}"]`)
    expect(row.textContent).toContain('Study A')
    expect(row.textContent).toContain(MINI)
    expect(row.textContent).toContain('16')
    expect(row.textContent).toContain('73.3%')
    expect(row.querySelector('[data-el="workspace-pass"] i').style.width).toBe('73.3%')
    expect([...row.querySelectorAll('[data-el="workspace-models"] .rg-ent')].map((x) => x.getAttribute('data-name'))).toEqual(['acme/alpha-1', 'acme/beta-2'])
    // what was pinned and written is one cell of words, a dash where there is nothing
    expect(row.querySelector('[data-el="workspace-kept"]').textContent).toBe('1 pin')
    const other = [...rows].find((r) => r !== row)
    expect(other.querySelector('[data-el="workspace-kept"]').textContent).toBe('—')
    expect([...document.querySelectorAll('[data-el="workspaces-table"] thead th')].map((h) => h.textContent)).toEqual(['Workspace', 'Dataset', 'Models', 'Runs', 'Pass', 'Pinned', 'Last opened', 'Actions'])
    expect(within(row).getByRole('button', { name: 'Open Study A' })).toBeTruthy()
    more(row, 'Rename')
    expect(within(row).getByRole('textbox', { name: 'New name for Study A' })).toBeTruthy()
    expect(cards().length).toBe(0)
  })

  it('the first visit says what a workspace is and offers New workspace and About TraceHarness', async () => {
    const server = workspaceServer(FACTS)
    await show(server)
    const empty = await waitFor(() => { const e = document.querySelector('[data-el="workspaces-empty"]'); expect(e).toBeTruthy(); return e })
    expect(empty.textContent).toMatch(/A workspace holds one dataset/)
    fireEvent.click(within(empty).getByRole('button', { name: 'New workspace' }))
    await waitFor(() => expect(parseHash(location.hash).panes[0].tabs).toContain('new'))
    act(() => { history.back() })
    const about = await waitFor(() => within(document.querySelector('[data-el="workspaces-empty"]')).getByRole('button', { name: 'About TraceHarness' }))
    fireEvent.click(about)
    await waitFor(() => expect(parseHash(location.hash).panes.flatMap((p) => p.tabs)).toContain('start'))
  })

  it('with no workspace yet, the datasets already in the folder are listed, and Use goes to naming one', async () => {
    const server = workspaceServer(FACTS)
    await show(server)
    const empty = await waitFor(() => { const e = document.querySelector('[data-el="workspaces-empty"]'); expect(e.querySelectorAll('[data-el="workspaces-empty-ds"]').length).toBe(2); return e })
    expect(empty.textContent).toContain('This folder has 2 datasets')
    const row = [...empty.querySelectorAll('[data-el="workspaces-empty-ds"]')].find((r) => r.textContent.includes(MINI))
    expect(row.textContent).toContain('16 runs')
    fireEvent.click(within(row).getByRole('button', { name: `Use ${MINI}` }))
    await waitFor(() => expect(parseHash(location.hash).panes[0].tabs).toContain(`new:name:${MINI}:load`))
  })

  it('with no dataset either, nothing is listed', async () => {
    const server = workspaceServer(FACTS)
    const d = data()
    await show(server, { data: { ...d, '/overview': { ...d['/overview'], results: [] } } })
    const empty = await waitFor(() => { const e = document.querySelector('[data-el="workspaces-empty"]'); expect(e).toBeTruthy(); return e })
    expect(empty.querySelectorAll('[data-el="workspaces-empty-ds"]').length).toBe(0)
    expect(empty.textContent).not.toContain('This folder has')
  })
})

// last: a console on another machine stays one (remote_off cannot be undone)
describe('My Workspaces on another machine', () => {
  it('names the machine where the workspaces and datasets are kept', async () => {
    env.applyRuntime({ capabilities: { 'capture.local': { reason: 'remote_off' } } })
    const server = workspaceServer(FACTS)
    const d = { ...data(), '/remote/here': { remote: { label: 'rocco', folder: '/scratch/x', back: 'http://127.0.0.1:8765' } } }
    await show(server, { data: d })
    const empty = await waitFor(() => { const e = document.querySelector('[data-el="workspaces-empty"]'); expect(e.textContent).toContain('rocco has 2 datasets'); return e })
    expect(empty.textContent).toContain('kept on rocco')
    expect(empty.textContent).not.toContain('this computer')
    expect(document.querySelector('[data-el="workspaces-list"]').textContent).toContain('saved in the lab folder on rocco')
  })
})
