// @vitest-environment jsdom
/* A link to a workspace that was deleted says it is in the Trash and offers Restore, which puts it back and opens
   it. A link to one that is nowhere says that, with a way to My Workspaces. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../../test/workspace-server'
import { parseHash } from '../route'
import { resetWorkspaces } from '../workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })
const el = (name) => document.querySelector(`[data-el="${name}"]`)
const shown = () => { const h = parseHash(location.hash); return h.panes[h.focus].tabs[h.panes[h.focus].active] }

describe('a link to a workspace in the Trash', () => {
  it('says it is in the Trash, and Restore puts it back and opens it', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    const w = srv.add(MINI, 'Old study')
    await srv.fetch(`/api/workspaces/${w.id}`, { method: 'DELETE' })
    renderRig(`#/rig/ws:${w.id}?w=${w.id}`, { data: rigFixture(), fetchImpl: workspaceFetch(srv) })
    const box = await waitFor(() => { const b = el('workspace-trashed'); expect(b).toBeTruthy(); return b })
    expect(box.textContent).toContain('Old study is in the Trash')
    expect(el('error-state')).toBeNull()
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Restore' })) })
    await waitFor(() => expect(srv.docs.has(w.id)).toBe(true))
    expect(srv.trash.has(w.id)).toBe(false)
    await waitFor(() => expect(el('workspace-canvas')).toBeTruthy())
    expect(shown()).toBe(`ws:${w.id}`)
    expect(parseHash(location.hash).w).toBe(w.id)
  })
  it('a workspace that is nowhere says so and leads to My Workspaces', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    const id = 'w-00000000dead'
    renderRig(`#/rig/ws:${id}?w=${id}`, { data: rigFixture(), fetchImpl: workspaceFetch(srv) })
    const box = await waitFor(() => { const b = el('workspace-missing'); expect(b).toBeTruthy(); return b })
    expect(box.textContent).toContain('No workspace has this address')
    act(() => { fireEvent.click(within(box).getByRole('button', { name: 'My Workspaces' })) })
    expect(shown()).toBe('workspaces')
  })
})
