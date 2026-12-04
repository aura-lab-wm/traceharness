// @vitest-environment jsdom
/* "You are here": a control that would open the page in view is inert and says so;
   a link to a page already open focuses its tab; one pane's own selections never rewrite the other pane. Every case
   counts the tabs and the history entries, so a duplicate tab or a history entry that changes nothing fails. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../test/workspace-server'
import { resetWorkspaces } from './workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })
const tabsOf = () => decodeURIComponent(location.hash.replace(/^#\/rig\//, '').split('?')[0]).split('|').map((p) => p.split('+').map((t) => t.replace(/^!/, '')))
const nTabs = () => tabsOf().flat().length
const doc = () => document.getElementById('rig-doc-main')
const tick = (ms = 30) => act(() => new Promise((r) => setTimeout(r, ms)))
const nav = () => within(screen.getByRole('navigation', { name: 'Workspace sections' }))
/** Render `spec` inside a workspace on `dir`, once its sections are drawn. */
async function inWorkspace(spec, dir = 'mini', opts = {}) {
  const srv = workspaceServer({ [dir]: { runs: 2 } })
  const w = srv.add(dir, 'Study')
  renderRig(`#/rig/${spec}${spec.includes('?') ? '&' : '?'}w=${w.id}`, { ...opts, fetchImpl: workspaceFetch(srv) })
  await screen.findByRole('navigation', { name: 'Workspace sections' })
  return w
}
const ID = (i) => '20260101-000000-' + (0xa00000 + i).toString(16)
const ledger = () => ({ spans: [
  { seq: 0, span: 'invoke_agent', status: 'start' },
  { seq: 1, span: 'chat', step: 0, tool_calls: [{ name: 'bash', arguments: { command: 'ls' } }] },
  { seq: 2, span: 'execute_tool', 'gen_ai.tool.name': 'bash', status: 'ok' },
  { seq: 3, span: 'chat', step: 1, tool_calls: [{ name: 'bash', arguments: { command: 'pytest' } }] },
  { seq: 4, span: 'execute_tool', 'gen_ai.tool.name': 'bash', status: 'ok' },
  { seq: 5, span: 'chat', step: 2, tool_calls: [] },
  { seq: 6, span: 'grade', visible: true, hidden: true, strong: true },
], summary: {} })
const withLedgers = (ids) => { const d = rigFixture(); for (const i of ids) d['/results/mini/runs/' + ID(i)] = ledger(); return d }

describe('the workspace sections', () => {
  it('the row of the page in view is inert and says "You are here"; it never remounts the page', async () => {
    await inWorkspace('ds:mock_ctl', 'mock_ctl')
    await tick()
    const det = document.querySelector('[data-el="overview-provenance"]')
    doc().scrollTop = 300
    const row = nav().getByRole('button', { name: 'Overview' })
    expect(row.getAttribute('aria-current')).toBe('page')
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.getAttribute('data-hint')).toBe('Overview · you are here')
    const n0 = history.length
    act(() => { fireEvent.click(row) })
    await tick()
    expect(document.querySelector('[data-el="overview-provenance"]')).toBe(det)   // the same node: not drawn again
    expect(doc().scrollTop).toBe(300)
    expect(history.length).toBe(n0)
  })
  it('any way of asking for the page in view (here ⌘K › Datasets, which went to the load door) changes nothing but closing the palette', async () => {
    renderRig('#/rig/new:load?sel=cell:x:y')
    await tick()
    doc().scrollTop = 210
    act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }) })
    const n0 = history.length
    const input = screen.getByRole('combobox', { name: /Search datasets/ })
    fireEvent.change(input, { target: { value: 'Datasets' } })
    act(() => { fireEvent.keyDown(input, { key: 'Enter' }) })
    await tick()
    expect(location.hash).toBe('#/rig/new:load?sel=cell:x:y')
    expect(history.length).toBe(n0)
    expect(doc().scrollTop).toBe(210)
  })
  it('asking again for the page in view never moves to an older copy of it in another tab', async () => {
    renderRig('#/rig/ds:mini+!ds:mini:alpha-1:baseline')
    await tick()
    act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }) })
    const input = screen.getByRole('combobox', { name: /Search datasets/ })
    fireEvent.change(input, { target: { value: 'Overview' } })
    act(() => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(document.querySelector('.rg-doc').dataset.spec).toBe('ds:mini:alpha-1:baseline')
  })
  it('Model × harness on a Model × harness page with its own selection adds no history entry', async () => {
    await inWorkspace('an:mini:family:alpha-1:baseline:mf.acme/alpha-1')
    await tick()
    const h0 = location.hash, n0 = history.length
    act(() => { fireEvent.click(nav().getByRole('button', { name: 'Model × harness' })) })
    expect(location.hash).toBe(h0)
    expect(history.length).toBe(n0)
  })
  it('a row that only holds the page (Runs, on a run) is marked as the location and still opens its own page', async () => {
    await inWorkspace('run:' + ID(0))
    await tick()
    const runs = nav().getByRole('button', { name: 'Runs' })
    expect(runs.getAttribute('aria-current')).toBe('location')
    expect(runs.getAttribute('aria-disabled')).toBeNull()
    act(() => { fireEvent.click(runs) })
    expect(tabsOf()[0][0]).toMatch(/^field:mini/)
  })
  it('Ctrl/⌘-click on the inert row still opens the page to the side', async () => {
    await inWorkspace('ds:mock_ctl', 'mock_ctl')
    await tick()
    fireEvent.click(nav().getByRole('button', { name: 'Overview' }), { metaKey: true })
    expect(tabsOf()).toHaveLength(2)
  })
})

describe('the phone "Go to" sheet', () => {
  it('the page you are on is inert and marked; another row replaces the page instead of adding a tab', async () => {
    const w = await inWorkspace('ds:mock_ctl?sheet=tabs', 'mock_ctl')
    await tick()
    const sheet = document.querySelector('.rg-sheet')
    const row = (t) => [...sheet.querySelectorAll('button.it')].find((b) => b.textContent === t)
    expect(row('Overview').getAttribute('aria-current')).toBe('page')
    act(() => { fireEvent.click(row('Overview')) })
    expect(tabsOf()).toEqual([['ds:mock_ctl']])
    act(() => { history.replaceState(null, '', `#/rig/ds:mock_ctl?sheet=tabs&w=${w.id}`); window.dispatchEvent(new PopStateEvent('popstate')) })
    act(() => { fireEvent.click([...document.querySelector('.rg-sheet').querySelectorAll('button.it')].find((b) => b.textContent === 'Tasks')) })
    expect(nTabs()).toBe(1)
    expect(tabsOf()[0][0]).toMatch(/^tasks:mock_ctl/)
  })
})

describe('a link to a page already open', () => {
  it('the run-id crumb with a step open shows the run in the same tab, never a second run tab', async () => {
    renderRig('#/rig/run:' + ID(0) + ':s2', { data: withLedgers([0]) })
    await tick()
    const crumb = [...document.querySelectorAll('[data-el="breadcrumb"] button')].find((b) => b.textContent === ID(0))
    expect(crumb).toBeTruthy()
    crumb.focus()
    act(() => { fireEvent.click(crumb) })
    expect(tabsOf()).toEqual([['run:' + ID(0)]])
    // the crumb goes away with the step it named: the focus lands on the document, not the window
    expect(document.activeElement).toBe(doc())
  })
  it('Event log "open run" on a step of that run adds no tab', async () => {
    renderRig('#/rig/run:' + ID(0) + ':s2?dock=log', { data: withLedgers([0]) })
    await tick()
    act(() => { fireEvent.click(within(document.querySelector('[data-el="event-log"]')).getByRole('button', { name: 'open run' })) })
    expect(nTabs()).toBe(1)
  })
  it('a bare dataset link focuses the open tab of that dataset, whatever its condition', async () => {
    renderRig('#/rig/ds:mini:beta-2:terse+!home')
    await tick()
    const tr = document.querySelector('tr[data-row="mini"]')
    act(() => { fireEvent.click(tr.querySelector('td:nth-child(3)')) })
    expect(tabsOf()).toEqual([['ds:mini:beta-2:terse', 'new:load']])
    expect(document.querySelector('.rg-doc').dataset.spec).toBe('ds:mini:beta-2:terse')
  })
  it('with two tabs of one run, a link inside the one in view stays in that tab', async () => {
    renderRig('#/rig/run:' + ID(0) + ':s1+!run:' + ID(0) + ':s2', { data: withLedgers([0]) })
    await tick()
    const crumb = [...document.querySelectorAll('[data-el="breadcrumb"] button')].find((b) => b.textContent === ID(0))
    act(() => { fireEvent.click(crumb) })
    expect(tabsOf()).toEqual([['run:' + ID(0) + ':s1', 'run:' + ID(0)]])
    expect(document.querySelector('.rg-doc').dataset.spec).toBe('run:' + ID(0))
  })
  it('the "Run" step of the evidence chain on that run is inert ("you are here")', async () => {
    renderRig('#/rig/run:' + ID(0) + ':s2~q:mini:outcomes')
    await tick()
    const cur = document.querySelector('[data-el="evidence-chain"] [aria-current="step"]')
    expect(cur.textContent).toMatch(/Run/)
    expect(cur.getAttribute('aria-disabled')).toBe('true')
    const n0 = history.length
    act(() => { fireEvent.click(cur) })
    expect(nTabs()).toBe(1)
    expect(history.length).toBe(n0)
  })
})

describe('the question evidence chain', () => {
  it('the current step does nothing; the Figure step jumps to the figure in this page, no new page and no scroll reset', async () => {
    renderRig('#/rig/q:mini:outcomes')
    await tick()
    const log = []
    let v = 500
    Object.defineProperty(doc(), 'scrollTop', { configurable: true, get: () => v, set: (x) => { v = x; log.push('top=' + x) } })
    const orig = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function () { log.push('figure') }
    try {
      const h0 = location.hash
      act(() => { fireEvent.click(document.querySelector('[data-el="evidence-chain"] [aria-current="step"]')) })
      await tick()
      expect(location.hash).toBe(h0)
      expect(log).toEqual([])
      act(() => { fireEvent.click([...document.querySelectorAll('[data-el="evidence-chain"] button')].find((b) => /Figure/.test(b.textContent))) })
      await tick(80)
      expect(log[log.length - 1]).toBe('figure')
      expect(log).not.toContain('top=0')                // the page is not replaced, so the shell never resets its scroll
    } finally { Element.prototype.scrollIntoView = orig }
  })
})

describe('split view', () => {
  it('a sort in one pane does not sort the same page in the other pane', async () => {
    renderRig('#/rig/new:load|new:load')
    await tick()
    const panes = document.querySelectorAll('.rg-pane')
    const sorted = (p) => p.querySelector('thead th[aria-sort="descending"]').textContent
    act(() => { fireEvent.click(within(panes[0]).getAllByRole('button', { name: /^Runs/ })[0]) })
    await tick()
    expect(sorted(panes[0])).toBe('Runs')
    expect(sorted(panes[1])).toBe('Updated')
    // the sort is in the address of its own pane only
    expect([...document.querySelectorAll('.rg-doc')].map((d) => d.dataset.spec)).toEqual(['new:load:sort.runs', 'new:load'])
  })
  it('a press in the unfocused pane focuses it first, even where a click does not focus a button (Safari)', async () => {
    renderRig('#/rig/an:mini:family:alpha-1:baseline|ds:mini?f=1')
    await tick()
    const cell = document.querySelector('[data-pane="0"] [data-el="family-cell"][data-model="acme/beta-2"][data-harness="terse"]')
    act(() => { fireEvent.pointerDown(cell); fireEvent.click(cell) })
    expect(location.hash).not.toContain('f=1')
    expect(document.querySelector('[data-pane="0"]').className).toContain('focus')
    expect(location.hash).toContain('sel=')
  })
})

describe('the status popover and the Change menu', () => {
  it('Dataset opens the condition in focus in place; on that page it says "you are here"', async () => {
    renderRig('#/rig/tasks:mini:beta-2:terse', { storage: { 'hs.studentLab': 'on' } })
    await tick()
    act(() => { fireEvent.click(document.querySelector('[data-el="runtime-status"]')) })
    act(() => { fireEvent.click([...document.querySelectorAll('.rg-pop-row')].find((b) => /Dataset/.test(b.textContent))) })
    expect(tabsOf()).toEqual([['ds:mini:beta-2:terse']])
    act(() => { fireEvent.click(document.querySelector('[data-el="runtime-status"]')) })
    const here = [...document.querySelectorAll('.rg-pop-row')].find((b) => /Dataset/.test(b.textContent))
    expect(here.getAttribute('aria-current')).toBe('page')
    expect(here.textContent).toContain('you are here')
  })
  it('the model already in focus is inert: no history entry, no c= written, nothing reopens', async () => {
    renderRig('#/rig/ds:mini:alpha-1:baseline')
    await tick()
    const h0 = location.hash, n0 = history.length
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Change model, harness or oracle' })) })
    const opt = screen.getByRole('button', { name: 'acme/alpha-1' })
    expect(opt.getAttribute('aria-pressed')).toBe('true')
    expect(opt.getAttribute('aria-disabled')).toBe('true')
    act(() => { fireEvent.click(opt) })
    expect(location.hash).toBe(h0)
    expect(history.length).toBe(n0)
  })
})

describe('Help and the frame', () => {
  it('Help › Ask Buddy opens Buddy and never closes it', async () => {
    renderRig('#/rig/home?dock=buddy')
    await tick()
    act(() => { fireEvent.click(screen.getAllByRole('button', { name: 'Help' })[0]) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Ask Buddy' })) })
    expect(location.hash).toContain('dock=buddy')
  })
  it('Settings in the top bar, on Settings, says "you are here" and does nothing', async () => {
    renderRig('#/rig/settings')
    await tick()
    const it2 = document.querySelector('[data-el="topbar"] [data-el="nav-settings"]')
    expect(it2.getAttribute('aria-disabled')).toBe('true')
    expect(it2.getAttribute('data-hint')).toBe('Settings · you are here')
    const n0 = history.length
    act(() => { fireEvent.click(it2) })
    expect(history.length).toBe(n0)
  })
})
