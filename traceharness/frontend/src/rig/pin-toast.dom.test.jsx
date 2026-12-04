// @vitest-environment jsdom
/* The pin toast in workspace words: with a workspace in focus a pin lands on its canvas, and the toast says so
   and opens that canvas; with none (no w= in the address), pins go to this browser's case file, as before. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { getActive, resetWorkspaces } from './workspaces'
import { resetOpen } from './openWorkspaces'

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen() })

const toast = () => document.querySelector('.rg-toast')

describe('the pin toast', () => {
  it('with a workspace in focus: pinned to this workspace\'s canvas, and its button opens the canvas', async () => {
    const server = workspaceServer({ [MINI]: { runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } } })
    const doc = server.add(MINI, 'Study board')
    renderRig(`#/rig/q:mini:leak?w=${doc.id}`, { data: rigFixture(), fetchImpl: server.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    fireEvent.click(screen.getByRole('button', { name: /^Pin Is anything leaking/ }))
    expect(toast().textContent).toMatch(/to this workspace’s canvas/)
    expect(toast().textContent).not.toMatch(/case file/)
    act(() => { fireEvent.click(within(toast()).getByRole('button', { name: 'Open the canvas' })) })
    const h = parseHash(location.hash)
    expect(h.panes[h.focus].tabs[h.panes[h.focus].active]).toBe(`ws:${doc.id}`)
  })
  it('without a workspace: the case file of this browser, as before', () => {
    renderRig('#/rig/q:mini:leak')
    fireEvent.click(screen.getByRole('button', { name: /^Pin Is anything leaking/ }))
    expect(toast().textContent).toMatch(/to the case file/)
  })
})
