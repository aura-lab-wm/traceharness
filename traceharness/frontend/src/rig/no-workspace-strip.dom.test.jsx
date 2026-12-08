// @vitest-environment jsdom
/* A dataset page opened with no workspace (the load door's dataset link, ⌘K, About, the Map, a Learn link, an old
   bookmark) still has the Overview · Data · Analysis sidebar (My work is a saved workspace's own), for the dataset in focus, under the
   quiet "Not in a workspace · Save as a workspace" line; so every page of the dataset is one click away. The first-visit tour lights
   that sidebar, never the quiet line, with and without a workspace. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { resetWorkspaces } from './workspaces'
import { TOUR_STEPS, isShown } from './Tour'

afterEach(() => { resetWorkspaces(); resetRig() })
const strip = () => document.querySelector('[data-el="workspace-sections"]')
const shown = () => { const r = parseHash(location.hash); const p = r.panes[r.focus] || r.panes[0]; return p.tabs[p.active] }
const groups = () => [...strip().querySelectorAll('[data-section]')].map((g) => [g.getAttribute('data-section'), [...g.querySelectorAll('.rg-nav-it')].map((b) => b.getAttribute('aria-label'))])
const heads = () => [...strip().querySelectorAll('.rg-wsnav-head')].map((b) => b.getAttribute('aria-label'))
const ALL = [['overview', ['Overview']], ['data', ['Data', 'Tasks', 'Runs']],
  ['results', ['Analysis', 'Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report']]]

describe('no workspace open: the sidebar of the dataset in focus', () => {
  it('an old address of a dataset page draws the three sections with all their pages, and keeps Save as a workspace', () => {
    renderRig(`#/rig/ds:${MINI}`)
    expect(strip()).toBeTruthy()
    expect(heads()).toEqual(['Overview', 'Data', 'Analysis'])
    expect(groups()).toEqual(ALL)
    expect(strip().querySelector('[data-el~="outline-overview"]').getAttribute('aria-current')).toBe('page')
    resetRig()
    renderRig(`#/rig/q:${MINI}`)
    // the questions are the Overview's findings in full: Overview holds the page
    expect(groups()).toEqual(ALL)
    expect(strip().querySelector('[data-el~="outline-overview"]').getAttribute('aria-current')).toBe('location')
    const line = document.querySelector('[data-el="not-in-workspace"]')
    expect(line.textContent).toMatch(/^Not in a workspace/)
    expect(line.querySelector('[data-el="nav-save-workspace"]').textContent).toBe('Save as a workspace')
  })
  it('each page of the sidebar opens from its section, for the same dataset, still with no workspace', () => {
    renderRig(`#/rig/tasks:${MINI}`)
    for (const [el, want] of [['nav-results', `an:${MINI}:family`], ['outline-features', `an:${MINI}:features`], ['outline-report', `an:${MINI}:report`],
      ['nav-data', `tasks:${MINI}`], ['nav-runs', `field:${MINI}`], ['nav-overview', `ds:${MINI}`]]) {
      act(() => { fireEvent.click(strip().querySelector(`[data-el~="${el}"]`)) })
      expect(shown().startsWith(want), `${el}: ${shown()}`).toBe(true)
      expect(parseHash(location.hash).w).toBeFalsy()
    }
  })
  it('the load door\'s dataset link opens the dataset with its sidebar', () => {
    renderRig('#/rig/new:load')
    act(() => { fireEvent.click(document.querySelector('[data-row="mini"] [data-el~="dataset-open"]')) })
    expect(shown()).toBe(`ds:${MINI}`)
    expect(strip()).toBeTruthy()
    expect(strip().querySelector('[data-el~="nav-overview"]').getAttribute('aria-current')).toBe('page')
  })
  it('a page about no dataset, or a shared page, draws no workspace sections', () => {
    for (const spec of ['workspaces', 'new:load', 'harnesses', 'settings', 'guide:learn', 'start']) {
      renderRig(`#/rig/${spec}`)
      expect(strip(), spec).toBeNull()
      resetRig()
    }
  })
})

/** What the tour lights for a step: the first alternative of each spot that matches a shown element (Tour.firstMatch). */
const lit = (step, ctx) => (typeof step.spots === 'function' ? step.spots(ctx) : step.spots).map((alts) => alts.find((sel) => [...document.querySelectorAll(sel)].some(isShown)) || null)
const STEP = (id) => TOUR_STEPS.find((s) => s.id === id)
const CTX = { dir: MINI, model: 'acme/alpha-1', harness: 'baseline' }

describe('the first-visit tour lights the sidebar', () => {
  it('with no workspace: step 4 opens Data and lights Tasks and Runs, step 6 the matrix and the Analysis pages, never "Not in a workspace"', () => {
    expect(STEP('tasks-runs').go(CTX)).toBe(`tasks:${MINI}:alpha-1:baseline`)
    renderRig(`#/rig/tasks:${MINI}:alpha-1:baseline`)
    expect(lit(STEP('tasks-runs'), CTX)).toEqual(['[data-tour="nav-tasks"],[data-tour="nav-runs"]'])
    resetRig()
    renderRig(`#/rig/an:${MINI}:family:alpha-1:baseline`)
    const six = lit(STEP('analysis'), CTX)
    expect(six[1]).toBe('[data-kids="results"]')
    for (const step of TOUR_STEPS) {
      const spots = typeof step.spots === 'function' ? step.spots(CTX) : step.spots
      for (const alts of spots) expect(alts.join(' '), step.id).not.toContain('not-in-workspace')
    }
  })
  it('with a workspace open: the same parts', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    const w = srv.add(MINI, 'Mini study')
    renderRig(`#/rig/tasks:${MINI}?w=${w.id}`, { data: rigFixture(), fetchImpl: srv.fetch })
    await waitFor(() => expect(document.querySelector('[data-el="workspace-tab"]')).toBeTruthy())
    expect(lit(STEP('tasks-runs'), CTX)).toEqual(['[data-tour="nav-tasks"],[data-tour="nav-runs"]'])
  })
})
