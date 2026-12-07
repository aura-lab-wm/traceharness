// @vitest-environment jsdom
/* Which data a page reads is on the page, not only in the left list: every page of Data, Results and Analysis has the
   dataset badge in its header (the folder, and Recorded, Imported with its source, or Captured), and the workspace's
   name while one is in focus. The left list heads its groups with the same; without a workspace it offers Save as a
   workspace. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { parseHash } from './route'
import { resetWorkspaces } from './workspaces'
import { sourceWords } from './WorkspaceBadge'

afterEach(() => { resetWorkspaces(); resetRig() })
const badge = () => document.querySelector('#rig-doc-main [data-el="page-dataset-badge"]')

/** rigFixture with the dataset's source said by the server (backend/dataset_meta.py source_of). */
function sourced(kind, origin) {
  const f = rigFixture()
  f['/overview'] = { ...f['/overview'], results: f['/overview'].results.map((r) => (r.name === MINI ? { ...r, source_kind: kind, source_origin: origin } : r)) }
  return f
}

/** Just the workspace routes of backend/workspaces_api.py: create and open. */
function workspaceServer() {
  const docs = new Map()
  const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })
  return async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const body = opts.body ? JSON.parse(opts.body) : null
    if (u === '/workspaces' && (opts.method || 'GET') === 'POST') {
      const doc = { version: 1, id: 'w-00000000000a', name: 'Mini study', dir: body.dir, source: { kind: 'recorded', via: 'runner' }, revision: 1,
        state: { panes: [], focus: 0, args: {}, tab_state: [], pins: [], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {}, ...body.state } }
      docs.set(doc.id, doc)
      return reply(200, doc)
    }
    const m = /^\/workspaces\/(w-[0-9a-f]{12})(\/open)?$/.exec(u)
    if (m && docs.has(m[1])) return reply(200, docs.get(m[1]))
    if (u === '/workspaces') return reply(200, { workspaces: [...docs.values()] })
    return reply(404, { detail: `not served: ${u}` })
  }
}

describe('the dataset badge in the page header', () => {
  it.each([
    ['recorded', { via: 'runner' }, 'Recorded', 'recorded by the TraceHarness runner'],
    ['imported', { via: 'huggingface', dataset: 'nebius/SWE-agent-trajectories' }, 'Imported', 'imported from Hugging Face nebius/SWE-agent-trajectories'],
    ['imported', { via: 'file', adapter: 'swe-agent' }, 'Imported', 'imported from a file (swe-agent adapter)'],
    ['captured', { via: 'capture', agent: 'claude_code' }, 'Captured', 'captured from claude_code on this computer'],
  ])('a %s dataset says so, and where it came from', (kind, origin, word, from) => {
    renderRig(`#/rig/ds:${MINI}`, { data: sourced(kind, origin) })
    const b = badge()
    expect(b).toBeTruthy()
    expect(b.closest('header')).toBeTruthy()                       // in the page header, not only the left list
    expect(b.querySelector('.rg-dsb-id').textContent).toBe(MINI)
    expect(b.querySelector('.rg-dsb-how').textContent).toBe(word)
    expect(b.querySelector('[data-el="dataset-source"]').dataset.source).toBe(kind)
    expect(b.textContent).toContain(from)
  })
  it.each([`ds:${MINI}`, `tasks:${MINI}`, `field:${MINI}`, `an:${MINI}:family`, `an:${MINI}:delta`, `an:${MINI}:outcomes`, `an:${MINI}:tokens`, `an:${MINI}:judge`,
    `an:${MINI}:features`, `an:${MINI}:report`, `q:${MINI}`])('%s, a page of the workspace, has it', (spec) => {
    renderRig('#/rig/' + spec, { data: sourced('recorded', { via: 'runner' }) })
    expect(badge(), spec).toBeTruthy()
    expect(badge().textContent).toContain(MINI)
  })
  it.each(['harnesses', 'home', 'settings', 'guide:learn'])('%s, a shared page, has none', (spec) => {
    renderRig('#/rig/' + spec, { data: sourced('recorded', { via: 'runner' }) })
    expect(badge(), spec).toBeNull()
  })
  it.each([
    ['public', 'imported', { via: 'huggingface', dataset: 'nebius/SWE-agent-trajectories' }, 'Imported', 'Public'],
    ['mock', 'recorded', { via: 'runner', mock: true }, 'Recorded', 'Mock'],
    ['demo', 'captured', { via: 'capture', agent: 'claude_code' }, 'Captured', 'Demo'],
    ['recorded', 'recorded', { via: 'runner' }, 'Recorded', null],
  ])('a %s dataset: the page header and the dataset list say the same word (%s), its kind beside it', (kind, how, origin, word, note) => {
    const f = sourced(how, origin)
    f['/overview'] = { ...f['/overview'], results: f['/overview'].results.map((r) => (r.name === MINI ? { ...r, kind, display_name: 'A set' } : r)) }
    renderRig(`#/rig/ds:${MINI}`, { data: f })
    expect(badge().querySelector('.rg-dsb-how').textContent).toBe(word)
    expect((badge().querySelector('[data-el="dataset-kind-note"]') || {}).textContent || null).toBe(note)
    resetRig()
    renderRig('#/rig/home', { data: f })
    const row = [...document.querySelectorAll('[data-el="dataset-list"] tbody tr')].find((r) => r.getAttribute('data-row') === MINI)
    expect(row.querySelector('[data-el="dataset-kind"]').textContent).toBe(word)
    expect((row.querySelector('[data-el="dataset-kind-note"]') || {}).textContent || null).toBe(note)
  })
  it('says where from in plain words for every source', () => {
    expect(sourceWords('recorded', { mock: true })).toBe('the TraceHarness runner (mock agent)')
    expect(sourceWords('imported', { via: 'huggingface' })).toBe('Hugging Face')
    expect(sourceWords('captured', {})).toBe('sessions on this computer')
    expect(sourceWords(null, {})).toBeNull()
  })
})

describe('the workspace in focus', () => {
  it('Save as a workspace keeps the dataset as a workspace: the list and every page then name it', async () => {
    renderRig(`#/rig/q:${MINI}`, { data: sourced('recorded', { via: 'runner' }), fetchImpl: workspaceServer() })
    // without one, a quiet line says so, with the action in it; there is no My work (no canvas)
    expect(document.querySelector('[data-el="workspace-sections"] [data-el~="nav-ws-canvas"]')).toBeNull()
    expect(badge().querySelector('[data-el="page-workspace-name"]')).toBeNull()
    await act(async () => { fireEvent.click(document.querySelector('[data-el="nav-save-workspace"]')) })
    await waitFor(() => expect(parseHash(location.hash).w).toBe('w-00000000000a'))
    const tab = await waitFor(() => { const t = document.querySelector('[data-el="workspace-tab"]'); expect(t).toBeTruthy(); return t })
    expect(tab.querySelector('.rg-wst-n').textContent).toBe('Mini study')
    expect(document.querySelector('[data-el="nav-save-workspace"]')).toBeNull()
    // My work is the canvas, and the Overview says the workspace's name over its dataset
    expect(document.querySelector('[data-el="workspace-sections"] [data-el~="nav-ws-canvas"]')).toBeTruthy()
    act(() => { fireEvent.click(document.querySelector('[data-el="workspace-sections"] [data-el~="outline-overview"]')) })
    await waitFor(() => expect(badge()).toBeTruthy())
    expect(badge().querySelector('[data-el="page-workspace-name"]').textContent).toBe('Mini study')
  })
})

describe('a workspace named as its dataset', () => {
  it('says the name once above the title', async () => {
    const { workspaceServer: server } = await import('../../test/workspace-server')
    const f = sourced('recorded', { via: 'runner' })
    f['/overview'] = { ...f['/overview'], results: f['/overview'].results.map((r) => (r.name === MINI ? { ...r, display_name: 'Harness study' } : r)) }
    const srv = server({ [MINI]: { runs: 16 } })
    const w = srv.add(MINI, 'Harness study')
    renderRig(`#/rig/ds:${MINI}?w=${w.id}`, { data: f, fetchImpl: srv.fetch })
    await waitFor(() => expect(badge().querySelector('[data-el="page-workspace-name"]')).toBeTruthy())
    expect(badge().querySelector('[data-el="page-workspace-name"]').textContent).toBe('Harness study')
    expect(badge().textContent.split('Harness study').length - 1).toBe(1)
    expect(badge().querySelector('.rg-dsb-id').textContent).toBe(MINI)
  })
  it('a workspace with a name of its own still names the dataset', async () => {
    const { workspaceServer: server } = await import('../../test/workspace-server')
    const f = sourced('recorded', { via: 'runner' })
    f['/overview'] = { ...f['/overview'], results: f['/overview'].results.map((r) => (r.name === MINI ? { ...r, display_name: 'Harness study' } : r)) }
    const srv = server({ [MINI]: { runs: 16 } })
    const w = srv.add(MINI, 'My look at it')
    renderRig(`#/rig/ds:${MINI}?w=${w.id}`, { data: f, fetchImpl: srv.fetch })
    await waitFor(() => expect(badge().querySelector('[data-el="page-workspace-name"]')).toBeTruthy())
    expect(badge().querySelector('.rg-wsb-name').textContent).toBe('Harness study')
  })
})
