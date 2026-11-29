// @vitest-environment jsdom
/* The workspace store's edges (workspaces.js): which old pins belong to a dataset, one save at a time, a save on
   leaving the page that fits a keepalive request, and a workspace that cannot be opened. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { activate, flushWorkspace, getActive, pinsOf, resetWorkspaces, addNote } from './workspaces'
import { getItems, reloadCase } from './caseFile'
import { resetTabState } from './context'

const ID = 'w-0000000000aa'
const doc = (state = {}) => ({ version: 1, id: ID, name: 'X', dir: 'live', revision: 1,
  state: { panes: [], focus: 0, args: {}, tab_state: [], pins: [{ id: 'run:p', kind: 'run', label: 'p' }], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {}, ...state } })
const ok = (body) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body })

afterEach(() => { resetWorkspaces(); resetTabState(); localStorage.clear(); reloadCase(); vi.unstubAllGlobals() })

describe('workspace store edges', () => {
  it('old pins belong to a dataset only when it is a whole name in them', () => {
    const items = [{ id: 'run:a', dir: 'live' }, { id: 'figure:live:fit' }, { id: 'answer:x:q', spec: 'q:live:grader~q:live:g' },
      { id: 'figure:live2:fit' }, { id: 'cell:llma4se_live:m:h' }, { id: 'run:b', spec: 'ds:live_x' }]
    expect(pinsOf('live', items).map((x) => x.id)).toEqual(['run:a', 'figure:live:fit', 'answer:x:q'])
  })
  it('two saves asked at once send one request', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => { calls.push(o.method || 'GET'); return ok(o.method === 'PATCH' ? { ...doc(), revision: 3 } : doc()) }))
    await act(async () => { await activate(ID) })
    act(() => { addNote('one') })
    await act(async () => { await Promise.all([flushWorkspace(), flushWorkspace()]) })
    expect(calls.filter((m) => m === 'PATCH').length).toBe(1)
  })
  it('a save on leaving the page uses keepalive only when the body fits', async () => {
    const seen = []
    vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => { if (o.method === 'PATCH') seen.push(o.keepalive); return ok(o.method === 'PATCH' ? { ...doc(), revision: 2 } : doc()) }))
    await act(async () => { await activate(ID) })
    act(() => { addNote('small') })
    await act(async () => { await flushWorkspace({ keepalive: true }) })
    act(() => { addNote('x'.repeat(70 * 1024)) })
    await act(async () => { await flushWorkspace({ keepalive: true }) })
    expect(seen).toEqual([true, false])
  })
  it('a workspace that cannot be opened leaves none in focus and the browser pins back', async () => {
    localStorage.setItem('rig.case', JSON.stringify([{ id: 'run:g', kind: 'run', label: 'global' }]))
    reloadCase()
    vi.stubGlobal('fetch', vi.fn(async () => ok(doc())))
    await act(async () => { await activate(ID) })
    expect(getItems().map((x) => x.id)).toEqual(['run:p'])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'no such workspace' }) })))
    await act(async () => { await activate('w-0000000000bb') })
    expect(getActive()).toMatchObject({ id: null, status: 'error' })
    expect(getItems().map((x) => x.id)).toEqual(['run:g'])
  })
})
