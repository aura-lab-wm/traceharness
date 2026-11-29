// @vitest-environment jsdom
/* The three in-browser stores a saved workspace takes over: the per-tab UI state (context.js tabStore, lost on
   reload until now), the case file's pins (caseFile.js, one global list until now) and where each tab was scrolled
   (navMemory.js). Each can be written out as plain JSON and put back. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { useTabState, resetTabState, exportTabState, importTabState, subscribeTabState, peekTabState } from './context'
import { pin, unpin, getItems, isPinned, setNote, reloadCase, bindCase, unbindCase, globalItems, clearCase } from './caseFile'
import { noteScroll, recallTab, exportTabScrolls, importTabScrolls, resetNavMemory, subscribeScroll } from './navMemory'

afterEach(() => { cleanup(); resetTabState(); unbindCase(); localStorage.clear(); reloadCase(); resetNavMemory() })

function Probe({ spec, k, init }) {
  const [v, set] = useTabState(spec, k, init)
  return <button type="button" data-v={JSON.stringify(v)} onClick={() => set((x) => (typeof x === 'number' ? x + 1 : x + '!'))}>{String(v)}</button>
}

describe('tabStore as JSON', () => {
  it('writes out every entry set so far as {spec, key, value}', () => {
    const { container } = render(<><Probe spec="field:study_v04" k="q" init="" /><Probe spec="field:study_v04" k="pg" init={0} /></>)
    const [q, pg] = container.querySelectorAll('button')
    act(() => { q.click(); pg.click(); pg.click() })
    expect(exportTabState()).toEqual([
      { spec: 'field:study_v04', key: 'q', value: '!' },
      { spec: 'field:study_v04', key: 'pg', value: 2 },
    ])
  })
  it('leaves out what JSON cannot hold or what is too big to keep', () => {
    importTabState([])
    importTabState([{ spec: 'a', key: 'ok', value: { i: 1, list: [1, 'x'] } }])
    expect(exportTabState()).toEqual([{ spec: 'a', key: 'ok', value: { i: 1, list: [1, 'x'] } }])
    // values set through the hook that are not JSON (a Set, a function) are skipped on the way out
    const { container } = render(<Probe spec="b" k="big" init={'x'.repeat(70 * 1024)} />)
    act(() => { container.querySelector('button').click() })
    expect(exportTabState().map((e) => e.key)).toEqual(['ok'])
  })
  it('put back, it replaces the store and a page drawn again reads it', () => {
    importTabState([{ spec: 'field:study_v04', key: 'q', value: 'flask' }])
    expect(peekTabState('field:study_v04', 'q')).toBe('flask')
    const { container } = render(<Probe spec="field:study_v04" k="q" init="" />)
    expect(container.querySelector('button').textContent).toBe('flask')
    act(() => { importTabState([{ spec: 'field:study_v04', key: 'q', value: 'sympy' }]) })
    cleanup()
    const again = render(<Probe spec="field:study_v04" k="q" init="" />)
    expect(again.container.querySelector('button').textContent).toBe('sympy')
  })
  it('a page still drawn reads the entries put back on its next draw', () => {
    const { container, rerender } = render(<Probe spec="x" k="q" init="" />)
    act(() => { importTabState([{ spec: 'x', key: 'q', value: 'new' }]) })
    rerender(<Probe spec="x" k="q" init="" />)
    expect(container.querySelector('button').textContent).toBe('new')
  })
  it('tells a listener each time a page changes its state', () => {
    const seen = []
    const off = subscribeTabState(() => seen.push(1))
    const { container } = render(<Probe spec="s" k="n" init={0} />)
    act(() => { container.querySelector('button').click() })
    off()
    act(() => { container.querySelector('button').click() })
    expect(seen.length).toBe(1)
  })
  it('refuses junk entries instead of throwing', () => {
    importTabState([null, { spec: 1, key: 'x' }, { spec: 'a', key: 'k', value: 3 }, 'nope'])
    expect(exportTabState()).toEqual([{ spec: 'a', key: 'k', value: 3 }])
  })
})

describe('the case file bound to a workspace', () => {
  it('reads and writes the workspace pins while bound, and the old global list again after', () => {
    pin({ id: 'run:g1', kind: 'run', label: 'global one', dir: 'study_v04' })
    const writes = []
    bindCase([{ id: 'run:w1', kind: 'run', label: 'ws one' }], (next) => writes.push(next))
    expect(getItems().map((x) => x.id)).toEqual(['run:w1'])
    pin({ id: 'run:w2', kind: 'run', label: 'ws two' })
    setNote('run:w2', 'look here')
    unpin('run:w1')
    expect(getItems().map((x) => x.id)).toEqual(['run:w2'])
    expect(writes.at(-1)).toEqual([expect.objectContaining({ id: 'run:w2', note: 'look here' })])
    expect(JSON.parse(localStorage.getItem('rig.case')).map((x) => x.id)).toEqual(['run:g1'])   // the global list untouched
    unbindCase()
    expect(getItems().map((x) => x.id)).toEqual(['run:g1'])
    expect(isPinned('run:w2')).toBe(false)
  })
  it('the global list stays readable while a workspace is bound (for migration)', () => {
    pin({ id: 'figure:study_v04:fit', kind: 'figure', label: 'fit', dir: 'study_v04' })
    bindCase([], () => {})
    expect(globalItems().map((x) => x.id)).toEqual(['figure:study_v04:fit'])
    clearCase()
    expect(getItems()).toEqual([])
    expect(globalItems().length).toBe(1)
  })
})

describe('scroll memory per tab as JSON', () => {
  it('writes out where each tab was and puts it back', () => {
    noteScroll('0|field:study_v04', 420, 0, true)
    noteScroll('1|ds:study_v04', 80, 12, true)
    const out = exportTabScrolls()
    expect(out).toEqual({ '0|field:study_v04': { top: 420, win: 0 }, '1|ds:study_v04': { top: 80, win: 12 } })
    resetNavMemory()
    expect(recallTab('0|field:study_v04')).toBe(null)
    importTabScrolls(out)
    expect(recallTab('0|field:study_v04')).toEqual({ top: 420, win: 0 })
    importTabScrolls({ bad: { top: 'x' }, '0|a': null })
    expect(exportTabScrolls()).toEqual({ bad: { top: 0, win: 0 } })
  })
  it('tells a listener when a scroll is recorded', () => {
    let n = 0
    const off = subscribeScroll(() => { n++ })
    noteScroll('0|home', 10, 0, true)
    off()
    noteScroll('0|home', 20, 0, true)
    expect(n).toBe(1)
  })
})
