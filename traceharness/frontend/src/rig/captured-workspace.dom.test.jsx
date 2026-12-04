// @vitest-environment jsdom
/* A workspace on the captured store reads like any dataset. The server answers `captured` only to a
   request that opts in, and lists it nowhere, so every page of such a workspace has to ask for its own
   row by name and send the opt-in on its reads; no list and no other dataset's read may carry it. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { optsIn } from '../api'
import { parseHash } from './route'
import { workspaceServer } from '../../test/workspace-server'
import { resetWorkspaces } from './workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })

const CAP = 'captured'
const PRIVATE = 'x-traceharness-private'
const namesCaptured = (u) => /(^|[/=,])captured(?=$|[/?&,])/i.test(u.replace(/^\/api/, ''))

/** The mini fixture moved to `captured`: its row is served only at /results/captured, its reads only with the opt-in. */
function server() {
  const fx = rigFixture()
  const routes = {}
  for (const [k, v] of Object.entries(fx)) {
    if (k === '/overview') routes[k] = { ...v, results: v.results.filter((r) => r.name !== MINI) }
    else if (k.includes(`/${MINI}`)) routes[k.replace(`/${MINI}`, `/${CAP}`)] = v
    else routes[k] = v
  }
  const row = fx['/overview'].results.find((r) => r.name === MINI)
  routes[`/results/${CAP}`] = { ...row, name: CAP, source_kind: 'captured', source_origin: { agent: 'claude_code' } }
  const calls = []
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const opted = !!(opts.headers && opts.headers[PRIVATE] === '1')
    calls.push({ u, opted })
    const body = namesCaptured(u) && !opted ? undefined : routes[u]
    if (body === undefined) return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'Not Found' }) }
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body }
  })
  return { fetchImpl, calls }
}

// a read the fixture has no answer for still says it did not load; what may never show is that the dataset is gone
const MISSING = [/There is no dataset/, /Nothing in the loaded data answers/, /not on this computer any more/]

describe('a workspace on the captured store', () => {
  const PAGES = ['ds', 'tasks', 'field', 'an::family', 'an::outcomes', 'an::tokens', 'an::judge', 'an::features', 'an::report', 'q']
  for (const p of PAGES) {
    const spec = p.includes('::') ? p.replace('::', `:${CAP}:`) : `${p}:${CAP}`
    it(`${spec} finds its dataset and opts in on its reads only`, async () => {
      const srv = server()
      const { container } = renderRig(`#/rig/${spec}?c=${CAP}`, { data: {}, fetchImpl: srv.fetchImpl })
      await waitFor(() => expect(srv.calls.some((c) => c.u === `/results/${CAP}`)).toBe(true))
      await waitFor(() => expect(container.querySelector('.rg-doc')).toBeTruthy())
      await new Promise((r) => setTimeout(r, 50))
      const text = container.querySelector('.rg-doc').textContent
      for (const rx of MISSING) expect(text).not.toMatch(rx)
      for (const c of srv.calls) {
        if (namesCaptured(c.u)) expect(c, `${c.u} names the private store`).toMatchObject({ opted: true })
        else if (!/^\/(capture|workspaces)\//.test(c.u)) expect(c, `${c.u} is not about the private store`).toMatchObject({ opted: false })
      }
    })
  }
  it('Data › Runs counts the captured runs and Tokens reads them with the opt-in', async () => {
    const srv = server()
    const runs = renderRig(`#/rig/field:${CAP}?c=${CAP}`, { data: {}, fetchImpl: srv.fetchImpl })
    await waitFor(() => expect(runs.container.querySelector('.rg-doc').textContent).toMatch(/16 runs/))
    resetRig()
    const tok = server()
    renderRig(`#/rig/an:${CAP}:tokens?c=${CAP}`, { data: {}, fetchImpl: tok.fetchImpl })
    await waitFor(() => expect(tok.calls.some((c) => c.u.startsWith(`/results/${CAP}/tokens`))).toBe(true))
    expect(tok.calls.filter((c) => c.u.startsWith(`/results/${CAP}/tokens`)).every((c) => c.opted)).toBe(true)
  })
  it('the condition in focus stays on the captured store, and the workspace strip leads to its pages', async () => {
    const srv = server()
    const wsrv = workspaceServer({ [CAP]: { runs: 16 } })
    const w = wsrv.add(CAP, 'My sessions')
    const fetchImpl = (url, opts) => (String(url).includes('/workspaces') ? wsrv.fetch(url, opts) : srv.fetchImpl(url, opts))
    // the dataset in focus last time was another one
    const { container } = renderRig(`#/rig/field:${CAP}?c=${CAP}&w=${w.id}`, { data: {}, fetchImpl, storage: { 'rig.dataset': 'mock_ctl' } })
    await waitFor(() => expect(container.querySelector('.rg-doc').textContent).toMatch(/16 runs/))
    await waitFor(() => expect(container.querySelector('[data-el~="outline-tasks"]')).toBeTruthy())
    fireEvent.click(container.querySelector('[data-el~="outline-tasks"]'))
    await waitFor(() => { const h = parseHash(location.hash); expect(h.panes[h.focus].tabs[h.panes[h.focus].active]).toMatch(new RegExp(`^tasks:${CAP}(:|$)`)) })
    expect(srv.calls.some((c) => c.u.includes('/results/mock_ctl/'))).toBe(false)
  })
})

describe('optsIn: the one place that decides', () => {
  it('opts in for a read that names the private store, a workspace by id and the capture routes', () => {
    for (const path of ['/results/captured', '/results/captured/tokens?model=x', '/outcomes/captured', '/repeats/captured?harness=h',
      '/harness/versions?dir=captured', '/results/Captured/runs', '/capture/status', '/workspaces/w-0123456789ab', '/workspaces/w-0123456789ab/open']) {
      expect(optsIn(path), path).toBe(true)
    }
    expect(optsIn('/workspaces', { method: 'POST', body: { dir: CAP } })).toBe(true)
  })
  it('never for a list or another dataset', () => {
    for (const path of ['/overview', '/results', '/workspaces', '/workspaces/trash', '/results/mini/runs', '/results/captured_claude_code/runs',
      '/results/mini/query?pattern=captured', '/jobs', '/paused']) {
      expect(optsIn(path), path).toBe(false)
    }
    expect(optsIn('/workspaces', { method: 'POST', body: { dir: 'mini' } })).toBe(false)
  })
})
