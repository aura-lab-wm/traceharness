// @vitest-environment jsdom
/* Run setup for any dataset: ⌘K has a "Run setup · plan new runs" row per dataset, and Run setup's Change menu offers
   the dataset beside the model and the harness. Each opens Run setup with that dataset in focus. Inside a workspace on
   another dataset, Run setup opens outside it (the workspace keeps its dataset), as the dataset badge does. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { getActive, resetWorkspaces } from './workspaces'
import { resetOpen } from './openWorkspaces'

afterEach(() => { resetWorkspaces(); resetOpen(); resetRig(); vi.restoreAllMocks() })
const OTHER = 'mock_ctl'
const withModels = () => ({ ...rigFixture(), '/models': { models: [{ id: 'acme/alpha-1', price_in: 0.1, price_out: 0.4 }], observed: {} } })
const section = () => document.querySelector('[data-el~="run-setup-section"]')
const palette = (q) => {
  act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }) })
  act(() => { fireEvent.change(screen.getByRole('combobox', { name: /Search datasets/ }), { target: { value: q } }) })
}
const options = () => within(screen.getByRole('listbox', { name: 'Results' })).getAllByRole('option')
const setupRow = (dir) => options().find((o) => /Run setup · plan new runs/.test(o.textContent) && o.textContent.includes(dir))
beforeEachScroll()
function beforeEachScroll() { if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {} }

describe('⌘K: Run setup for each dataset', () => {
  it('lists one Run setup row per dataset; each opens Run setup with that dataset in focus', async () => {
    renderRig(`#/rig/ds:${MINI}`, { data: withModels() })
    palette('run setup')
    expect(setupRow(MINI)).toBeTruthy()
    expect(setupRow(OTHER)).toBeTruthy()
    act(() => { fireEvent.click(setupRow(OTHER)) })
    await waitFor(() => expect(section()).toBeTruthy())
    expect(parseHash(location.hash).cond.dir).toBe(OTHER)
    await waitFor(() => expect(section().querySelector('h2').textContent).toBe(`Run setup · plan runs of ${OTHER}`))
    await waitFor(() => expect(document.activeElement).toBe(section().querySelector('h2')))
  })
  it('inside a workspace on another dataset, the row opens Run setup outside it, and says so', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 }, [OTHER]: { runs: 2 } })
    const w = srv.add(MINI, 'Mini study')
    renderRig(`#/rig/ds:${MINI}?w=${w.id}`, { data: withModels(), fetchImpl: srv.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    palette('run setup')
    act(() => { fireEvent.click(setupRow(OTHER)) })
    await waitFor(() => expect(parseHash(location.hash).w).toBeFalsy())
    await waitFor(() => expect(section().querySelector('h2').textContent).toBe(`Run setup · plan runs of ${OTHER}`))
    expect([...document.querySelectorAll('.rg-toast')].map((t) => t.textContent).join(' ')).toMatch(/outside the workspace Mini study/)
    expect(srv.docs.get(w.id).dir).toBe(MINI)
  })
  it('inside a workspace on the same dataset, the row keeps the workspace', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    const w = srv.add(MINI, 'Mini study')
    renderRig(`#/rig/ds:${MINI}?w=${w.id}`, { data: withModels(), fetchImpl: srv.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    palette('run setup')
    act(() => { fireEvent.click(setupRow(MINI)) })
    await waitFor(() => expect(section()).toBeTruthy())
    expect(parseHash(location.hash).w).toBe(w.id)
    expect(section().querySelector('h2').textContent).toBe(`Run setup · plan runs of ${MINI}`)
  })
})

describe('Run setup\'s Change menu offers the dataset', () => {
  it('beside the model and the harness; another dataset puts it in focus, and Run setup plans it', async () => {
    renderRig(`#/rig/harnesses:view:experiments?c=${MINI}`, { data: withModels() })
    act(() => { fireEvent.click(within(section().querySelector('[data-el~="asking-sentence"]')).getByRole('button', { name: /Change/ })) })
    const pop = screen.getByRole('dialog', { name: /Change/ })
    const group = pop.querySelector('[data-el="change-dataset"]')
    expect(group).toBeTruthy()
    expect(within(group).getByRole('button', { name: MINI }).getAttribute('aria-pressed')).toBe('true')
    expect(pop.textContent).toMatch(/Model/)
    expect(pop.textContent).toMatch(/Harness/)
    act(() => { fireEvent.click(within(group).getByRole('button', { name: OTHER })) })
    await waitFor(() => expect(parseHash(location.hash).cond.dir).toBe(OTHER))
    expect(location.hash).toMatch(/^#\/rig\/harnesses:view:experiments/)
    await waitFor(() => expect(section().querySelector('h2').textContent).toBe(`Run setup · plan runs of ${OTHER}`))
  })
  it('a dataset page\'s Change menu keeps to model, harness and oracle (its badge switches the dataset)', () => {
    renderRig(`#/rig/ds:${MINI}`, { data: withModels() })
    act(() => { fireEvent.click(within(document.querySelector('#rig-doc-main [data-el~="asking-sentence"]')).getByRole('button', { name: /Change/ })) })
    expect(screen.getByRole('dialog', { name: /Change/ }).querySelector('[data-el="change-dataset"]')).toBeNull()
  })
})
