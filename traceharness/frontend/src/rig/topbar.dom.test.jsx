// @vitest-environment jsdom
/* The top bar on every page: My Workspaces · New workspace · Harnesses · Machines · Live · Learn, Settings at the right, the place in view
   marked. Inside a workspace the sidebar holds Overview, Data, Analysis and My work with their pages; on a Harnesses page it
   holds the Harnesses pages. Without a workspace a dataset's page keeps the same sidebar, for the dataset in focus, and says
   in one quiet line that it is in no workspace. Under 768 px the places fold into Menu and the sections stay tabs. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { parseHash } from './route'
import { resetWorkspaces } from './workspaces'

afterEach(() => { delete window.matchMedia; resetWorkspaces(); resetRig() })

const bar = () => document.querySelector('header[data-el="topbar"]')
const places = () => [...bar().querySelectorAll('nav[aria-label="Main"] .rg-nav-it')].map((b) => b.getAttribute('aria-label'))
const marked = (root) => [...root.querySelectorAll('[aria-current]')].map((b) => `${b.getAttribute('aria-label')}:${b.getAttribute('aria-current')}`)
const strip = () => document.querySelector('[data-el="workspace-sections"]')
const shown = () => parseHash(location.hash).panes[0].tabs[parseHash(location.hash).panes[0].active]

/** A workspace on `mini`, served by the in-memory workspace server, with the dataset's data primed. */
function inWorkspace(spec) {
  const data = rigFixture()
  const srv = workspaceServer({ [MINI]: { runs: 16 } })
  const w = srv.add(MINI, 'Mini study')
  const fetchImpl = async (url, opts) => (String(url).includes('/workspaces') ? srv.fetch(url, opts) : { ok: false, status: 404, statusText: 'nf', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nf' }) })
  renderRig(`#/rig/${spec}?w=${w.id}`, { data, fetchImpl })
  return { w, srv }
}
const phone = () => { window.matchMedia = (q) => ({ matches: /max-width:\s*767px/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) }

describe('the top bar replaces the left list', () => {
  it('draws My Workspaces, New workspace, Harnesses and Learn, then Settings at the right, on every kind of page', () => {
    for (const spec of ['workspaces', 'new', `ds:${MINI}`, `an:${MINI}:outcomes`, 'harnesses', 'guide:learn', 'settings', 'start']) {
      renderRig(`#/rig/${spec}`)
      expect(bar(), spec).toBeTruthy()
      expect(document.querySelector('.rg-rail'), spec).toBeNull()
      expect(places(), spec).toEqual(['My Workspaces', 'New workspace', 'Harnesses', 'Machines', 'Live', 'Learn'])
      const end = bar().querySelector('.rg-top-end')
      expect(end.querySelector('[data-el="nav-settings"]'), spec).toBeTruthy()
      resetRig()
    }
  })
  it('marks the place in view', () => {
    const cases = [['workspaces', 'My Workspaces:page'], ['new:hf', 'New workspace:location'], ['new:files', 'New workspace:location'], ['harnesses:view:experiments', 'Harnesses:location'], ['live', 'Live:page'],
      ['blocks', 'Harnesses:location'], ['guide:learn', 'Learn:page'], ['settings', 'Settings:page']]
    for (const [spec, want] of cases) {
      renderRig(`#/rig/${spec}`)
      expect(marked(bar()), spec).toEqual([want])
      resetRig()
    }
  })
  it('keeps search, Tour, Help and More actions in the bar', () => {
    renderRig(`#/rig/ds:${MINI}`)
    const b = within(bar())
    expect(bar().querySelector('[data-tour="palette"]')).toBeTruthy()
    expect(bar().querySelector('[data-el="tour-this-page"]')).toBeTruthy()
    expect(bar().querySelector('[data-el="nav-help"]')).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: 'Open command palette' }))
    expect(parseHash(location.hash).pal).toBe(true)
  })
  it('New workspace opens the four doors; its ▾ lists every way in, two clicks each', () => {
    renderRig('#/rig/workspaces')
    fireEvent.click(bar().querySelector('[data-el="nav-new"]'))
    expect(shown()).toBe('new')
    fireEvent.click(bar().querySelector('[data-el="nav-new-menu"] button'))
    const items = [...bar().querySelectorAll('[data-el="nav-new-menu"] [role="menuitem"]')].map((b) => b.textContent)
    expect(items).toEqual(['Load existing data', 'Import files', 'Hugging Face', 'Which benchmark?', 'Record a new session', 'Run a model', 'Run on a machine', 'Datasets on the Map'])
    fireEvent.click(bar().querySelector('[data-el="nav-new-file"]'))
    expect(shown()).toBe('new:files')
    fireEvent.click(bar().querySelector('[data-el="nav-new-menu"] button'))
    fireEvent.click(bar().querySelector('[data-el="nav-new-machine"]'))
    expect(shown()).toBe('machine:here')
  })
  it('the logo opens My Workspaces, and says so where it is', () => {
    renderRig('#/rig/settings')
    fireEvent.click(bar().querySelector('[data-el="brand"]'))
    expect(shown()).toBe('workspaces')
    expect(bar().querySelector('[data-el="brand"]').getAttribute('aria-disabled')).toBe('true')
  })
})

describe('inside a workspace: Overview, Data, Analysis and My work in the sidebar, each with its pages', () => {
  const heads = (s) => [...s.querySelectorAll('.rg-wsnav-head')].map((b) => b.getAttribute('aria-label'))
  const groups = (s) => [...s.querySelectorAll('[data-section]')].map((g) => [g.getAttribute('data-section'), [...g.querySelectorAll('.rg-wsnav-it')].map((b) => b.getAttribute('aria-label'))])
  it('draws the four sections with every page under its own, the page in view marked', async () => {
    inWorkspace(`an:${MINI}:outcomes`)
    const s = await waitFor(() => { expect(strip()).toBeTruthy(); return strip() })
    expect(heads(s)).toEqual(['Overview', 'Data', 'Analysis', 'My work'])
    expect(groups(s)).toEqual([['overview', []], ['data', ['Tasks', 'Runs']],
      ['results', ['Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report']], ['work', []]])
    expect(marked(s)).toEqual(['Analysis:location', 'Outcomes:page'])
    for (const el of ['nav-overview', 'outline-overview', 'nav-data', 'nav-tasks', 'nav-runs', 'nav-results', 'outline-family', 'outline-tokens', 'nav-work'])
      expect(s.querySelector(`[data-el~="${el}"]`), el).toBeTruthy()
  })
  it('a section\'s name opens its page and the mark moves with it', async () => {
    inWorkspace(`ds:${MINI}`)
    await waitFor(() => expect(strip()).toBeTruthy())
    expect(marked(strip())).toEqual(['Overview:page'])
    act(() => { fireEvent.click(strip().querySelector('[data-el~="nav-data"]')) })
    expect(shown()).toMatch(/^tasks:mini/)
    // Data opens its first page, Tasks: Tasks is the page in view, Data the section it is in (one mark bar), and
    // Data still says "you are here" rather than opening the same page again
    expect(marked(strip())).toEqual(['Data:location', 'Tasks:page'])
    expect(strip().querySelector('[data-el~="nav-data"]').hasAttribute('data-here')).toBe(true)
    act(() => { fireEvent.click(strip().querySelector('[data-el~="nav-work"]')) })
    expect(shown()).toMatch(/^ws:w-/)
    expect(marked(strip())).toEqual(['My work:page'])
  })
  it('on a page no workspace holds (Harnesses, My Workspaces) the sections leave', async () => {
    inWorkspace('harnesses')
    await waitFor(() => expect(document.querySelector('[data-el="workspace-tabs"]')).toBeTruthy())
    expect(strip()).toBeNull()
  })
  it('a phone keeps the sections as tabs under the workspace tab, with no sidebar', async () => {
    phone()
    inWorkspace(`an:${MINI}:outcomes`)
    await waitFor(() => expect(strip()).toBeTruthy())
    expect(document.querySelector('.rg-wsnav')).toBeNull()
    expect(strip().classList.contains('rg-strip-m')).toBe(true)
  })
})

describe('no workspace open', () => {
  it('an old address of a dataset page opens it with the dataset\'s sections and one quiet line', () => {
    renderRig(`#/rig/ds:${MINI}`)
    expect(strip()).toBeTruthy()
    expect(strip().querySelector('[data-el="nav-ws-canvas"]')).toBeNull()   // the canvas is a workspace's own
    const line = document.querySelector('[data-el="not-in-workspace"]')
    expect(line.textContent).toMatch(/^Not in a workspace/)
    expect(line.querySelector('[data-el="nav-save-workspace"]').textContent).toBe('Save as a workspace')
    expect(document.querySelector('#rig-doc-main h1')).toBeTruthy()
  })
  it('Save as a workspace keeps the page and puts the new workspace in focus', async () => {
    const data = rigFixture()
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    const fetchImpl = async (url, opts) => (String(url).includes('/workspaces') ? srv.fetch(url, opts) : { ok: false, status: 404, statusText: 'nf', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nf' }) })
    renderRig(`#/rig/tasks:${MINI}`, { data, fetchImpl })
    await act(async () => { fireEvent.click(document.querySelector('[data-el="nav-save-workspace"]')) })
    await waitFor(() => expect(parseHash(location.hash).w).toMatch(/^w-/))
    expect(shown()).toBe(`tasks:${MINI}`)
    expect(srv.docs.size).toBe(1)
    await waitFor(() => expect(strip()).toBeTruthy())
    expect(document.querySelector('[data-el="not-in-workspace"]')).toBeNull()
  })
  it('the bare address and #/rig/ open My Workspaces', () => {
    for (const h of ['#/rig/', '#/rig', '#rig']) {
      renderRig(h)
      expect(shown(), h).toBe('workspaces')
      resetRig()
    }
  })
  it('pages no workspace holds say nothing about one', () => {
    for (const spec of ['workspaces', 'harnesses', 'settings', 'new:load', 'guide:learn']) {
      renderRig(`#/rig/${spec}`)
      expect(document.querySelector('[data-el="not-in-workspace"]'), spec).toBeNull()
      resetRig()
    }
  })
})

describe('the Harnesses pages', () => {
  it('a Harnesses page has its own sidebar of every Harnesses page, the one in view marked', () => {
    renderRig('#/rig/blocks')
    const s = document.querySelector('[data-el="harness-pages"]')
    expect([...s.querySelectorAll('.rg-nav-it')].map((b) => b.getAttribute('aria-label'))).toEqual(
      ['One run', 'Experiments', 'Runner jobs', 'Sentinel', 'Minimal harness', 'Fixed harnesses', 'Build a harness', 'One prompt, six shells', 'Configuration file', 'Saved versions'])
    expect(marked(s)).toEqual(['Build a harness:page'])
    fireEvent.click(s.querySelector('[data-el~="nav-runner-jobs"]'))
    expect(shown()).toBe('harnesses:view:runs')
  })
  it('no other page has it', () => {
    renderRig(`#/rig/ds:${MINI}`)
    expect(document.querySelector('[data-el="harness-pages"]')).toBeNull()
  })
})

describe('a phone: the places fold into Menu', () => {
  it('draws Menu instead of the places, and Menu lists them with Help and the panels', () => {
    phone()
    renderRig('#/rig/harnesses:view:experiments')
    expect(bar().querySelector('nav[aria-label="Main"]')).toBeNull()
    fireEvent.click(bar().querySelector('[data-el="topbar-menu"]'))
    const sheet = document.querySelector('.rg-sheet')
    const rows = [...sheet.querySelectorAll('.it')].map((b) => b.textContent)
    for (const want of ['My Workspaces', 'New workspace', 'Harnesses', 'Experiments', 'Learn', 'Settings', 'Take the tour', 'Command palette…']) expect(rows, want).toContain(want)
  })
})
