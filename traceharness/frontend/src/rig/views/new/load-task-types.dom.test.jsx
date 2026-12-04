// @vitest-environment jsdom
/* The dataset list splits coding, computer use and browser use: tabs over the list while the datasets are of more than
   one type, each counting what it would show, the chosen one kept in the address; each row says its type under its
   badge while All is shown; the page's dataset switch groups its menu the same way. Values are invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'

afterEach(resetRig)

const set = (name, task_type, extra = {}) => ({ name, runs: 2, harnesses: ['fx-h'], models: ['fx/m'], tasks: ['t1'], pass_rate: null,
  updated: '2026-01-03T00:00:00Z', source_kind: 'imported', source_origin: { via: 'file' }, task_type, ...extra })
function data(results) {
  const f = rigFixture()
  f['/overview'] = { ...f['/overview'], results: [...f['/overview'].results, ...results] }
  return f
}
const mixed = () => data([set('fx_desktop_a', 'computer_use'), set('fx_desktop_b', 'computer_use'), set('fx_web', 'browser_use')])
const tabs = (c) => [...c.querySelectorAll('[data-el="dataset-task-filter"] .rg-filt')].map((b) => b.textContent.replace(/\s+/g, ' ').trim())
const shown = (c) => [...c.querySelectorAll('tbody tr[data-row]')].map((r) => r.dataset.row)

describe('task tabs on the dataset list', () => {
  it('tabs All, Coding, Computer use and Browser use, each with its count', () => {
    const { container } = renderRig('#/rig/new:load', { data: mixed() })
    const t = tabs(container)
    expect(t[0]).toMatch(/^All \d+$/)
    expect(t.slice(1).map((x) => x.replace(/ \d+$/, ''))).toEqual(['Coding', 'Computer use', 'Browser use'])
    expect(t[2]).toBe('Computer use 2')
    expect(t[3]).toBe('Browser use 1')
  })

  it('a tab shows only its datasets, keeps the choice in the address, and Reset shows every one again', () => {
    const { container } = renderRig('#/rig/new:load', { data: mixed() })
    const all = shown(container).length
    act(() => { fireEvent.click(container.querySelector('[data-el="dataset-task-computer_use"]')) })
    expect(shown(container).sort()).toEqual(['fx_desktop_a', 'fx_desktop_b'])
    expect(window.location.hash).toContain('type.computer_use')
    // the rows say no type while one type is shown
    expect(container.querySelector('tbody [data-el="dataset-task-type"]')).toBeNull()
    act(() => { fireEvent.click(container.querySelector('[data-el="dataset-filter-reset"]')) })
    expect(shown(container)).toHaveLength(all)
  })

  it('under All each row names its type', () => {
    const { container } = renderRig('#/rig/new:load', { data: mixed() })
    const tag = container.querySelector('tr[data-row="fx_web"] [data-el="dataset-task-type"]')
    expect(tag.textContent).toBe('Browser use')
    expect(container.querySelector('tr[data-row="fx_desktop_a"] [data-el="dataset-task-type"]').dataset.type).toBe('computer_use')
  })

  it('an address naming a type opens on that tab', () => {
    const { container } = renderRig('#/rig/new:load:type.browser_use', { data: mixed() })
    expect(shown(container)).toEqual(['fx_web'])
  })

  it('no tabs and no row types while every dataset is coding', () => {
    const { container } = renderRig('#/rig/new:load', { data: data([set('fx_code', 'coding')]) })
    expect(container.querySelector('[data-el="dataset-task-filter"]')).toBeNull()
    expect(container.querySelector('tbody [data-el="dataset-task-type"]')).toBeNull()
  })
})
