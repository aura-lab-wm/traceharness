// @vitest-environment jsdom
/* A table in an unfamiliar shape: say which column holds the steps (and the task, run and outcome), the preview is
   read again with that map, and the load and the random sample send it to the server. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { resetWorkspaces } from '../../workspaces'
import { handled, startedHere } from './hfJobs'
import { inspectPath } from '../../../hf-api'

const HF = 'acme/odd-table'
const COLS = [{ name: 'id', type: 'string' }, { name: 'chat', type: 'list' }, { name: 'is_correct', type: 'bool' }]
const BASE = {
  dataset: HF, url: `https://huggingface.co/datasets/${HF}`, revision: 'abc123', license: 'mit', redistributable: true,
  rows: { available: true, total: 40, config: 'default', split: 'train', splits: ['train'], columns: COLS, first_rows: [] },
  files: { n_files: 1, total_bytes: 3000, by_type: { '.jsonl': { files: 1, bytes: 3000 } }, unsafe_paths: 0 },
  detected: null, refused: 'no row format names these columns', needs: [], default_name: 'hf_acme_odd_table',
  local: { downloaded: true, complete: true, folder: 'acme__odd-table' },
}
const MAPPED = { ...BASE, refused: undefined, columns: { steps: 'chat', outcome: 'is_correct' },
  detected: { adapter: 'messages', cluster: 'F1', title: 'OpenAI-style messages', kind: 'rows', lost: [], sample: { readable: true, steps: 4, tool_calls: 1, outcome_known: true } } }
const MAP = { steps: 'chat', outcome: 'is_correct' }
const ok = (body) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body })

function stub() {
  const calls = []
  const fetchImpl = vi.fn(async (url, o = {}) => {
    const u = String(url).replace(/^\/api/, '')
    calls.push({ u, method: (o.method || 'GET').toUpperCase(), body: o.body ? JSON.parse(o.body) : null })
    if (u.startsWith('/hf/inspect')) return ok(u.includes('columns=') ? MAPPED : BASE)
    if (u === '/hf/load') return ok({ id: 'aaaaaaaaaaaa', kind: 'load', dataset: HF, status: 'running' })
    if (u === '/hf/import') return ok({ status: 'running', results_dir: 'hf_acme_odd_table_sample', source: 'huggingface' })
    if (u === '/import/status') return ok({ status: 'idle', progress: null, error: null, result: null, source: '', history: [] })
    if (u.startsWith('/hf/latest')) return ok({ total: 1, matched: { tag: 0, name: 1 }, refreshed_at: '', datasets: [{ id: HF, modified: '2026-12-01', tagged: false }] })
    if (u === '/hf/catalog') return ok({ refreshed: '2026-11-17', datasets: [] })
    if (u === '/hf/downloads') return ok({ downloads: [] })
    if (u === '/hf/adapters') return ok({ adapters: [] })
    if (u === '/hf/jobs') return ok({ jobs: [] })
    if (u.startsWith('/workspaces')) return ok({ workspaces: [] })
    if (u === '/overview') return ok(rigFixture()['/overview'])
    return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nope' }) }
  })
  return { calls, fetchImpl }
}
async function openPreview() {
  const s = stub()
  renderRig('#/rig/new:hf', { data: rigFixture(), fetchImpl: s.fetchImpl })
  fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-latest-pick"]'); expect(b).toBeTruthy(); return b }))
  await waitFor(() => expect(document.querySelector('[data-el="hf-colmap"]')).toBeTruthy())
  return s
}
const pick = (role, col) => fireEvent.change(document.querySelector(`[data-el="hf-col-${role}"]`), { target: { value: col } })

afterEach(() => { resetWorkspaces(); resetRig(); startedHere.clear(); handled.clear() })

describe('the inspect address', () => {
  it('carries the map only once the steps column is named', () => {
    expect(inspectPath(HF, {})).toBe('/hf/inspect?dataset=acme%2Fodd-table')
    expect(inspectPath(HF, { outcome: 'is_correct' })).toBe('/hf/inspect?dataset=acme%2Fodd-table')
    expect(inspectPath(HF, MAP)).toBe('/hf/inspect?dataset=acme%2Fodd-table&columns=' + encodeURIComponent(JSON.stringify(MAP)))
  })
})

describe('mapping the columns', () => {
  it('opens by itself when nothing reads the table, offers its own columns, and reads the preview again with the map', async () => {
    const s = await openPreview()
    const map = document.querySelector('[data-el="hf-colmap"]')
    expect(map.open).toBe(true)
    expect([...map.querySelectorAll('[data-el="hf-col-steps"] option')].map((o) => o.value)).toEqual(['', 'id', 'chat', 'is_correct'])
    expect(document.querySelector('[data-el="hf-load"]').disabled).toBe(true)
    pick('outcome', 'is_correct')
    expect(s.calls.some((c) => c.u.includes('columns='))).toBe(false)          // no map is sent before the steps column
    pick('steps', 'chat')
    await waitFor(() => expect(document.querySelector('[data-el="hf-detected"]')).toBeTruthy())
    const sent = s.calls.filter((c) => c.u.includes('columns=')).map((c) => JSON.parse(new URL('http://x' + c.u).searchParams.get('columns')))
    expect(sent).toContainEqual(MAP)
    expect(document.querySelector('[data-el="hf-colmap-on"]').textContent).toMatch(/Read with outcome = is_correct, steps = chat|Read with steps = chat, outcome = is_correct/)
  })
  it('the load sends the map', async () => {
    const s = await openPreview()
    pick('steps', 'chat'); pick('outcome', 'is_correct')
    const load = await waitFor(() => { const b = document.querySelector('[data-el="hf-load"]'); expect(b.disabled).toBe(false); return b })
    fireEvent.click(load)
    await waitFor(() => expect(s.calls.some((c) => c.u === '/hf/load')).toBe(true))
    expect(s.calls.find((c) => c.u === '/hf/load').body).toEqual({ dataset: HF, name: 'hf_acme_odd_table', columns: MAP })
  })
  it('the random sample sends the map too, and Clear the map reads it as it is again', async () => {
    const s = await openPreview()
    pick('steps', 'chat'); pick('outcome', 'is_correct')
    await waitFor(() => expect(document.querySelector('[data-el="hf-detected"]')).toBeTruthy())
    fireEvent.click(within(document.querySelector('[data-el="hf-rows"]')).getByRole('button', { name: 'A random sample' }))
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el~="hf-import-start"]'); expect(b).toBeTruthy(); return b }))
    await waitFor(() => expect(s.calls.some((c) => c.u === '/hf/import')).toBe(true))
    expect(s.calls.find((c) => c.u === '/hf/import').body).toMatchObject({ dataset: HF, columns: MAP })
    fireEvent.click(within(document.querySelector('[data-el="hf-colmap-on"]')).getByRole('button', { name: 'Clear the map' }))
    await waitFor(() => expect(document.querySelector('[data-el="hf-refused"]')).toBeTruthy())
  })
})
