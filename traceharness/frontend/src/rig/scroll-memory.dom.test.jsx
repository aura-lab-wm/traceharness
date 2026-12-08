// @vitest-environment jsdom
/* Where the reader was (navMemory.js): a new page opens at the top; Back and Forward put each page back where it was
   left; a tab brought forward again comes back where it was. And the left list keeps its height while the library
   loads, so nothing below it moves when the dataset's pages arrive (the sidebar layout shift). */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../test/workspace-server'
import { resetWorkspaces } from './workspaces'
import { resetNavMemory } from './navMemory'

afterEach(() => { resetWorkspaces(); resetRig(); resetNavMemory() })
const doc = () => document.getElementById('rig-doc-main')
const tick = (ms = 40) => act(() => new Promise((r) => setTimeout(r, ms)))
const back = async () => { await act(async () => { history.back(); await new Promise((r) => setTimeout(r, 60)) }); await tick() }
const forward = async () => { await act(async () => { history.forward(); await new Promise((r) => setTimeout(r, 60)) }); await tick() }
const nav = () => within(screen.getByRole('navigation', { name: 'Main' }))

describe('scroll on Back and Forward', () => {
  it('a new page opens at the top; Back returns to where the list was scrolled, Forward to where the next page was', async () => {
    renderRig('#/rig/home')
    await tick()
    doc().scrollTop = 420
    act(() => { fireEvent.click(nav().getByRole('button', { name: 'Harnesses' })) })
    await tick()
    expect(location.hash).toBe('#/rig/harnesses')
    expect(doc().scrollTop).toBe(0)
    doc().scrollTop = 130
    await back()
    expect(location.hash).toBe('#/rig/new:load')
    expect(doc().scrollTop).toBe(420)
    await forward()
    expect(location.hash).toBe('#/rig/harnesses')
    expect(doc().scrollTop).toBe(130)
  })
  it('a tab brought forward again comes back where it was left', async () => {
    renderRig('#/rig/home+ds:mini')
    await tick()
    doc().scrollTop = 250
    act(() => { fireEvent.keyDown(window, { key: ']', altKey: true }) }); await tick()
    expect(doc().scrollTop).toBe(0)
    act(() => { fireEvent.keyDown(window, { key: '[', altKey: true }) }); await tick()
    expect(doc().scrollTop).toBe(250)
  })
})

describe('a workspace\'s sections while the library loads', () => {
  it('draw all their rows from the first paint, so nothing under them moves when the library arrives', async () => {
    const data = rigFixture()
    const overview = data['/overview']
    delete data['/overview']
    let release
    const gate = new Promise((r) => { release = r })
    const srv = workspaceServer({ mini: { runs: 16 } })
    const w = srv.add('mini', 'Study')
    const ws = workspaceFetch(srv)
    const fetchImpl = async (url, o) => {
      if (String(url).endsWith('/api/overview')) { await gate; return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => overview } }
      return ws(url, o)
    }
    renderRig(`#/rig/an:mini:family:alpha-1:baseline?w=${w.id}`, { data, fetchImpl })
    const rows = () => [...document.querySelectorAll('[data-kids="results"] .rg-wsnav-it')].map((b) => b.getAttribute('aria-label'))
    const before = rows()
    expect(before).toEqual(['Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report'])
    // the dataset the address names counts already: its pages can be pressed before the library arrives
    expect(document.querySelector('[data-kids="results"] .rg-wsnav-it[aria-label="Outcomes"]').disabled).toBe(false)
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 60)) })
    await tick()
    expect(rows()).toEqual(before)
  })
})
