// @vitest-environment jsdom
/* The workspaces open in tabs (openWorkspaces.js): kept in this browser, in the order they were opened. */
import { afterEach, describe, expect, it } from 'vitest'
import { closeOpen, getOpen, keepOpen, markOpen, resetOpen } from './openWorkspaces'

const A = 'w-00000000000a', B = 'w-00000000000b', C = 'w-00000000000c'
afterEach(() => { localStorage.clear(); resetOpen() })

describe('workspaces open in tabs', () => {
  it('opening adds a tab once, at the end, and a later name or dataset updates it in place', () => {
    markOpen({ id: A, name: 'Alpha', dir: 'a_runs' })
    markOpen({ id: B, name: 'Beta', dir: 'b_runs' })
    markOpen({ id: A, name: 'Alpha renamed', dir: 'a_runs' })
    expect(getOpen()).toEqual([{ id: A, name: 'Alpha renamed', dir: 'a_runs' }, { id: B, name: 'Beta', dir: 'b_runs' }])
  })
  it('is kept in this browser across a reload', () => {
    markOpen({ id: A, name: 'Alpha', dir: 'a_runs' })
    resetOpen()
    expect(getOpen().map((x) => x.id)).toEqual([A])
  })
  it('ignores anything that is not a workspace id, and a broken stored list', () => {
    markOpen({ id: 'nope', name: 'x' })
    expect(getOpen()).toEqual([])
    localStorage.setItem('rig.ws.open', '{not json')
    resetOpen()
    expect(getOpen()).toEqual([])
  })
  it('closing a tab says which one to show next: the one after it, else the one before, else none', () => {
    for (const id of [A, B, C]) markOpen({ id, name: id, dir: 'd' })
    expect(closeOpen(B)).toBe(C)
    expect(closeOpen(C)).toBe(A)
    expect(closeOpen(A)).toBe(null)
    expect(getOpen()).toEqual([])
  })
  it('a deleted workspace leaves the tabs, and the saved list gives the tabs their current names', () => {
    for (const id of [A, B]) markOpen({ id, name: 'old', dir: 'd' })
    keepOpen([{ id: B, name: 'Beta now', dir: 'b_runs' }])
    expect(getOpen()).toEqual([{ id: B, name: 'Beta now', dir: 'b_runs' }])
  })
})
