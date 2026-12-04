// @vitest-environment jsdom
/* The one dataset list (New workspace › Load existing data) as a lean sortable table; its sort and kind filter are kept
   in the address (new:load:kind.mock,sort.runs), so a reload, a shared link or Back finds them as they were. The old
   Datasets address opens it. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../test/rig-testing'

afterEach(resetRig)

const list = (c) => c.querySelector('[data-el="dataset-list"]')
const names = (c) => [...list(c).querySelectorAll('tbody tr')].map((r) => r.dataset.row)
const head = (c, name) => within(list(c).querySelector('thead')).getByRole('button', { name })
/** Three datasets with different counts, so every column orders them differently. */
function data() {
  const d = rigFixture()
  const [mini, mock] = d['/overview'].results
  d['/overview'].results.push({ ...mini, name: 'wide', runs: 4, tasks: ['t1', 't2', 't3'], models: ['acme/alpha-1'], harnesses: ['baseline', 'terse', 'x', 'y'], pass_rate: 0.25, updated: '2025-12-01T00:00:00Z' })
  mock.tasks = ['t1']
  return d
}

describe('the dataset list · the lean table', () => {
  it('has a column for each fact, every column sorts, and each row can be used', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    const heads = [...list(container).querySelectorAll('thead th')].map((th) => th.textContent)
    expect(heads).toEqual(['Name', 'Kind', 'Runs', 'Tasks', 'Models', 'Harnesses', 'Pass rate', 'Updated', 'Use'])
    expect(list(container).querySelectorAll('thead th button')).toHaveLength(8)
    expect([...list(container).querySelectorAll('thead th button')].every((b) => b.closest('th').hasAttribute('aria-sort'))).toBe(true)
    expect(list(container).querySelectorAll('tbody [data-el="new-load-use"]')).toHaveLength(3)
    expect(list(container).querySelector('tbody').textContent).not.toMatch(/\/\*|\*\//)   // no source comment drawn as words
  })
  it('each row shows its tasks and harnesses as counts', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    const wide = list(container).querySelector('tr[data-row="wide"]')
    expect(wide.querySelector('[data-el="dataset-tasks"]').textContent).toBe('3')
    expect(wide.querySelector('[data-el="dataset-harnesses"]').textContent).toMatch(/^4/)
  })
  it('a header sorts by its column, and again the other way, without a new history entry', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    const before = history.length
    act(() => { fireEvent.click(head(container, 'Tasks')) })
    expect(names(container)).toEqual(['wide', 'mini', 'mock_ctl'])
    expect(head(container, 'Tasks').closest('th').getAttribute('aria-sort')).toBe('descending')
    act(() => { fireEvent.click(head(container, 'Tasks')) })
    expect(names(container)).toEqual(['mock_ctl', 'mini', 'wide'])
    expect(history.length).toBe(before)
  })
  it('the old Datasets address opens the same list, sorted and narrowed as it said', () => {
    const { container } = renderRig('#/rig/home', { data: data() })
    expect(location.hash).toBe('#/rig/new:load')
    expect(names(container)).toHaveLength(3)
    resetRig()
    const again = renderRig('#/rig/home:sort.harnesses', { data: data() })
    expect(location.hash).toBe('#/rig/new:load:sort.harnesses')
    expect(names(again.container)).toEqual(['wide', 'mini', 'mock_ctl'])
    expect(head(again.container, 'Harnesses').closest('th').getAttribute('aria-sort')).toBe('descending')
    resetRig()
    const mock = renderRig('#/rig/home:kind.mock', { data: data() })
    expect(names(mock.container)).toEqual(['mock_ctl'])
    resetRig()
    const junk = renderRig('#/rig/home:kind.nope,sort.zzz', { data: data() })   // a hand-edited one falls back to newest first, all kinds
    expect(names(junk.container)).toHaveLength(3)
    expect(head(junk.container, 'Updated').closest('th').getAttribute('aria-sort')).toBe('descending')
  })
  it('a kind chip narrows the list', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Mock 1$/ })) })
    expect(names(container)).toEqual(['mock_ctl'])
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Recorded 3$/ })) })
    expect(names(container)).toHaveLength(3)      // a mock control is recorded by the runner too
  })
  it('Reset shows only while a filter or a search narrows the list, and clears both; the sort stays', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    act(() => { fireEvent.click(head(container, 'Runs')) })
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull()
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Mock 1$/ })) })
    fireEvent.change(screen.getByPlaceholderText('Filter by name, model or harness'), { target: { value: 'mock' } })
    const reset = screen.getByRole('button', { name: /^Reset/ })
    act(() => { fireEvent.click(reset) })
    expect(names(container)).toHaveLength(3)
    expect(screen.getByPlaceholderText('Filter by name, model or harness').value).toBe('')
    expect(head(container, 'Runs').closest('th').getAttribute('aria-sort')).toBe('descending')
    expect(screen.queryByRole('button', { name: /^Reset/ })).toBeNull()
  })
  it('opening a dataset and coming back keeps the sort (the tab keeps its address)', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    act(() => { fireEvent.click(head(container, 'Runs')) })
    act(() => { fireEvent.click(screen.getByRole('link', { name: 'Open mini' })) })
    expect(location.hash).toBe('#/rig/new:load:sort.runs+!ds:mini')
    act(() => { fireEvent.keyDown(window, { key: '[', altKey: true }) })
    expect(location.hash).toBe('#/rig/new:load:sort.runs+ds:mini')
    expect(names(container)).toEqual(['mini', 'wide', 'mock_ctl'])
  })
})

describe('the dataset list keeps its sort and kind in the address', () => {
  it('a sort is written to the address, without a new history entry', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    const before = history.length
    act(() => { fireEvent.click(head(container, 'Tasks')) })
    expect(location.hash).toBe('#/rig/new:load:sort.tasks')
    act(() => { fireEvent.click(head(container, 'Tasks')) })
    expect(location.hash).toBe('#/rig/new:load:dir.asc,sort.tasks')
    expect(history.length).toBe(before)
  })
  it('a kind chip is written to the address, and the address (a reload, a shared link) opens the list that way', () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Mock 1$/ })) })
    act(() => { fireEvent.click(head(container, 'Runs')) })
    expect(location.hash).toBe('#/rig/new:load:kind.mock,sort.runs')
    resetRig()
    const again = renderRig('#/rig/new:load:kind.mock,sort.runs', { data: data() })
    expect(names(again.container)).toEqual(['mock_ctl'])
    expect(head(again.container, 'Runs').closest('th').getAttribute('aria-sort')).toBe('descending')
    expect(location.hash).toBe('#/rig/new:load:kind.mock,sort.runs')
  })
  it('Back from a dataset opened from the list finds the list as it was', async () => {
    const { container } = renderRig('#/rig/new:load', { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Recorded 3$/ })) })
    act(() => { fireEvent.click(head(container, 'Harnesses')) })
    const sorted = location.hash
    expect(sorted).toBe('#/rig/new:load:kind.recorded,sort.harnesses')
    act(() => { fireEvent.click(screen.getByRole('link', { name: 'Open wide' })) })
    act(() => { history.back() })
    await waitFor(() => expect(location.hash).toBe(sorted))
    expect(names(container)).toEqual(['wide', 'mini', 'mock_ctl'])
  })
  it('Reset clears the kind from the address; the sort stays', () => {
    const { container } = renderRig('#/rig/new:load:kind.mock,sort.runs', { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: /^Reset/ })) })
    expect(location.hash).toBe('#/rig/new:load:sort.runs')
    expect(names(container)).toHaveLength(3)
  })
  it('the other doors of New workspace keep no list state in their address', () => {
    renderRig('#/rig/new:files', { data: data() })
    expect(location.hash).toBe('#/rig/new:files')
    resetRig()
    renderRig('#/rig/new:hf:benchmark', { data: data() })
    expect(location.hash).toBe('#/rig/new:hf:benchmark')
  })
})
