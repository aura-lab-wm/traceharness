// @vitest-environment jsdom
/* No door of New workspace opens on an empty page: the plain address opens on Load existing data, the Hugging Face
   door shows the datasets here that came from Hugging Face (or previews the first suggested one when none did), and
   the Import files door lists what was imported so far beside its form. */
import { afterEach, describe, expect, it } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { parseHash } from '../../route'
import { resetWorkspaces } from '../../workspaces'

const HF = 'acme/tiny-traces'
const CATALOG = { refreshed: '2026-11-17', datasets: [{ id: HF, kind: 'trajectories', rows: 16, license: 'mit', gated: false, summary: 'Tiny traces.', hf_adapter: 'messages' }] }
const SOURCES = { sources: [
  { name: 'hcompany', description: 'H Company trajectory bundle', patterns: ['data/t/<id>.json'], hub: 'Hcompany/trajectories' },
  { name: 'osworld', description: 'OSWorld results folder', patterns: ['traj.jsonl'] },
] }
const ds = (name, origin, extra = {}) => ({ name, runs: 5, harnesses: ['h1'], models: ['m1'], tasks: ['t1'], pass_rate: 0.4, updated: null,
  kind: 'imported', source_kind: 'imported', source_origin: origin, ...extra })
const HERE = [
  ds('swe_hub', { via: 'huggingface', dataset: 'nebius/SWE-agent-trajectories' }, { kind: 'public', display_name: 'SWE-agent on GitHub issues' }),
  ds('holo_files', { via: 'file', adapter: 'hcompany', file: 'os-14.json' }),
  ds('osw_files', { via: 'file', adapter: 'osworld', file: 'traj.jsonl' }),
]

function data({ rows = HERE, catalog = CATALOG } = {}) {
  const f = rigFixture()
  f['/overview'] = { ...f['/overview'], results: [...f['/overview'].results, ...rows] }
  return { ...f, '/hf/catalog': catalog, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] }, '/hf/jobs': { jobs: [] },
    '/import/sources': SOURCES, '/import/status': { status: 'idle', progress: null, error: null, result: null, history: [] } }
}
const spec = () => { const h = parseHash(location.hash); return h.panes[h.focus].tabs[h.panes[h.focus].active] }
const door = (el) => document.querySelector(`[data-el="${el}"]`)

afterEach(() => { resetWorkspaces(); resetRig() })

describe('the plain address opens a door', () => {
  it('opens on Load existing data, with the dataset list under the doors', async () => {
    renderRig('#/rig/new', { data: data() })
    await waitFor(() => expect(document.querySelector('[data-el="new-load"] [data-el="dataset-list"]')).toBeTruthy())
    expect(door('door-load').getAttribute('aria-pressed')).toBe('true')
    expect(['door-files', 'door-hf', 'door-record'].map((d) => door(d).getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false'])
    expect(spec()).toBe('new')
  })
  it('a link to another door still opens that door', async () => {
    renderRig('#/rig/new:files', { data: data() })
    await waitFor(() => expect(document.querySelector('[data-el="new-files"]')).toBeTruthy())
    expect(door('door-files').getAttribute('aria-pressed')).toBe('true')
    expect(door('door-load').getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('[data-el="new-load"]')).toBeNull()
  })
})

describe('the Hugging Face door before a pick', () => {
  it('lists the datasets here that came from Hugging Face, each with Use, and what a load does', async () => {
    renderRig('#/rig/new:hf', { data: data() })
    const here = await waitFor(() => { const h = document.querySelector('[data-el="hf-here"]'); expect(h).toBeTruthy(); return h })
    const items = [...here.querySelectorAll('[data-el="hf-here-row"]')]
    expect(items.map((li) => li.dataset.dir)).toEqual(['holo_files', 'swe_hub'])
    expect(items[0].textContent).toContain('Hcompany/trajectories')
    expect(items[0].textContent).toContain('hcompany adapter')
    expect(items[1].textContent).toContain('nebius/SWE-agent-trajectories')
    expect(document.querySelectorAll('[data-el="hf-how"] li').length).toBe(3)
    expect(document.querySelector('[data-el="hf-preview"]')).toBeNull()
    fireEvent.click(within(items[0]).getByRole('button', { name: /Use/ }))
    await waitFor(() => expect(spec()).toBe('new:name:holo_files:hf'))
  })
  it('with none from Hugging Face here, previews the first suggested dataset instead of an empty pane', async () => {
    const f = data({ rows: [HERE[2]] })
    f[`/hf/inspect?dataset=${encodeURIComponent(HF)}`] = {
      dataset: HF, url: `https://huggingface.co/datasets/${HF}`, revision: 'abc', license: 'mit', redistributable: true,
      rows: { available: false, reason: 'no row viewer' }, files: { n_files: 1, total_bytes: 10, by_type: {}, unsafe_paths: 0 },
      detected: null, refused: 'nothing reads it', needs: [], default_name: 'hf_acme_tiny_traces', local: { downloaded: false, complete: false, folder: 'acme__tiny-traces' } }
    renderRig('#/rig/new:hf', { data: f })
    const pv = await waitFor(() => { const p = document.querySelector('[data-el="hf-preview"]'); expect(p).toBeTruthy(); return p })
    expect(pv.dataset.dataset).toBe(HF)
    expect(document.querySelector('[data-el="hf-first-shown"]').textContent).toMatch(/first suggested/)
    expect(document.querySelector('[data-el="hf-suggested-pick"]').getAttribute('aria-current')).toBe('true')
  })
})

describe('the Import files door', () => {
  it('lists the imported datasets beside the form, with their source and Use', async () => {
    renderRig('#/rig/new:files', { data: data() })
    const side = await waitFor(() => { const s = document.querySelector('[data-el="files-imported"]'); expect(s).toBeTruthy(); return s })
    expect(document.querySelector('[data-el="new-files"] [data-el="import-trace"]')).toBeTruthy()
    const items = [...side.querySelectorAll('[data-el="files-imported-row"]')]
    expect(items.map((li) => li.dataset.dir)).toEqual(['holo_files', 'osw_files', 'swe_hub'])
    expect(items[1].textContent).toContain('osworld adapter')
    expect(items[2].textContent).toContain('nebius/SWE-agent-trajectories')
    fireEvent.click(within(items[1]).getByRole('button', { name: /Use/ }))
    await waitFor(() => expect(spec()).toBe('new:name:osw_files:files'))
  })
  it('says so when nothing was imported yet', async () => {
    renderRig('#/rig/new:files', { data: data({ rows: [] }) })
    const side = await waitFor(() => { const s = document.querySelector('[data-el="files-imported"]'); expect(s).toBeTruthy(); return s })
    expect(side.querySelectorAll('[data-el="files-imported-row"]').length).toBe(0)
    expect(side.textContent).toMatch(/Nothing is imported yet/)
  })
})
