// @vitest-environment jsdom
/* The workspace switcher: the workspaces open in tabs, several at once. Switching saves the one in focus first
   and puts the other back with its own dataset in focus; closing a tab shows the next, the last one leaves for
   My Workspaces; "+" starts a new workspace; on a phone it is one menu. Every name and value here is invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { addNote, getActive, resetWorkspaces } from './workspaces'
import { getOpen, markOpen, resetOpen } from './openWorkspaces'

const A_DIR = 'study_v04', B_DIR = 'llma4se_live'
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
const FACTS = { [A_DIR]: { runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } }, [B_DIR]: { runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } } }
const strip = () => document.querySelector('[data-el="workspace-tabs"]')
const tabNamed = (name) => within(strip()).getByRole('button', { name })
const w = () => parseHash(location.hash).w

async function twoOpen({ third = false } = {}) {
  const server = workspaceServer(FACTS)
  const a = server.add(A_DIR, 'Study A'), b = server.add(B_DIR, 'Live B')
  if (third) server.add(A_DIR, 'Third')
  renderRig(`#/rig/ws:${a.id}?w=${a.id}`, { data: twoDatasets(), fetchImpl: server.fetch })
  await waitFor(() => expect(getActive().id).toBe(a.id))
  await waitFor(() => expect(strip()).toBeTruthy())
  if (third) act(() => { markOpen({ id: 'w-000000000003', name: 'Third', dir: A_DIR }) })
  // B opened from My Workspaces, then A again: both stay open in tabs
  act(() => { history.pushState(null, '', `#/rig/workspaces?w=${a.id}`); window.dispatchEvent(new PopStateEvent('popstate')) })
  // My Workspaces is in no workspace: A is saved and left, its tab stays
  await waitFor(() => expect(getActive().id).toBe(null))
  const card = await waitFor(() => { const c = document.querySelector(`[data-el="workspace-card"][data-id="${b.id}"]`); expect(c).toBeTruthy(); return c })
  fireEvent.click(within(card).getByRole('button', { name: 'Open' }))
  await waitFor(() => expect(getActive().id).toBe(b.id))
  await waitFor(() => expect(getOpen().map((x) => x.id).filter((x) => x === a.id || x === b.id)).toEqual([a.id, b.id]))
  return { server, a, b }
}

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen(); delete window.matchMedia })

describe('the workspace switcher', () => {
  it('shows every open workspace as a tab, the one in focus marked', async () => {
    await twoOpen()
    const names = [...strip().querySelectorAll('[data-el="workspace-tab"] .rg-wst-n')].map((x) => x.textContent)
    expect(names).toEqual(['Study A', 'Live B'])
    expect(tabNamed('Live B').getAttribute('aria-current')).toBe('true')
    expect(tabNamed('Study A').getAttribute('aria-current')).toBe(null)
  })

  it('switching saves the one in focus first and puts the other back, its dataset in focus', async () => {
    const { server, a, b } = await twoOpen()
    act(() => { addNote('only in B') })
    fireEvent.click(tabNamed('Study A'))
    await waitFor(() => expect(w()).toBe(a.id))
    expect(server.docs.get(b.id).state.notes.map((n) => n.text)).toEqual(['only in B'])   // saved before A opened
    await waitFor(() => expect(document.querySelector(`[data-el="workspace-canvas"][data-id="${a.id}"]`)).toBeTruthy())
    expect(parseHash(location.hash).cond.dir).toBe(A_DIR)
    expect(document.querySelector('[data-el="workspace-badge"]').textContent).toContain(A_DIR)
    expect(document.body.textContent).not.toContain('only in B')
    fireEvent.click(tabNamed('Live B'))
    await waitFor(() => expect(w()).toBe(b.id))
    expect(parseHash(location.hash).cond.dir).toBe(B_DIR)
    await waitFor(() => expect(document.querySelector('[data-el="workspace-note"] blockquote').textContent).toBe('only in B'))
  })

  it('on My Workspaces no workspace tab is current and the address names none, also after a reload', async () => {
    const { server, a, b } = await twoOpen()
    const current = () => [...strip().querySelectorAll('[aria-current]')].map((x) => x.textContent)
    fireEvent.click(document.querySelector('header [data-el="nav-workspaces"]'))
    await waitFor(() => expect(w()).toBe(null))
    const r = parseHash(location.hash)
    expect(r.panes[r.focus].tabs[r.panes[r.focus].active]).toBe('workspaces')
    await waitFor(() => expect(getActive().id).toBe(null))
    expect(current()).toEqual([])
    expect(getOpen().map((x) => x.id)).toEqual([a.id, b.id])      // both stay open, one click away
    // an older address of My Workspaces that still names a workspace
    cleanup(); resetWorkspaces(); resetOpen()
    renderRig(`#/rig/workspaces?w=${b.id}`, { data: twoDatasets(), fetchImpl: server.fetch })
    await waitFor(() => expect(strip()).toBeTruthy())
    expect(w()).toBe(null)
    expect(location.hash).not.toContain('w=')
    expect(current()).toEqual([])
    fireEvent.click(tabNamed('Study A'))
    await waitFor(() => expect(w()).toBe(a.id))
    await waitFor(() => expect(current()).toEqual(['Study A']))
  })

  it('closing the tab in focus shows the next one; closing the last goes to My Workspaces', async () => {
    const { a, b } = await twoOpen()
    fireEvent.click(within(strip()).getByRole('button', { name: 'Close Live B' }))
    await waitFor(() => expect(w()).toBe(a.id))
    expect(getOpen().map((x) => x.id)).toEqual([a.id])
    fireEvent.click(within(strip()).getByRole('button', { name: 'Close Study A' }))
    await waitFor(() => expect(w()).toBe(null))
    await waitFor(() => expect(getActive().id).toBe(null))
    expect(parseHash(location.hash).panes[0].tabs).toEqual(['workspaces'])
    expect(strip()).toBe(null)
    expect(b.id).toBeTruthy()
  })

  it('closing a tab that is not in focus leaves the one in focus alone', async () => {
    // a third workspace open between them: the tab after the closed one is not the one in focus
    const { a, b } = await twoOpen({ third: true })
    expect(getOpen().map((x) => x.name)).toEqual(['Study A', 'Third', 'Live B'])
    fireEvent.click(within(strip()).getByRole('button', { name: 'Close Study A' }))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(getOpen().map((x) => x.id)).toEqual(['w-000000000003', b.id])
    expect(w()).toBe(b.id)
    expect(a.id).toBeTruthy()
  })

  it('"+" opens New workspace as a tab of its own: no workspace is marked, and closing it goes back to the one left', async () => {
    const { b } = await twoOpen()
    fireEvent.click(within(strip()).getByRole('button', { name: 'New workspace' }))
    await waitFor(() => expect(parseHash(location.hash).panes.flatMap((p) => p.tabs)).toContain('new'))
    const added = await waitFor(() => { const t = strip().querySelector('[data-el="workspace-tab-adding"]'); expect(t).toBeTruthy(); return t })
    expect(added.textContent).toContain('New workspace')
    expect(added.querySelector('.rg-wst-b').getAttribute('aria-current')).toBe('true')
    expect(tabNamed('Live B').getAttribute('aria-current')).toBe(null)
    expect(tabNamed('Study A').getAttribute('aria-current')).toBe(null)
    expect(strip().querySelector('[data-el="workspace-tab-new"]')).toBeNull()   // the + is the tab now
    fireEvent.click(within(added).getByRole('button', { name: 'Close New workspace' }))
    await waitFor(() => expect(getActive().id).toBe(b.id))
    await waitFor(() => expect(strip().querySelector('[data-el="workspace-tab-adding"]')).toBeNull())
    expect(tabNamed('Live B').getAttribute('aria-current')).toBe('true')
  })

  it('a page that is no workspace\'s (a machine, Harnesses, Live) marks no workspace tab', async () => {
    await twoOpen()
    expect(tabNamed('Live B').getAttribute('aria-current')).toBe('true')
    act(() => { history.pushState(null, '', `#/rig/live?w=${w()}`); window.dispatchEvent(new PopStateEvent('popstate')) })
    await waitFor(() => expect(tabNamed('Live B').getAttribute('aria-current')).toBe(null))
    expect(strip().querySelector('[data-el="workspace-tab-adding"]')).toBeNull()
  })

  it('on a phone the open workspaces are one menu', async () => {
    window.matchMedia = (q) => ({ matches: q === '(max-width:767px)', media: q, addEventListener() {}, removeEventListener() {} })
    const { a } = await twoOpen()
    const menu = within(strip()).getByRole('button', { name: 'Switch workspace' })
    expect(menu.textContent).toContain('Live B')
    fireEvent.click(menu)
    const items = within(document.getElementById(menu.getAttribute('aria-controls'))).getAllByRole('menuitem').map((x) => x.textContent.trim())
    expect(items.slice(0, 2)).toEqual(['Study A', 'Live B'])
    expect(items).toContain('New workspace')
    fireEvent.click(within(document.getElementById(menu.getAttribute('aria-controls'))).getByRole('menuitem', { name: 'Study A' }))
    await waitFor(() => expect(w()).toBe(a.id))
  })
})
