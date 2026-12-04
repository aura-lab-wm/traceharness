// @vitest-environment jsdom
/* The three New workspace buttons (the top bar, the + on the workspace tab row, My Workspaces' own button) open
   the same step, the three doors, the same way: in place of the page in view, as one tab. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../test/workspace-server'
import { parseHash } from './route'
import { resetWorkspaces } from './workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })
const pane = () => { const h = parseHash(location.hash); const p = h.panes[h.focus]; return { tabs: p.tabs, active: p.active } }
const ONE_NEW = { tabs: ['new'], active: 0 }

function start(spec) {
  const srv = workspaceServer({ [MINI]: { runs: 16 } })
  const w = srv.add(MINI, 'Mini study')
  renderRig(`#/rig/${spec}${spec === 'workspaces' ? '' : `?w=${w.id}`}`, { data: rigFixture(), fetchImpl: workspaceFetch(srv) })
  return w
}
const press = (sel) => act(() => { fireEvent.click(document.querySelector(sel)) })

describe('every New workspace button opens the three doors in place', () => {
  it('the top bar', async () => {
    start('workspaces')
    await waitFor(() => expect(document.querySelector('[data-el="workspaces-new"]')).toBeTruthy())
    press('[data-el="topbar"] [data-el~="nav-new"]')
    expect(pane()).toEqual(ONE_NEW)
  })
  it('My Workspaces\' own button', async () => {
    start('workspaces')
    await waitFor(() => expect(document.querySelector('[data-el="workspaces-new"]')).toBeTruthy())
    press('[data-el="workspaces-new"]')
    expect(pane()).toEqual(ONE_NEW)
  })
  it('the + on the workspace tab row', async () => {
    start(`ds:${MINI}`)
    await waitFor(() => expect(document.querySelector('[data-el="workspace-tab-new"]')).toBeTruthy())
    press('[data-el="workspace-tab-new"]')
    expect(pane()).toEqual(ONE_NEW)
  })
  it('the top bar from inside a workspace, as the + does', async () => {
    start(`ds:${MINI}`)
    await waitFor(() => expect(document.querySelector('[data-el="workspace-tab-new"]')).toBeTruthy())
    press('[data-el="topbar"] [data-el~="nav-new"]')
    expect(pane()).toEqual(ONE_NEW)
  })
  it('each shows the four doors, open on Load existing data so the page is never empty', async () => {
    start('workspaces')
    await waitFor(() => expect(document.querySelector('[data-el="workspaces-new"]')).toBeTruthy())
    press('[data-el="workspaces-new"]')
    const doors = await waitFor(() => { const d = document.querySelector('[data-el="new-doors"]'); expect(d).toBeTruthy(); return d })
    expect([...doors.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false'])
    expect(document.querySelector('[data-el="new-load"]')).toBeTruthy()
  })
})
