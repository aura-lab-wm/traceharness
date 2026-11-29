// @vitest-environment jsdom
/* Hugging Face preview: no promise beside a refusal, and the random sample loads the way the other row choices do,
   with the same Download / Load into workspace pair, then goes straight to naming. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { parseHash } from '../../route'
import { resetWorkspaces } from '../../workspaces'
import { handled, startedHere } from './hfJobs'

const HF = 'acme/tiny-traces'
const DIR = 'hf_acme_tiny_traces_sample'
const VIEWER = { adapter: 'messages', cluster: 'F1', title: 'OpenAI-style messages', kind: 'rows', lost: [], sample: { readable: true, steps: 5, tool_calls: 4, outcome_known: false } }
const INSPECT = {
  dataset: HF, url: `https://huggingface.co/datasets/${HF}`, revision: 'abc123def4567890', license: 'mit', redistributable: true,
  rows: { available: true, total: 1000, config: 'default', split: 'train', splits: ['train'], columns: [{ name: 'messages', type: 'list' }], first_rows: [] },
  files: { n_files: 1, total_bytes: 2_400_000, by_type: { '.json': { files: 1, bytes: 2_400_000 } }, unsafe_paths: 0 },
  detected: VIEWER, viewer: VIEWER, needs: [], default_name: 'hf_acme_tiny_traces', local: { downloaded: false, complete: false, folder: 'acme__tiny-traces' },
}
const REFUSED = { ...INSPECT, detected: null, refused: 'the files are not rows or session logs this console reads' }
const CATALOG = { refreshed: '2026-11-17', datasets: [{ id: HF, kind: 'trajectories', rows: 1000, license: 'mit', gated: false, summary: 'Tiny traces.' }] }
const IDLE = { status: 'idle', progress: null, error: null, result: null, source: '', history: [] }
const DONE = { ...IDLE, status: 'done', source: 'huggingface', result: { source: 'huggingface', results_dir: DIR, imported: 200, skipped: [{ offset: 7, reason: 'no assistant turn' }],
  provenance: { source: 'huggingface', dataset: HF, revision: 'abc123def4567890', config: 'default', split: 'train', offsets: [], seed: 0, n: 200, n_imported: 200, total_rows: 1000, license: 'mit', redistributable: true, fetched_at: '2026-11-17T10:00:00Z' } } }

function stub(inspect, statuses = [IDLE]) {
  const calls = []
  let k = 0
  const ok = (body) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body })
  const overview = () => { const o = rigFixture()['/overview']; return { ...o, results: [...o.results, { name: DIR, runs: 200, harnesses: ['h'], models: ['m'], tasks: ['t'], pass_rate: null, updated: '2026-11-17T10:00:00Z', source_kind: 'imported' }] } }
  const fetchImpl = vi.fn(async (url, o = {}) => {
    const u = String(url).replace(/^\/api/, '')
    calls.push({ u, method: (o.method || 'GET').toUpperCase(), body: o.body ? JSON.parse(o.body) : null })
    if (u.startsWith('/hf/inspect')) return ok(inspect)
    if (u === '/hf/import') return ok({ status: 'running', results_dir: DIR, source: 'huggingface' })
    if (u === '/import/status') { const s = calls.some((c) => c.u === '/hf/import') ? statuses[Math.min(k++, statuses.length - 1)] : IDLE; return ok(s) }
    if (u === '/hf/jobs') return ok({ jobs: [] })
    if (u === '/hf/downloads') return ok({ downloads: [] })
    if (u === '/hf/adapters') return ok({ adapters: [] })
    if (u === '/overview') return ok(overview())
    if (u.startsWith('/workspaces')) return ok({ workspaces: [] })
    return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nope' }) }
  })
  return { calls, fetchImpl }
}
const data = (inspect) => ({ ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: inspect, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] }, '/import/status': IDLE, '/hf/jobs': { jobs: [] } })
const spec = () => { const h = parseHash(location.hash); return h.panes[h.focus].tabs[h.panes[h.focus].active] }
async function preview(inspect, statuses) {
  const s = stub(inspect, statuses)
  renderRig('#/rig/new:import', { data: data(inspect), fetchImpl: s.fetchImpl })
  fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
  const pv = await waitFor(() => { const p = document.querySelector('[data-el="hf-preview"]'); expect(p).toBeTruthy(); return p })
  return { ...s, pv }
}
const rowsTo = (pv, name) => fireEvent.click(within(pv.querySelector('[data-el="hf-rows"]')).getByRole('button', { name }))

afterEach(() => { resetWorkspaces(); resetRig(); startedHere.clear(); handled.clear() })

describe('a preview the files cannot be read from', () => {
  it('makes no promise about the rows beside the refusal', async () => {
    const { pv } = await preview(REFUSED)
    expect(pv.querySelector('[data-el="hf-refused"]')).toBeTruthy()
    const acts = pv.querySelector('[data-el="hf-actions"]')
    for (const name of ['All rows', 'The first N']) {
      rowsTo(pv, name)
      expect(acts.textContent, name).not.toMatch(/no cap|Every row|in file order/)
      expect(acts.querySelector('[data-el="hf-rows-blocked"]'), name).toBeTruthy()
      expect(pv.querySelector('[data-el="hf-load"]').disabled).toBe(true)
    }
  })
  it('a readable one still says what All rows loads', async () => {
    const { pv } = await preview(INSPECT)
    expect(pv.querySelector('[data-el="hf-actions"]').textContent).toContain('Every row (1,000): there is no cap')
  })
})

describe('the random sample', () => {
  it('has the same Download and Load into workspace pair', async () => {
    const { pv } = await preview(INSPECT)
    rowsTo(pv, 'A random sample')
    const acts = pv.querySelector('[data-el="hf-actions"]')
    expect(within(acts).getByRole('button', { name: /^Download/ })).toBeTruthy()
    expect(within(acts).getByRole('button', { name: 'Load into workspace' })).toBeTruthy()
    expect(within(acts).queryByRole('button', { name: 'Import a sample' })).toBeNull()
  })
  it('Load into workspace reads the sample and goes straight to naming, saying what was sampled', async () => {
    const { pv, calls } = await preview(INSPECT, [{ ...IDLE, status: 'running', progress: [50, 200], source: 'huggingface' }, DONE])
    rowsTo(pv, 'A random sample')
    fireEvent.click(within(pv.querySelector('[data-el="hf-actions"]')).getByRole('button', { name: 'Load into workspace' }))
    await waitFor(() => expect(calls.some((c) => c.u === '/hf/import')).toBe(true))
    expect(calls.find((c) => c.u === '/hf/import').body).toEqual({ dataset: HF, n: 200, seed: 0, name: DIR })
    await waitFor(() => expect(spec()).toBe(`new:name:${DIR}:import`), { timeout: 8000 })
    const line = await waitFor(() => { const l = document.querySelector('[data-el="new-name-loaded"]'); expect(l, document.querySelector('[data-el="new-workspace"]')?.textContent).toBeTruthy(); return l })
    expect(line.textContent).toContain(`Loaded from ${HF}: 200 runs`)
    expect(line.textContent).toContain('a random sample of 200 of 1,000 rows, seed 0')
    expect(line.textContent).toContain('1 row skipped')
  }, 15000)
})
