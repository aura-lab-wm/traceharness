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
    // Data and Analysis name their pages; as links they only repeated Tasks and Model × harness
    expect(groups(s)).toEqual([['overview', ['Overview']], ['data', ['Tasks', 'Runs']],
      ['results', ['Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report']],
      ['work', ['My work']]])
    expect([...s.querySelectorAll('.rg-wsnav-sec')].map((x) => x.textContent)).toEqual(['Data', 'Analysis'])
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
      ['One run', 'Experiments', 'Runner jobs', 'Early warning (Sentinel)', 'Build a harness', 'Saved versions'])
    expect(marked(s)).toEqual(['Build a harness:page'])
  })
  it('a page no workspace holds has no sidebar', () => {
    for (const spec of ['workspaces', 'settings', 'guide:learn']) {
      renderRig(`#/rig/${spec}`)
      expect(side(), spec).toBeNull()
      resetRig()
    }
  })
  it('a dataset page opened with no workspace says so at the top of the sidebar, under the dataset\'s name', () => {
    renderRig(`#/rig/ds:${MINI}`)
    const top = side().firstElementChild
    expect([...top.children].map((c) => c.getAttribute('data-el'))).toEqual(['nav-about', 'not-in-workspace'])
    expect(top.querySelector('[data-el="nav-save-workspace"]').textContent).toBe('Save as a workspace')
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
  it('folded, every page is its own icon on the rail, named on hover: one click away', async () => {
    inWorkspace(`ds:${MINI}`, { 'rig.nav': 'folded' })
    await waitFor(() => expect(side()).toBeTruthy())
    const rail = () => [...side().querySelectorAll('.rg-wsnav-rail')]
    const names = rail().map((b) => b.getAttribute('aria-label'))
    for (const n of ['Overview', 'Tasks', 'Runs', 'Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report']) expect(names).toContain(n)
    expect(names).not.toContain('Data')
    expect(names).not.toContain('Analysis')
    for (const b of rail()) {
      expect(b.querySelector('svg')).toBeTruthy()
      expect(b.textContent.trim()).toBe('')
      expect(b.getAttribute('data-hint')).toMatch(new RegExp(`^${b.getAttribute('aria-label').replace(/[()×&]/g, '.')}`))
    }
    expect(side().querySelectorAll('[role="menuitem"], .rg-menu')).toHaveLength(0)
    act(() => { fireEvent.click(rail().find((b) => b.getAttribute('aria-label') === 'Tokens')) })
    expect(shown()).toMatch(/^an:mini:tokens/)
  })
  it('folded on a Harnesses page, its six pages are six icons, in their two groups', () => {
    renderRig('#/rig/blocks', { storage: { 'rig.nav': 'folded' } })
    const groups = [...side().querySelectorAll('[data-section]')].map((g) => [...g.querySelectorAll('.rg-wsnav-rail')].map((b) => b.getAttribute('aria-label')))
    expect(groups).toEqual([['One run', 'Experiments', 'Runner jobs', 'Early warning (Sentinel)'], ['Build a harness', 'Saved versions']])
  })
})

describe('what the pages are about', () => {
  it('the top of the sidebar names the dataset every page below shows', async () => {
    inWorkspace(`an:${MINI}:outcomes`)
    const about = await waitFor(() => { const a = document.querySelector('[data-el="nav-about"]'); expect(a).toBeTruthy(); return a })
    expect(about.textContent).toContain('Dataset')
    expect(about.textContent).toContain(MINI)
    expect(about.getAttribute('data-hint')).toContain('Every page in this list')
  })
  it('opened with no workspace, it names the dataset above the line that offers to save one', () => {
    renderRig(`#/rig/ds:${MINI}`)
    const about = document.querySelector('[data-el="nav-about"]')
    expect(about.textContent).toContain(MINI)
    expect(about.compareDocumentPosition(side().querySelector('[data-el="not-in-workspace"]')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('folded, the dataset is an icon named on hover; a Harnesses page has none', () => {
    renderRig(`#/rig/ds:${MINI}`, { storage: { 'rig.nav': 'folded' } })
    expect(document.querySelector('[data-el="nav-about"]').getAttribute('data-hint')).toContain(MINI)
    resetRig()
    renderRig('#/rig/blocks')
    expect(document.querySelector('[data-el="nav-about"]')).toBeNull()
  })
})

describe('the folded rail', () => {
  it('marks the page in view, and Cmd-click opens a page beside it like any other place', async () => {
    inWorkspace(`tasks:${MINI}`, { 'rig.nav': 'folded' })
    await waitFor(() => expect(side()).toBeTruthy())
    const by = (n) => [...side().querySelectorAll('.rg-wsnav-rail')].find((b) => b.getAttribute('aria-label') === n)
    expect(by('Tasks').getAttribute('aria-current')).toBe('page')
    expect(by('Runs').getAttribute('aria-current')).toBeNull()
    act(() => { fireEvent.click(by('Runs'), { metaKey: true }) })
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
