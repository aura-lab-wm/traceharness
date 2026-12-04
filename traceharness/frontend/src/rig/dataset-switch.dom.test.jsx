// @vitest-environment jsdom
/* The dataset badge in a page header switches the dataset: the same page for another dataset, in one click. Outside a
   workspace it switches in place. Inside one the workspace keeps its own dataset: the page opens for the other dataset
   in that dataset's workspace when one is open as a tab, else outside the workspace; the menu says which before the
   click and a toast says which after. Every name here is invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { getActive, resetWorkspaces } from './workspaces'
import { markOpen, resetOpen } from './openWorkspaces'
import { switchPlan } from './datasetMove'

afterEach(() => { resetWorkspaces(); resetOpen(); resetRig() })
const OTHER = 'mock_ctl'
const sw = () => document.querySelector('#rig-doc-main [data-el="page-dataset-badge"] [data-el="dataset-switch"]')
const button = () => sw().querySelector('button[aria-haspopup="listbox"]')
const option = (dir) => sw().querySelector(`[role="option"][data-dir="${dir}"]`)
const shown = () => { const r = parseHash(location.hash); const p = r.panes[r.focus] || r.panes[0]; return p.tabs[p.active] }
const toastText = () => [...document.querySelectorAll('.rg-toast')].map((t) => t.textContent).join(' ')
const FACTS = { [MINI]: { runs: 16 }, [OTHER]: { runs: 2 } }

describe('where another dataset opens', () => {
  it('in place with no workspace, or for the workspace\'s own dataset; else its open workspace tab; else outside', () => {
    expect(switchPlan(OTHER, {})).toEqual({ how: 'here' })
    expect(switchPlan(MINI, { w: 'w-1', wsDir: MINI, open: [] })).toEqual({ how: 'here' })
    expect(switchPlan(OTHER, { w: 'w-1', wsDir: MINI, open: [{ id: 'w-1', dir: MINI, name: 'A' }, { id: 'w-2', dir: OTHER, name: 'B' }] })).toEqual({ how: 'workspace', id: 'w-2', name: 'B' })
    expect(switchPlan(OTHER, { w: 'w-1', wsDir: MINI, open: [{ id: 'w-1', dir: MINI, name: 'A' }] })).toEqual({ how: 'outside' })
  })
})

describe('the dataset badge switches the dataset', () => {
  it('outside a workspace: one click on another dataset shows the same page for it, in place', () => {
    renderRig(`#/rig/an:${MINI}:outcomes`)
    expect(button().getAttribute('aria-label')).toMatch(/Switch dataset/)
    expect(button().querySelector('.rg-dsb-id').textContent).toBe(MINI)
    act(() => { fireEvent.click(button()) })
    expect(option(MINI).getAttribute('aria-selected')).toBe('true')
    act(() => { fireEvent.click(option(OTHER)) })
    expect(shown()).toMatch(new RegExp(`^an:${OTHER}:outcomes`))
    expect(parseHash(location.hash).panes[0].tabs).toHaveLength(1)        // the same tab, not a new one
    expect(parseHash(location.hash).cond.dir).toBe(OTHER)
    expect(sw().querySelector('.rg-dsb-id').textContent).toBe(OTHER)
  })
  it('the menu lists every dataset by kind, says what a dataset is, and leads to all datasets', () => {
    renderRig(`#/rig/tasks:${MINI}`)
    act(() => { fireEvent.click(button()) })
    expect([...sw().querySelectorAll('[role="option"]')].map((o) => o.getAttribute('data-dir')).sort()).toEqual([MINI, OTHER])
    expect(sw().querySelector('[data-el="what-is-a-dataset"]')).toBeTruthy()
    act(() => { fireEvent.click(within(sw()).getByRole('button', { name: /All datasets/ })) })
    expect(shown()).toMatch(/^new:load/)
  })
  it('the dataset in view, chosen again, changes nothing; Esc closes the menu', () => {
    renderRig(`#/rig/ds:${MINI}`)
    const h0 = location.hash
    act(() => { fireEvent.click(button()) })
    act(() => { fireEvent.click(option(MINI)) })
    expect(location.hash).toBe(h0)
    act(() => { fireEvent.click(button()) })
    act(() => { fireEvent.keyDown(option(OTHER), { key: 'Escape' }) })
    expect(sw().querySelector('[role="listbox"]')).toBeNull()
  })

  it('inside a workspace, with no workspace open on the other dataset: the page opens outside the workspace, which keeps its dataset', async () => {
    const srv = workspaceServer(FACTS)
    const w = srv.add(MINI, 'Mini study')
    renderRig(`#/rig/an:${MINI}:outcomes?w=${w.id}`, { data: rigFixture(), fetchImpl: srv.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    act(() => { fireEvent.click(button()) })
    expect(sw().querySelector('[data-el="dataset-switch-note"]').textContent).toMatch(/Mini study keeps mini/)
    expect(option(OTHER).textContent).toContain('opens outside this workspace')
    expect(option(MINI).textContent).not.toContain('outside')
    act(() => { fireEvent.click(option(OTHER)) })
    await waitFor(() => expect(parseHash(location.hash).w).toBeFalsy())
    expect(shown()).toMatch(new RegExp(`^an:${OTHER}:outcomes`))
    expect(srv.docs.get(w.id).dir).toBe(MINI)
    expect(toastText()).toMatch(/outside the workspace Mini study/)
    await waitFor(() => expect(document.querySelector('[data-el="workspace-tab"]')).toBeTruthy())   // its tab stays
  })
  it('inside a workspace, with a workspace on the other dataset open as a tab: the page opens there', async () => {
    const srv = workspaceServer(FACTS)
    const a = srv.add(MINI, 'Mini study'), b = srv.add(OTHER, 'Control')
    renderRig(`#/rig/an:${MINI}:outcomes?w=${a.id}`, { data: rigFixture(), fetchImpl: srv.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    act(() => { markOpen({ id: b.id, name: 'Control', dir: OTHER }) })
    act(() => { fireEvent.click(button()) })
    expect(option(OTHER).textContent).toContain('opens in the workspace Control')
    act(() => { fireEvent.click(option(OTHER)) })
    await waitFor(() => expect(parseHash(location.hash).w).toBe(b.id))
    await waitFor(() => expect(shown()).toMatch(new RegExp(`^an:${OTHER}:outcomes`)))
    expect(srv.docs.get(a.id).dir).toBe(MINI)
    expect(toastText()).toMatch(/in the workspace Control/)
  })
})

describe('the switch menu groups by what the agents do', () => {
  it('Coding, Computer use and Browser use headings when the datasets are of more than one type, each option with its badge', () => {
    const f = rigFixture()
    f['/overview'] = { ...f['/overview'], results: [...f['/overview'].results,
      { name: 'fx_desk', runs: 2, harnesses: ['fx-h'], models: ['fx/m'], tasks: ['t1'], pass_rate: null, updated: '2026-01-03T00:00:00Z', task_type: 'computer_use' },
      { name: 'fx_web', runs: 2, harnesses: ['fx-h'], models: ['fx/m'], tasks: ['t1'], pass_rate: null, updated: '2026-01-03T00:00:00Z', task_type: 'browser_use' }] }
    renderRig(`#/rig/an:${MINI}:outcomes`, { data: f })
    act(() => { fireEvent.click(button()) })
    const groups = [...sw().querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label').replace(/ · \d+$/, ''))
    expect(groups).toEqual(['Coding', 'Computer use', 'Browser use'])
    expect(within(sw().querySelector('[role="group"][aria-label^="Computer use"]')).getAllByRole('option').map((o) => o.dataset.dir)).toEqual(['fx_desk'])
    expect(option('fx_web').querySelector('.rg-dsb, .rg-kind')).toBeTruthy()
  })
})
