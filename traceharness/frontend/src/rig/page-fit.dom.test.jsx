// @vitest-environment jsdom
/* Workspace pages fit a laptop window (the --fit mode of scripts/console_width_check.py measures it in a browser):
   what jsdom can see of it is the markup that lets rows share a line. */
import { afterEach, describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderRig, resetRig } from '../../test/rig-testing'

afterEach(resetRig)
const el = (id) => document.querySelector(`[data-el~="${id}"]`)

describe('Runs', () => {
  it('puts the outcome chips and the failure modes in one wrapping row', () => {
    renderRig('#/rig/field:mini')
    const row = el('outcome-filter').parentElement
    expect(row.classList.contains('rg-traj-frow')).toBe(true)
    expect(row.contains(el('failure-mode-filter'))).toBe(true)
  })
})

describe('Tasks', () => {
  const header = () => document.querySelector('[data-tour="page-header"]')
  it('sizes the runs column to the most runs a task has (at most six), so a task\'s strip stays on one line', () => {
    renderRig('#/rig/tasks:mini:alpha-1:baseline')
    const runs = [...document.querySelectorAll('[data-el="task-outcome-table"] .rg-an-trow:not(.th) .t-rib .rg-an-rib:not(.ribn)')]
    const most = Math.max(...runs.map((r) => r.children.length))
    expect(most).toBeGreaterThan(1)
    expect(el('task-outcome-table').style.getPropertyValue('--rig-an-ribn')).toBe(String(Math.min(6, most)))
  })
  it('says how the runs failed on the header\'s number line, not on a line of its own', () => {
    renderRig('#/rig/tasks:mini:alpha-1:baseline')
    expect(el('tasks-results').closest('.rg-ph-meta')).toBeTruthy()
    expect(el('tasks-failed').closest('.rg-ph-meta')).toBeTruthy()
    expect(document.querySelector('.rg-an-head')).toBeNull()
  })
  it('keeps the pin and About this view in the header', () => {
    renderRig('#/rig/tasks:mini:alpha-1:baseline')
    expect(header().contains(screen.getByRole('button', { name: /^Pin alpha-1 · baseline · mini$/ }))).toBe(true)
    expect(header().querySelector('[data-el="about-view"]')).toBeTruthy()
  })
  it('with no failure recorded the failure filter says so itself, without a note under the toolbar', () => {
    renderRig('#/rig/tasks:mini:alpha-1:terse')
    const sel = screen.getByRole('combobox', { name: 'Failure mode filter' })
    expect(sel.disabled).toBe(true)
    expect(sel.textContent).toBe('no failures to pick')
    expect(el('failure-filter-none')).toBeNull()
  })
  it('keys spread in a few words; the rest is behind its (i)', () => {
    renderRig('#/rig/tasks:mini:alpha-1:baseline')
    // the legend's own words, not the (i) card's
    const own = [...el('spread-legend').childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('')
    expect(own).toBe('spread = costliest ÷ cheapest of a task\'s first 2 runs')
  })
})

describe('Model × harness', () => {
  it('shows the grid before the figures about it', () => {
    renderRig('#/rig/an:mini:family')
    expect(el('family-matrix').compareDocumentPosition(el('family-kpis')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('puts the grid\'s heading, its constants and its toolbar in one wrapping row', () => {
    renderRig('#/rig/an:mini:family')
    const row = el('family-constants').parentElement
    expect(row.classList.contains('rg-an-sech')).toBe(true)
    expect(row.contains(screen.getByRole('group', { name: 'Family matrix view' }))).toBe(true)
  })
})
