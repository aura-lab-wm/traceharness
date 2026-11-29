// @vitest-environment jsdom
/* A workspace on the captured store: the server answers it only to a request that opts in to private runs
   (backend/workspaces_api.py). Creating one asks for it by its folder; opening, saving and deleting one ask
   for it by id, so a reload of its address opens it again. The list of every workspace does not opt in. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { activate, addNote, createWorkspace, deleteWorkspace, flushWorkspace, resetWorkspaces } from './workspaces'
import { reloadCase } from './caseFile'
import { resetTabState } from './context'

const ID = 'w-0000000000cc'
const doc = { version: 1, id: ID, name: 'Mine', dir: 'captured', revision: 1, source: { kind: 'captured' },
  state: { panes: [], focus: 0, args: {}, tab_state: [], pins: [], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {} } }
const ok = (body) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body })
const opted = (o) => !!(o && o.headers && o.headers['x-traceharness-private'] === '1')

afterEach(() => { resetWorkspaces(); resetTabState(); localStorage.clear(); reloadCase(); vi.unstubAllGlobals() })

describe('a workspace on the captured store', () => {
  it('is created, opened, saved and deleted with the private opt-in', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => {
      calls.push({ url: String(url), method: o.method || 'GET', opted: opted(o) })
      return ok(o.method === 'PATCH' ? { ...doc, revision: 2 } : o.method === 'DELETE' ? { id: ID, trashed: true } : doc)
    }))
    await act(async () => { await createWorkspace('captured', 'Mine') })
    await act(async () => { await activate(ID) })
    act(() => { addNote('a note') })
    await act(async () => { await flushWorkspace() })
    await act(async () => { await deleteWorkspace(ID) })
    const by = (m, u) => calls.find((c) => c.method === m && c.url.includes(u))
    expect(by('POST', '/api/workspaces').opted).toBe(true)
    expect(by('POST', `/${ID}/open`).opted).toBe(true)
    expect(by('PATCH', `/${ID}`).opted).toBe(true)
    expect(by('DELETE', `/${ID}`).opted).toBe(true)
  })
  it('a workspace on any other dataset is created without it', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => { calls.push(opted(o)); return ok({ ...doc, dir: 'live' }) }))
    await act(async () => { await createWorkspace('live') })
    expect(calls).toEqual([false])
  })
})
