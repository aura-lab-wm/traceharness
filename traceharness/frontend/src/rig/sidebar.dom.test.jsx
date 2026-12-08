// @vitest-environment jsdom
/* A workspace's sections in a left sidebar: every section with all its pages, the page in view marked. On a
   Harnesses page the same sidebar holds the Harnesses pages. Open from 1280 px, folded to the icon rail below it;
   ⌘B folds or opens it and the choice is kept. Folded, a section with pages opens a menu of them. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { resetWorkspaces } from './workspaces'

afterEach(() => { delete window.matchMedia; resetWorkspaces(); resetRig() })

const side = () => document.querySelector('.rg-wsnav')
const marked = (root) => [...root.querySelectorAll('[aria-current]')].map((b) => `${b.getAttribute('aria-label')}:${b.getAttribute('aria-current')}`)
const groups = (s) => [...s.querySelectorAll('[data-section]')].map((g) => [g.getAttribute('data-section'), [...g.querySelectorAll('.rg-nav-it')].map((b) => b.getAttribute('aria-label'))])
const shown = () => parseHash(location.hash).panes[0].tabs[parseHash(location.hash).panes[0].active]
const wide = (on) => { window.matchMedia = (q) => ({ matches: on && /min-width:\s*1280px/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }

function inWorkspace(spec, storage) {
  const data = rigFixture()
  const srv = workspaceServer({ [MINI]: { runs: 16 } })
  const w = srv.add(MINI, 'Mini study')
  const fetchImpl = async (url, opts) => (String(url).includes('/workspaces') ? srv.fetch(url, opts) : { ok: false, status: 404, statusText: 'nf', headers: { get: () => 'application/json' }, json: async () => ({}) })
  renderRig(`#/rig/${spec}?w=${w.id}`, { data, fetchImpl, storage })
  return { w, srv }
}

describe('the workspace sidebar', () => {
  it('lists every section with all its pages, the page in view marked, and no tab strip', async () => {
    inWorkspace(`an:${MINI}:outcomes`)
    const s = await waitFor(() => { expect(side()).toBeTruthy(); return side() })
    expect(s.getAttribute('data-el')).toBe('workspace-sections')
    expect(groups(s)).toEqual([['overview', ['Overview']], ['data', ['Data', 'Tasks', 'Runs']],
      ['results', ['Analysis', 'Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report']],
      ['work', ['My work']]])
    expect(marked(s)).toEqual(['Analysis:location', 'Outcomes:page'])
    expect(document.querySelector('.rg-strip-t')).toBeNull()
  })
  it('on a run, its section page Runs is marked as where you are, under Data', async () => {
    inWorkspace(`run:${rigFixture()[`/results/${MINI}/runs`][0].run_id}`)
    const s = await waitFor(() => { expect(side()).toBeTruthy(); return side() })
    expect(marked(s)).toEqual(['Data:location', 'Runs:location'])
    expect(s.querySelector('[aria-label="Runs"]').classList.contains('on')).toBe(true)
  })
  it('a page of another section is one click away, and the workspace stays in focus', async () => {
    const { w } = inWorkspace(`ds:${MINI}`)
    await waitFor(() => expect(side()).toBeTruthy())
    act(() => { fireEvent.click(side().querySelector('[data-el~="outline-tokens"]')) })
    expect(shown()).toMatch(/^an:mini:tokens/)
    expect(parseHash(location.hash).w).toBe(w.id)
  })
  it('a Harnesses page lists the Harnesses pages in their two groups', () => {
    renderRig('#/rig/blocks')
    const s = side()
    expect(s.getAttribute('data-el')).toBe('harness-pages')
    expect([...s.querySelectorAll('.rg-wsnav-gname')].map((g) => g.textContent)).toEqual(['Run', 'Make a harness'])
    expect([...s.querySelectorAll('.rg-nav-it')].map((b) => b.getAttribute('aria-label'))).toEqual(
      ['One run', 'Experiments', 'Runner jobs', 'Sentinel', 'Minimal harness', 'Fixed harnesses', 'Build a harness', 'One prompt, six shells', 'Configuration file', 'Saved versions'])
    expect(marked(s)).toEqual(['Build a harness:page'])
  })
  it('a page no workspace holds has no sidebar', () => {
    for (const spec of ['workspaces', 'settings', 'guide:learn']) {
      renderRig(`#/rig/${spec}`)
      expect(side(), spec).toBeNull()
      resetRig()
    }
  })
  it('a dataset page opened with no workspace says so at the top of the sidebar', () => {
    renderRig(`#/rig/ds:${MINI}`)
    const first = side().firstElementChild
    expect(first.getAttribute('data-el')).toBe('not-in-workspace')
    expect(first.querySelector('[data-el="nav-save-workspace"]').textContent).toBe('Save as a workspace')
  })
})

describe('folding', () => {
  it('is open from 1280 px and folded below it, when no choice was kept', () => {
    wide(true)
    renderRig(`#/rig/ds:${MINI}`, { storage: { 'rig.nav': '' } })
    expect(side().classList.contains('folded')).toBe(false)
    resetRig()
    wide(false)
    renderRig(`#/rig/ds:${MINI}`, { storage: { 'rig.nav': '' } })
    expect(side().classList.contains('folded')).toBe(true)
  })
  it('⌘B folds or opens it, and the choice is kept over the width', () => {
    wide(true)
    renderRig(`#/rig/ds:${MINI}`, { storage: { 'rig.nav': '' } })
    act(() => { fireEvent.keyDown(window, { key: 'b', metaKey: true }) })
    expect(side().classList.contains('folded')).toBe(true)
    expect(localStorage.getItem('rig.nav')).toBe('folded')
    act(() => { fireEvent.keyDown(window, { key: 'b', ctrlKey: true }) })
    expect(side().classList.contains('folded')).toBe(false)
    expect(localStorage.getItem('rig.nav')).toBe('open')
  })
  it('the fold button does the same', () => {
    renderRig(`#/rig/ds:${MINI}`)
    act(() => { fireEvent.click(side().querySelector('[data-el="nav-fold"]')) })
    expect(side().classList.contains('folded')).toBe(true)
  })
  it('⌘B typed in a text field does nothing', () => {
    renderRig(`#/rig/ds:${MINI}`)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    act(() => { fireEvent.keyDown(input, { key: 'b', metaKey: true }) })
    expect(side().classList.contains('folded')).toBe(false)
    input.remove()
  })
  it('folded, a section with pages opens a menu of them: every page two clicks away', async () => {
    inWorkspace(`ds:${MINI}`, { 'rig.nav': 'folded' })
    await waitFor(() => expect(side()).toBeTruthy())
    expect(side().querySelector('[data-el~="outline-tokens"]')).toBeNull()
    act(() => { fireEvent.click(side().querySelector('[data-el~="nav-results"] button')) })
    const items = [...side().querySelectorAll('[role="menuitem"]')]
    expect(items.map((b) => b.textContent)).toEqual(['Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report'])
    act(() => { fireEvent.click(items[2]) })
    expect(shown()).toMatch(/^an:mini:tokens/)
    // a section with no pages is a plain place
    act(() => { fireEvent.click(side().querySelector('[data-el~="nav-overview"]')) })
    expect(shown()).toMatch(/^ds:mini/)
  })
  it('folded on a Harnesses page, each group opens a menu of its pages', () => {
    renderRig('#/rig/blocks', { storage: { 'rig.nav': 'folded' } })
    const buttons = [...side().querySelectorAll('.rg-menu > button')]
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Run', 'Make a harness'])
    act(() => { fireEvent.click(buttons[0]) })
    expect([...side().querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(['One run', 'Experiments', 'Runner jobs', 'Sentinel'])
  })
})

describe('a folded section\'s menu', () => {
  it('marks the page in view, and Cmd-click opens a page beside it like any other place', async () => {
    inWorkspace(`tasks:${MINI}`, { 'rig.nav': 'folded' })
    await waitFor(() => expect(side()).toBeTruthy())
    act(() => { fireEvent.click(side().querySelector('[data-el~="nav-data"] button')) })
    const items = [...side().querySelectorAll('[role="menuitem"]')]
    expect(items.map((b) => `${b.textContent}:${b.getAttribute('aria-current')}`)).toEqual(['Tasks:page', 'Runs:null'])
    act(() => { fireEvent.click(items[1], { metaKey: true }) })
    expect(document.querySelectorAll('.rg-pane')).toHaveLength(2)
  })
})

describe('tours and a folded sidebar', () => {
  const help = (name) => {
    fireEvent.click(screen.getByRole('button', { name: 'Help' }))
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name })) })
  }
  it('a page\'s own tour leaves it folded: it lights only that page', () => {
    renderRig(`#/rig/ds:${MINI}`, { storage: { 'rig.nav': 'folded' } })
    expect(side().classList.contains('folded')).toBe(true)
    help(/Guide me through this page/)
    expect(document.querySelector('[data-el="tour"]')).toBeTruthy()
    expect(side().classList.contains('folded')).toBe(true)
  })
  it('the general tour opens it while it plays, to light the pages in it', () => {
    renderRig(`#/rig/ds:${MINI}`, { storage: { 'rig.nav': 'folded' } })
    help('Take the tour')
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    expect(side().classList.contains('folded')).toBe(false)
  })
})
