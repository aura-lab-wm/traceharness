// @vitest-environment jsdom
/* The Hugging Face panel in the local console, now the import door of New workspace (the old Public sample
   address leads there): catalog rows (Suggested), a preview (cells as text), the random-sample import form, its
   progress and the provenance after it. fetch is a stub that answers exact paths and records every call. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../test/rig-testing'

/* a number box takes what was typed when it is left (NumberField): type, then leave the box */
const typeNumber = (node, value) => { fireEvent.change(node, { target: { value } }); fireEvent.blur(node) }


afterEach(resetRig)

const CAT = {
  schema: 1, refreshed: '2026-11-16',
  datasets: [
    { id: 'nebius/SWE-agent-trajectories', kind: 'trajectories', title: 'SWE-agent trajectories', summary: 'Recorded SWE-agent runs.', rows: 80036, license: 'cc-by-4.0', gated: false },
    { id: 'SALT-NLP/SWE-chat', kind: 'trajectories', title: 'SWE-chat', summary: 'Chats.', rows: 6000, license: null, gated: true },
    { id: 'SWE-bench/SWE-smith-trajectories', kind: 'trajectories', title: 'SWE-smith trajectories', summary: 'Recorded runs.', rows: 24100, license: 'mit', gated: false, hf_adapter: 'messages', hf_import: { config: 'default', split: 'tool' } },
    { id: 'acme/no-license', kind: 'trajectories', title: 'No license', summary: 'No license stated.', rows: null, license: null, gated: false },
    { id: 'princeton-nlp/SWE-bench_Verified', kind: 'benchmark', title: 'SWE-bench Verified', summary: 'Tasks.', rows: 500, license: 'mit', gated: false },
  ],
}
const EVIL = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>'
const PREVIEW = {
  dataset: 'nebius/SWE-agent-trajectories', url: 'https://huggingface.co/datasets/nebius/SWE-agent-trajectories', revision: 'a'.repeat(40), license: 'cc-by-4.0', redistributable: true,
  rows: { available: true, total: 80036, config: 'default', split: 'train', splits: ['train'],
    columns: [{ name: 'instance_id', type: 'string' }, { name: 'trajectory', type: 'string' }],
    first_rows: [{ instance_id: 'a__b-1', trajectory: EVIL }] },
  files: { n_files: 1, total_bytes: 1, by_type: {} }, detected: { adapter: 'swe_agent', cluster: 'F5', title: 'SWE-agent', kind: 'rows', lost: [], sample: null },
  needs: [], default_name: 'hf_nebius_SWE_agent_trajectories', local: { downloaded: false, complete: false, folder: 'nebius__SWE-agent-trajectories' },
}
/** The preview of a picked dataset, then "Rows to use › A random sample": the import form of the old panel. */
const sampler = async (container, id) => {
  fireEvent.click(within(el(container, 'hf-suggested')).getByRole('button', { name: new RegExp(`^${id}`) }))
  await waitFor(() => expect(el(container, 'hf-preview')).not.toBeNull())
  fireEvent.click(within(el(container, 'hf-rows')).getByRole('button', { name: 'A random sample' }))
  return waitFor(() => { const x = el(container, 'hf-import'); expect(x).not.toBeNull(); return x })
}
const PROV = { source: 'huggingface', dataset: 'nebius/SWE-agent-trajectories', revision: 'b'.repeat(40), config: 'default', split: 'train', offsets: [1, 2, 3], seed: 4, n: 3, n_imported: 3, total_rows: 80036, license: 'cc-by-4.0', redistributable: true, fetched_at: '2026-11-17T10:00:00Z', skipped: [] }
const IDLE = { status: 'idle', progress: null, error: null, result: null, source: '', history: [] }
const el = (c, id) => c.querySelector(`[data-el~="${id}"]`)

function stub(statuses) {
  const calls = []
  let k = 0
  const impl = vi.fn(async (url, opts = {}) => {
    const u = String(url)
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined })
    const ok = (body) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body })
    if (u.startsWith('/api/hf/inspect')) return ok({ ...PREVIEW, dataset: decodeURIComponent(u.split('dataset=')[1]) })
    if (u === '/api/hf/import') return ok({ status: 'running', results_dir: 'hf_nebius_SWE_agent_trajectories', source: 'huggingface' })
    if (u === '/api/overview') return ok(rigFixture()['/overview'])      // a finished import refreshes the dataset list
    if (u === '/api/import/status') return ok(statuses[Math.min(k++, statuses.length - 1)])
    return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nope' }) }
  })
  return { calls, fetchImpl: impl }
}
const data = () => ({ ...rigFixture(), '/hf/catalog': CAT, '/import/status': IDLE, '/import/sources': { sources: [] }, '/real/status': IDLE })

describe('Hugging Face panel (local)', () => {
  it('lists only the trajectory datasets: id, rows, license or "license not stated", gated', () => {
    const { container } = renderRig('#/rig/sources:sample', { data: data() })
    const box = el(container, 'hf-suggested')
    const rows = [...box.querySelectorAll('[data-el~="hf-suggested-pick"]')]
    expect(rows.map((r) => r.getAttribute('data-id'))).toEqual(['nebius/SWE-agent-trajectories', 'SALT-NLP/SWE-chat', 'SWE-bench/SWE-smith-trajectories', 'acme/no-license'])
    expect(rows[0].textContent).toContain('80,036')
    expect(rows[0].textContent).toContain('cc-by-4.0')
    expect(rows[1].textContent).toContain('license not stated')
    expect(rows[1].textContent).toContain('gated')
    expect(rows[3].textContent).toContain('license not stated')
    expect(box.textContent).not.toContain('SWE-bench_Verified')
    expect(rows[1].disabled).toBe(true)                                   // a gated one cannot be previewed
  })

  it('marks the datasets the console can import and sends their default split', async () => {
    const { calls, fetchImpl } = stub([IDLE])
    const { container } = renderRig('#/rig/sources:sample', { data: data(), fetchImpl })
    const rows = [...el(container, 'hf-suggested').querySelectorAll('[data-el~="hf-suggested-pick"]')]
    const marks = rows.map((r) => r.querySelector('[data-el~="hf-importable"]'))
    expect(marks.map((m) => m !== null)).toEqual([false, false, true, false])
    expect(marks[2].textContent).toContain('importable')
    const form = await sampler(container, 'SWE-bench/SWE-smith-trajectories')
    expect(el(form, 'hf-default-split').textContent).toContain('default / tool')
    fireEvent.click(el(form, 'hf-import-start'))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/hf/import')).toBe(true))
    expect(calls.find((c) => c.url === '/api/hf/import').body).toEqual({ dataset: 'SWE-bench/SWE-smith-trajectories', config: 'default', split: 'tool', n: 200, seed: 0, name: 'hf_SWE_bench_SWE_smith_trajectories_sample' })
  })

  it('previews a dataset: columns and first rows, a cell with markup shown as text and never run', async () => {
    const { calls, fetchImpl } = stub([IDLE])
    const { container } = renderRig('#/rig/sources:sample', { data: data(), fetchImpl })
    fireEvent.click(within(el(container, 'hf-suggested')).getByRole('button', { name: /^nebius\/SWE-agent-trajectories/ }))
    const prev = await waitFor(() => { const x = el(container, 'hf-preview'); expect(x).not.toBeNull(); return x })
    expect(calls.some((c) => c.url === '/api/hf/inspect?dataset=nebius%2FSWE-agent-trajectories')).toBe(true)
    expect([...el(prev, 'hf-columns').querySelectorAll('[data-col]')].map((t) => t.getAttribute('data-col'))).toEqual(['instance_id', 'trajectory'])
    const cell = el(prev, 'hf-first-rows').querySelector('tbody td[data-l="trajectory"]')
    expect(cell.textContent).toBe(EVIL)
    expect(cell.querySelector('img,script')).toBeNull()
    expect(prev.querySelector('img,script')).toBeNull()
    expect(window.__pwned).toBeUndefined()
    expect(prev.textContent).toContain('cc-by-4.0')
  })

  it('imports a sample, follows its progress and shows the provenance afterwards', async () => {
    const { calls, fetchImpl } = stub([
      { ...IDLE, status: 'running', progress: [1, 3], source: 'huggingface' },
      { ...IDLE, status: 'done', source: 'huggingface', result: { source: 'huggingface', results_dir: 'mine', imported: 3, skipped: [{ offset: 9, reason: 'assistant turns 9, steps parsed 1' }], harness_ids: ['swe-agent'], n_tasks: 3, outcomes_known: 3, outcomes_unknown: 0, provenance: PROV } },
    ])
    const { container } = renderRig('#/rig/sources:sample', { data: data(), fetchImpl })
    const form = await sampler(container, 'nebius/SWE-agent-trajectories')
    const [rows, seed, name] = form.querySelectorAll('input')
    typeNumber(rows, '3')
    typeNumber(seed, '4')
    fireEvent.change(name, { target: { value: '../mine' } })
    expect(name.value).toBe('..mine')                                   // path characters never stay in the field
    fireEvent.change(name, { target: { value: 'mine' } })
    fireEvent.click(el(form, 'hf-import-start'))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/hf/import')).toBe(true))
    expect(calls.find((c) => c.url === '/api/hf/import').body).toEqual({ dataset: 'nebius/SWE-agent-trajectories', n: 3, seed: 4, name: 'mine' })
    await waitFor(() => expect(el(container, 'hf-progress').textContent).toContain('1 of 3'))
    // Load into workspace goes on to naming at once; back at the door the provenance is there
    await waitFor(() => expect(location.hash).toContain('new:name:mine'), { timeout: 6000 })
    fireEvent.click(document.querySelector('[data-el="new-back"]'))
    await waitFor(() => expect(el(container, 'hf-result')).not.toBeNull(), { timeout: 6000 })
    const prov = el(container, 'hf-provenance').textContent
    for (const bit of ['huggingface', 'nebius/SWE-agent-trajectories', 'b'.repeat(40), 'default · train', 'seed 4', 'cc-by-4.0', '2026-11-17T10:00:00Z', 'may carry it'])
      expect(prov).toContain(bit)
    expect(el(container, 'hf-skipped').textContent).toContain('row 9: assistant turns 9, steps parsed 1')
    expect(within(el(container, 'hf-result')).getByRole('button', { name: 'Open mine' })).not.toBeNull()
  }, 15000)

  it('says a license that is not permissive keeps the data out of a default export', async () => {
    const { fetchImpl } = stub([IDLE])
    const { container } = renderRig('#/rig/sources:sample', { fetchImpl, data: { ...data(), '/import/status': { ...IDLE, status: 'done', source: 'huggingface', result: { results_dir: 'x', imported: 1, skipped: [], provenance: { ...PROV, license: null, redistributable: false } } } } })
    await sampler(container, 'nebius/SWE-agent-trajectories')
    const prov = await waitFor(() => { const x = el(container, 'hf-provenance'); expect(x).not.toBeNull(); return x })
    expect(prov.textContent).toContain('license not stated')
    expect(prov.textContent).toContain('leave it out')
  })

  it('shows the server\'s refusal in words', async () => {
    const fetchImpl = vi.fn(async (url) => {
      const u = String(url)
      if (u.startsWith('/api/hf/inspect')) return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => PREVIEW }
      if (u === '/api/hf/import') return { ok: false, status: 409, statusText: 'Conflict', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'data/runs/hf_x already exists; choose another name' }) }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => IDLE }
    })
    const { container } = renderRig('#/rig/sources:sample', { data: data(), fetchImpl })
    const form = await sampler(container, 'nebius/SWE-agent-trajectories')
    fireEvent.click(el(form, 'hf-import-start'))
    await waitFor(() => expect(el(container, 'hf-import-refused').textContent).toContain('already exists'))
  })

  it('the random sample keeps its own row count, apart from the first-N count of a load', async () => {
    const { calls, fetchImpl } = stub([IDLE])
    const { container } = renderRig('#/rig/new:import', { data: data(), fetchImpl })
    fireEvent.click(within(el(container, 'hf-suggested')).getByRole('button', { name: /^nebius\/SWE-agent-trajectories/ }))
    await waitFor(() => expect(el(container, 'hf-preview')).not.toBeNull())
    fireEvent.click(within(el(container, 'hf-rows')).getByRole('button', { name: 'The first N' }))
    typeNumber(within(el(container, 'hf-actions')).getByRole('spinbutton', { name: /^Rows/ }), '5000')
    fireEvent.click(within(el(container, 'hf-rows')).getByRole('button', { name: 'A random sample' }))
    const form = await waitFor(() => { const x = el(container, 'hf-import'); expect(x).not.toBeNull(); return x })
    expect(form.querySelector('input').value).toBe('200')
    fireEvent.click(el(form, 'hf-import-start'))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/hf/import')).toBe(true))
    expect(calls.find((c) => c.url === '/api/hf/import').body.n).toBe(200)
  })

  it('uses no retired phrase', () => {
    const { container } = renderRig('#/rig/sources:sample', { data: data() })
    expect(el(container, 'hf-import-door').textContent).not.toMatch(/workbench/i)
  })
})
