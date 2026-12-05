// @vitest-environment jsdom
/* A cell selected on Results › Model × harness becomes the workspace's cell in focus with one click, and the canvas
   header says so. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { flushWorkspace, getActive, resetWorkspaces } from './workspaces'
import { resetOpen } from './openWorkspaces'

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen() })
const M2 = 'acme/beta-2'
const el = (id) => document.querySelector(`[data-el~="${id}"]`)
const cell = (m, h) => document.querySelector(`[data-el="family-cell"][data-model="${m}"][data-harness="${h}"]`)

async function openGrid() {
  const server = workspaceServer({ [MINI]: { runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } } })
  const doc = server.add(MINI, 'Focus board', { pins: [], notes: [] })
  renderRig(`#/rig/an:${MINI}:family?w=${doc.id}`, { data: rigFixture(), fetchImpl: server.fetch })
  await waitFor(() => expect(getActive().status).toBe('ready'))
  await waitFor(() => expect(cell(M2, 'terse')).toBeTruthy())
  return { server, id: doc.id }
}

describe('Results › Model × harness › a selected cell', () => {
  it('one click makes it the cell in focus, kept in the workspace; the canvas header follows', async () => {
    const { server, id } = await openGrid()
    act(() => { fireEvent.click(cell(M2, 'terse')) })
    const btn = await waitFor(() => { const b = within(el('inspector')).getByRole('button', { name: /cell in focus/i }); return b })
    expect(btn.textContent).toBe('Make it the cell in focus')
    act(() => { fireEvent.click(btn) })
    expect(parseHash(location.hash).cond).toEqual({ dir: MINI, model: M2, harness: 'terse' })
    await waitFor(() => expect(cell(M2, 'terse').className).toContain('on'))
    // the inspector now says it is the one in focus
    expect(within(el('inspector')).getByRole('button', { name: /cell in focus/i }).getAttribute('aria-disabled')).toBe('true')
    await act(async () => { await flushWorkspace() })
    expect(server.docs.get(id).state.args.c).toBe(`${MINI}:${M2}:terse`)
    // the canvas header: Analysis opens the workspace's canvas
    act(() => { fireEvent.click(document.querySelector('[data-el~="nav-analysis"]')) })
    const head = await waitFor(() => { const h = el('workspace-cell'); expect(h).toBeTruthy(); return h })
    expect(head.textContent).toContain('beta-2')
    expect(head.textContent).toContain('terse')
  })
})
