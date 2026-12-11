// @vitest-environment jsdom
/* The new-workspace flow through clicks: step 1's four doors, each door to step 2 (load, Hugging Face import,
   record), Back keeping choices, and step 3 creating the workspace and opening ws:<id> with w= set. The server
   is a small fake: primed GETs, and a fetch that answers the writes and the polled jobs. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../../test/rig-testing'
import { parseHash } from '../../route'
import { resetWorkspaces } from '../../workspaces'
import { handled, startedHere } from './hfJobs'
import { OPEN_DELAY } from '../../hover-intent'

const HF = 'acme/tiny-traces'
const WS = 'w-0000000000f1'
const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })
const wsDoc = (body) => ({ version: 1, id: WS, name: body.name || body.dir, dir: body.dir, source: { kind: 'recorded' }, revision: 1,
  state: { panes: [], focus: 0, args: {}, tab_state: [], pins: [], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {} } })

const INSPECT = {
  dataset: HF, url: `https://huggingface.co/datasets/${HF}`, revision: 'abc123def4567890', license: 'mit', redistributable: true,
  rows: { available: true, total: 16, config: 'default', split: 'train', splits: ['train'], columns: [{ name: 'session_id', type: 'string' }, { name: 'messages', type: 'list' }],
    first_rows: [{ session_id: 's1', messages: '[{"role":"user"}]' }] },
  files: { n_files: 3, total_bytes: 3_900_000, by_type: { '.jsonl': { files: 2, bytes: 3_899_000 }, '.parquet': { files: 1, bytes: 1000 }, doc: { files: 1, bytes: 30 } }, unsafe_paths: 0 },
  detected: { adapter: 'messages', cluster: 'F1', title: 'OpenAI-style messages', kind: 'rows', lost: ['cost', 'timestamps and wall time'], sample: null },
  needs: ['parquet needs pyarrow: pip install pyarrow'], default_name: 'hf_acme_tiny_traces', local: { downloaded: false, complete: false, folder: 'acme__tiny-traces' },
}
const CATALOG = { refreshed: '2026-11-17', datasets: [{ id: HF, kind: 'trajectories', rows: 16, license: 'mit', gated: false, summary: 'Tiny traces for a test.', hf_adapter: 'messages' }] }

/** Primed GETs plus a fetch for everything that changes: workspaces, jobs, capture writes. */
function server({ capture } = {}) {
  const calls = []
  let jobs = []
  const st = { allow: capture ? [] : null }
  const fetch = vi.fn(async (url, o = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const method = (o.method || 'GET').toUpperCase()
    const body = o.body ? JSON.parse(o.body) : null
    calls.push({ u, method, body, opted: !!(o.headers && o.headers['x-traceharness-private'] === '1') })
    if (u === '/workspaces' && method === 'POST') return reply(200, wsDoc(body))
    if (u === `/workspaces/${WS}/open`) return reply(200, wsDoc({ dir: calls.find((c) => c.u === '/workspaces' && c.method === 'POST').body.dir }))
    if (u.startsWith('/workspaces')) return reply(200, { workspaces: [] })
    if (u === '/hf/jobs') return reply(200, { jobs })
    if (u === '/hf/download') { const j = { id: 'd00000000001', kind: 'download', dataset: body.dataset, status: 'done', started_at: 1, progress: { done: 3_900_000, total: 3_900_000, unit: 'bytes' }, counts: {}, result: { folder: 'acme__tiny-traces', n_files: 3, total_bytes: 3_900_000, license: 'mit' } }; jobs = [j, ...jobs]; return reply(200, { ...j, status: 'running' }) }
    if (u === '/hf/load') { const j = { id: 'l00000000001', kind: 'load', dataset: body.dataset, status: 'done', started_at: 2, progress: {}, counts: {}, result: { results_dir: 'hf_acme_tiny_traces', dataset: HF, imported: 16, skipped: 0, duplicates: 0 } }; jobs = [j, ...jobs]; return reply(200, { ...j, status: 'running' }) }
    if (u === '/capture/allowlist' && method === 'POST') { st.allow = [...st.allow, ...(body.add || []).map((p) => ({ path: p, exists: true, default: true }))]; return reply(200, allowDoc(st.allow)) }
    if (u === '/capture/allowlist') return reply(200, allowDoc(st.allow))
    return reply(404, { detail: `not served: ${u}` })
  })
  return { fetch, calls }
}
const allowDoc = (paths) => ({ file: '/home/x/.traceharness/capture.json', paths, changes: [], terminal: { python: '/opt/py/bin/python', lab: '/labs/one' },
  defaults: [{ source: 'claude_code', path: '~/.claude/projects', exists: true, listed: paths.some((p) => p.path === '~/.claude/projects') },
    { source: 'codex', path: '~/.codex/sessions', exists: false, listed: false }] })
const CAPTURE = { runs_indexed: 1, open_runs: 1, open: [{ run_id: 'cap-open', task_id: 'a live session', steps: 4 }], totals: {}, adapters: ['claude_code'], sniffer: { state: 'idle', roots: 1, interval_s: 1, errors: 0, last_tick_at: 1 }, control: { paused: false }, cursors: {} }

const hashOf = () => parseHash(location.hash)
const spec = () => { const h = hashOf(); return h.panes[h.focus].tabs[h.panes[h.focus].active] }

afterEach(() => { resetWorkspaces(); resetRig(); startedHere.clear(); handled.clear() })

describe('step 1: where is your data?', () => {
  it('shows the three steps and four doors, each saying the badge its data gets', async () => {
    renderRig('#/rig/new', { data: rigFixture(), fetchImpl: server().fetch })
    const steps = await screen.findByRole('list', { name: 'Steps' })
    expect(within(steps).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1Where is your data?', '2Name it', '3Open the workspace'])
    const doors = screen.getByRole('group', { name: 'Where is your data?' })
    const words = within(doors).getAllByRole('button').map((b) => [b.querySelector('strong').textContent, b.querySelector('.rg-dsb-how').textContent])
    expect(words).toEqual([['Load existing data', 'Recorded'], ['Import files', 'Imported'], ['Hugging Face', 'Imported'], ['Record a new session', 'Captured']])
    fireEvent.click(within(doors).getByRole('button', { name: /Hugging Face/ }))
    await waitFor(() => expect(spec()).toBe('new:hf'))
    // the view is drawn again for its new address: read the doors again
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Where is your data?' })).getByRole('button', { name: /Hugging Face/ }).getAttribute('aria-pressed')).toBe('true'))
  })
})

describe('load existing data', () => {
  it('picks a dataset, names it (suggested), goes back with the search kept, and creates and opens the workspace', async () => {
    const srv = server()
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: srv.fetch })
    await waitFor(() => expect(document.querySelector('[data-el="dataset-list"]')).toBeTruthy())
    expect(document.querySelectorAll('[data-el="new-load-row"]').length).toBe(2)
    fireEvent.change(document.querySelector('[data-el="dataset-search"] input'), { target: { value: 'mock' } })
    await waitFor(() => expect(document.querySelectorAll('[data-el="new-load-row"]').length).toBe(1))
    fireEvent.change(document.querySelector('[data-el="dataset-search"] input'), { target: { value: 'mini' } })
    await waitFor(() => expect(document.querySelector('[data-el="new-load-row"]').dataset.dir).toBe(MINI))
    fireEvent.click(document.querySelector('[data-el="new-load-use"]'))
    await waitFor(() => expect(spec()).toBe(`new:name:${MINI}:load`))
    const name = await waitFor(() => { const n = document.querySelector('[data-el="new-workspace-name"]'); expect(n).toBeTruthy(); return n })
    expect(name.value).toBe('Mini')
    expect(screen.getByRole('list', { name: 'Steps' }).querySelector('[aria-current="step"]').textContent).toBe('2Name it')
    fireEvent.click(document.querySelector('[data-el="new-back"]'))
    await waitFor(() => expect(spec()).toBe('new:load'))
    await waitFor(() => expect(document.querySelector('[data-el="dataset-search"] input').value).toBe('mini'))
    fireEvent.click(document.querySelector('[data-el="new-load-use"]'))
    await waitFor(() => expect(document.querySelector('[data-el="new-workspace-name"]')).toBeTruthy())
    fireEvent.change(document.querySelector('[data-el="new-workspace-name"]'), { target: { value: 'My study' } })
    fireEvent.click(document.querySelector('[data-el="new-workspace-create"]'))
    await waitFor(() => expect(hashOf().w).toBe(WS))
    expect(spec()).toBe(`ws:${WS}`)
    expect(srv.calls.find((c) => c.u === '/workspaces' && c.method === 'POST').body).toMatchObject({ dir: MINI, name: 'My study' })
  })
})

describe('load existing data: what the Datasets table had', () => {
  const row = (name) => document.querySelector(`[data-el="new-load-row"][data-dir="${name}"]`)
  const ready = () => waitFor(() => expect(document.querySelector('[data-el="dataset-list"]')).toBeTruthy())
  it('the pass rate opens a card that says what is pooled and links to the rates per model and harness', async () => {
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: server().fetch })
    await ready()
    vi.useFakeTimers()
    try {
      act(() => { fireEvent.pointerEnter(row('mini').querySelector('[data-el~="dataset-rate"]'), { pointerType: 'mouse' }) })
      act(() => { vi.advanceTimersByTime(OPEN_DELAY + 20) })
    } finally { vi.useRealTimers() }
    const card = row('mini').querySelector('[data-el~="dataset-rate-card"]')
    expect(card.textContent).toContain('Pooled over all 2 models and 2 harnesses of mini')
    expect([...card.querySelectorAll('a')].find((a) => /per model and harness/.test(a.textContent)).getAttribute('href')).toBe('#/rig/an:mini:family')
    expect([...row('mock_ctl').querySelectorAll('[data-el~="dataset-rate-card"] a')].some((a) => a.getAttribute('href') === '#/rig/an:mock_ctl:outcomes')).toBe(true)
  })
  it('a click on the pass rate pins its card, as a hover shows it', async () => {
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: server().fetch })
    await ready()
    fireEvent.click(row('mini').querySelector('[data-el~="dataset-rate"]'))
    expect(row('mini').querySelector('[data-el~="dataset-rate-card"] .rg-hc-card').getAttribute('data-open')).toBe('true')
  })
  it('"+N more" in a row names the rest of its names', async () => {
    const data = rigFixture()
    data['/overview'] = { ...data['/overview'], results: data['/overview'].results.map((r) => (r.name === 'mini' ? { ...r, harnesses: ['baseline', 'terse', 'long', 'short', 'strict'] } : r)) }
    renderRig('#/rig/new:load', { data, fetchImpl: server().fetch })
    await ready()
    const more = row('mini').querySelector('[data-el="dataset-harness-names"] [data-el="dataset-more"]')
    expect(more.textContent).toBe('+3 more')
    expect(more.getAttribute('data-hint')).toBe('long\nshort\nstrict')
  })
  it('keeps the three ways to design a harness from the evidence', async () => {
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: server().fetch })
    await ready()
    const ways = document.querySelector('[data-el~="harness-workflow"]')
    expect(ways.querySelector('summary').textContent).toMatch(/Design a harness from the evidence/)
    expect([...ways.querySelectorAll('[data-spec]')].map((a) => a.getAttribute('data-spec'))).toEqual(['shallowWizard', 'shallowCards', 'blocks'])
  })
  it('keys: arrows move from the filter through the cards, Enter uses one, A opens the import door', async () => {
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: server().fetch })
    await ready()
    const input = screen.getByPlaceholderText('Filter by name, model or harness')
    input.focus()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement.dataset.dir).toBe('mini')
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    expect(document.activeElement.dataset.dir).toBe('mock_ctl')
    fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' })
    expect(document.activeElement.dataset.dir).toBe('mini')
    act(() => { fireEvent.keyDown(document.activeElement, { key: 'Enter' }) })
    await waitFor(() => expect(spec()).toBe('new:name:mini:load'))
    resetRig()
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: server().fetch })
    await ready()
    document.activeElement.blur()
    act(() => { fireEvent.keyDown(window, { key: 'a' }) })
    await waitFor(() => expect(spec()).toBe('new:hf'))
  })
  it('names its keys, as the Datasets table did', async () => {
    renderRig('#/rig/new:load', { data: rigFixture(), fetchImpl: server().fetch })
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Keys on this page' }))
    expect(document.querySelector('[data-el="dataset-list"]').closest('.rg-home-lib').querySelector('.rg-home-hints').textContent).toBe('↑↓ move ↵ use this dataset / filter A import a dataset')
  })
})

describe('import from Hugging Face', () => {
  it('previews a suggested dataset, then Load downloads it, loads the first N and lands on step 2', async () => {
    const srv = server()
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: INSPECT, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: srv.fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    const pv = await waitFor(() => { const p = document.querySelector('[data-el="hf-preview"]'); expect(p).toBeTruthy(); return p })
    expect(pv.querySelector('[data-el="hf-facts"]').textContent).toMatch(/16.*3\.9 MB.*mit/s)
    expect(pv.querySelector('[data-el="hf-licence-words"]').textContent).toMatch(/may be shared/)
    expect(pv.querySelector('[data-el="hf-detected"]').textContent).toMatch(/OpenAI-style messages/)
    expect(pv.querySelector('[data-el="hf-needs"] code').textContent).toBe('pip install pyarrow')
    fireEvent.click(within(pv.querySelector('[data-el="hf-rows"]')).getByRole('button', { name: 'The first N' }))
    fireEvent.change(within(pv).getByRole('spinbutton', { name: /Rows/ }), { target: { value: '5' } })
    fireEvent.blur(within(pv).getByRole('spinbutton', { name: /Rows/ }))
    fireEvent.click(pv.querySelector('[data-el="hf-load"]'))
    await waitFor(() => expect(spec()).toBe('new:name:hf_acme_tiny_traces:hf'))
    expect(srv.calls.find((c) => c.u === '/hf/download').body).toEqual({ dataset: HF, replace: false, confirm_bytes: 3_900_000 })
    expect(srv.calls.find((c) => c.u === '/hf/load').body).toEqual({ dataset: HF, name: 'hf_acme_tiny_traces', limit: 5 })
  })

  it('with a copy already here, Load loads it without downloading again, every row by default', async () => {
    const srv = server()
    const here = { ...INSPECT, local: { downloaded: true, complete: true, folder: 'acme__tiny-traces' } }
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: here, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: srv.fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-load"]'); expect(b).toBeTruthy(); return b }))
    await waitFor(() => expect(spec()).toBe('new:name:hf_acme_tiny_traces:hf'))
    expect(srv.calls.some((c) => c.u === '/hf/download')).toBe(false)
    expect(srv.calls.find((c) => c.u === '/hf/load').body).toEqual({ dataset: HF, name: 'hf_acme_tiny_traces' })
  })

  it('session files judged from their bytes: how many sampled files read, and, when none does, the viewer\'s rows', async () => {
    const files = { ...INSPECT, detected: { adapter: 'cc_trial', cluster: 'F6', title: 'Claude Code JSONL + result.json', kind: 'files', units: 4, lost: [], sampled: { read: 3, of: 4 } } }
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: files, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: server().fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    const det = await waitFor(() => { const d = document.querySelector('[data-el="hf-detected"]'); expect(d).toBeTruthy(); return d })
    expect(det.querySelector('[data-el="hf-sampled"]').textContent).toMatch(/3 of the 4 files sampled/)
    resetRig()
    const viewer = { adapter: 'messages', cluster: 'F1', title: 'OpenAI-style messages', kind: 'rows', lost: [], sample: { readable: true, steps: 5, tool_calls: 4, outcome_known: false } }
    const none = { ...INSPECT, detected: null, viewer, refused: 'the files are not rows or session logs this console reads (they hold records of type "session")' }
    renderRig('#/rig/new:hf', { data: { ...data, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: none }, fetchImpl: server().fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    const ref = await waitFor(() => { const r = document.querySelector('[data-el="hf-refused"]'); expect(r).toBeTruthy(); return r })
    expect(ref.textContent).toMatch(/records of type "session"/)
    expect(ref.querySelector('[data-el="hf-viewer"]').textContent).toMatch(/OpenAI-style messages.*A random sample/s)
    const load = document.querySelector('[data-el="hf-load"]')
    expect(load.disabled).toBe(true)
    expect(load.getAttribute('data-hint')).toMatch(/A random sample/)
  })

  it('the SWE-agent sample without pyarrow: what to install, what works without it, and no download to start', async () => {
    const need = 'parquet files need the optional pyarrow package (pip install pyarrow): the sample\'s files are parquet. Without it, the bundled real_swe_agent_500 is already here'
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] }, '/real/status': { status: 'idle', needs: [need] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: server().fetch })
    const box = await waitFor(() => { const b = document.querySelector('[data-el="swe-agent-import"]'); expect(b).toBeTruthy(); return b })
    expect(box.querySelector('[data-el="swe-agent-needs"]').textContent).toMatch(/real_swe_agent_500 is already here/)
    expect(box.querySelector('[data-el="swe-agent-needs"] code').textContent).toBe('pip install pyarrow')
    expect(within(box).getByRole('button', { name: 'Download SWE-agent sample' }).disabled).toBe(true)
  })

  it('Download alone saves a copy and says where; nothing moves on', async () => {
    const srv = server()
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: INSPECT, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: srv.fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-download"]'); expect(b).toBeTruthy(); return b }))
    const saved = await waitFor(() => { const s = document.querySelector('[data-el="hf-saved"]'); expect(s).toBeTruthy(); return s })
    expect(saved.textContent).toMatch(/data\/downloads\/acme__tiny-traces\/files/)
    expect(spec()).toBe('new:hf')
    expect(srv.calls.some((c) => c.u === '/hf/load')).toBe(false)
  })

  it('after a Download finishes, Load loads that copy and does not download it again', async () => {
    const srv = server()
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: INSPECT, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: srv.fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-download"]'); expect(b).toBeTruthy(); return b }))
    await waitFor(() => expect(document.querySelector('[data-el="hf-saved"]')).toBeTruthy())
    fireEvent.click(document.querySelector('[data-el="hf-load"]'))
    await waitFor(() => expect(spec()).toBe('new:name:hf_acme_tiny_traces:hf'))
    expect(srv.calls.filter((c) => c.u === '/hf/download').length).toBe(1)
  })

  it('Read it as overrides the detected format, and the load asks for that adapter', async () => {
    const srv = server()
    const here = { ...INSPECT, local: { downloaded: true, complete: true, folder: 'acme__tiny-traces' } }
    const adapters = { adapters: [{ adapter: 'messages', cluster: 'F1', kind: 'rows', title: 'OpenAI-style messages', lost: [] }, { adapter: 'cc_trial', cluster: 'F6', kind: 'files', title: 'Claude Code JSONL + result.json', lost: [] }] }
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: here, '/hf/downloads': { downloads: [] }, '/hf/adapters': adapters }
    renderRig('#/rig/new:hf', { data, fetchImpl: srv.fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="hf-suggested-pick"]'); expect(b).toBeTruthy(); return b }))
    const sel = await waitFor(() => { const x = document.querySelector('[data-el="hf-adapter"]'); expect(x).toBeTruthy(); expect(x.options.length).toBe(2); return x })
    fireEvent.change(sel, { target: { value: 'cc_trial' } })
    fireEvent.click(document.querySelector('[data-el="hf-load"]'))
    await waitFor(() => expect(spec()).toBe('new:name:hf_acme_tiny_traces:hf'))
    expect(srv.calls.find((c) => c.u === '/hf/load').body).toEqual({ dataset: HF, name: 'hf_acme_tiny_traces', adapter: 'cc_trial' })
  })

  it('keeps every old Add data part one click away: Import files, the recommender and the SWE-agent sample', async () => {
    const data = { ...rigFixture(), '/hf/catalog': CATALOG, '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] } }
    renderRig('#/rig/new:hf', { data, fetchImpl: server().fetch })
    await waitFor(() => expect(document.querySelector('[data-el="hf-swe-sample"] [data-el="swe-agent-import"]')).toBeTruthy())
    // the recommender asks the server only while its own tab is open
    expect(document.querySelector('[data-el="hf-recommend"]')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Which benchmark?' }))
    await waitFor(() => expect(spec()).toBe('new:hf:benchmark'))
    await waitFor(() => expect(document.querySelector('[data-el="hf-recommend"] [data-el~="rec-form"]')).toBeTruthy())
    // session files on this computer are their own door now, one click from here
    fireEvent.click(within(screen.getByRole('group', { name: 'Where is your data?' })).getByRole('button', { name: /Import files/ }))
    await waitFor(() => expect(spec()).toBe('new:files'))
    await waitFor(() => expect(document.querySelector('[data-el="import-trace"]')).toBeTruthy())
  })
})

describe('record a new session', () => {
  it('ticks an agent, gives the command, shows live runs and creates a workspace on the captured store', async () => {
    const srv = server({ capture: true })
    const data = { ...rigFixture(), 'private:/capture/status': CAPTURE, 'private:/capture/runs?limit=25': { rows: [{ run_id: 'cap-done', task_id: 'a finished one', provider: 'capture:claude_code', steps: 6 }], total: 1 },
      'private:/capture/runs?limit=200': { rows: [{ run_id: 'cap-done', provider: 'capture:claude_code' }], total: 1 } }
    renderRig('#/rig/new:record', { data, fetchImpl: srv.fetch })
    const agents = await waitFor(() => { const a = document.querySelector('[data-el="record-agents"]'); expect(a).toBeTruthy(); return a })
    // the first command names this console's Python and lab, so it works from any terminal
    expect(document.querySelector('[data-el="record-command"] code').textContent).toBe('/opt/py/bin/python -m traceharness.capture --lab /labs/one --allow-defaults --watch --interval 5')
    expect(document.querySelector('[data-el="record-short"]').textContent).toContain('python -m traceharness.capture --allow-defaults --watch --interval 5')
    // an agent that is not on this computer has nothing to tick: it is named under the list
    expect(agents.querySelector('[data-source="codex"]')).toBeNull()
    expect(agents.querySelector('[data-el="record-absent"]').textContent).toContain('Codex')
    fireEvent.click(agents.querySelector('[data-source="claude_code"] input'))
    await waitFor(() => expect(document.querySelector('[data-el="record-command"] code').textContent).toBe('/opt/py/bin/python -m traceharness.capture --lab /labs/one --watch --interval 5'))
    const post = srv.calls.find((c) => c.u === '/capture/allowlist' && c.method === 'POST')
    expect(post).toMatchObject({ body: { add: ['~/.claude/projects'] }, opted: true })
    expect(document.querySelector('[data-el="record-watcher"]').textContent).toMatch(/Watching/)
    const runs = [...document.querySelectorAll('[data-el="record-run"]')].map((li) => [li.dataset.live, li.textContent])
    expect(runs[0][0]).toBe('1')
    expect(runs[0][1]).toMatch(/live.*a live session/)
    expect(runs[1][0]).toBe('0')
    fireEvent.click(document.querySelector('[data-el="record-use"]'))
    await waitFor(() => expect(spec()).toBe('new:name:captured:record'))
    const name = await waitFor(() => { const n = document.querySelector('[data-el="new-workspace-name"]'); expect(n).toBeTruthy(); return n })
    expect(name.value).toBe('Claude Code sessions')
    fireEvent.click(document.querySelector('[data-el="new-workspace-create"]'))
    await waitFor(() => expect(hashOf().w).toBe(WS))
    expect(srv.calls.find((c) => c.u === '/workspaces' && c.method === 'POST')).toMatchObject({ body: { dir: 'captured' }, opted: true })
  })

  it('Manage capture holds the whole Session capture page and the export and import commands', async () => {
    const status = { ...CAPTURE, sniffer: { state: 'never_started' }, allowlist: allowDoc([]) }
    const data = { ...rigFixture(), 'private:/capture/status': status, 'private:/capture/runs?limit=25': { rows: [], total: 0 }, 'private:/capture/relations': { relations: {} } }
    renderRig('#/rig/new:record:manage', { data, fetchImpl: server({ capture: true }).fetch })
    await waitFor(() => expect(document.querySelector('[data-el="capture"] [data-el="capture-watcher"]')).toBeTruthy())
    expect(document.querySelector('[data-el="capture-controls"]')).toBeTruthy()
    expect([...document.querySelectorAll('[data-el="capture-exchange"] code')].map((c) => c.textContent))
      .toEqual(['/opt/py/bin/python -m traceharness capture export --out sessions.zip', 'traceharness capture import sessions.zip'])
    // the watcher's start command on this page names this console's Python and lab too
    expect(document.querySelector('[data-el="capture-controls"] code').textContent)
      .toBe('/opt/py/bin/python -m traceharness.capture --lab /labs/one --allow-defaults --watch')
  })
})

describe('the progress bar steps back and forward', () => {
  it('step 1 from step 2 returns to the door; step 2 is offered again with the same dataset', async () => {
    renderRig(`#/rig/new:load`, { data: rigFixture(), fetchImpl: server().fetch })
    fireEvent.click(await waitFor(() => { const b = document.querySelector('[data-el="new-load-use"]'); expect(b).toBeTruthy(); return b }))
    await waitFor(() => expect(spec()).toMatch(/^new:name:/))
    const dir = spec().split(':')[2]
    act(() => { fireEvent.click(within(screen.getByRole('list', { name: 'Steps' })).getByRole('button', { name: /Where is your data/ })) })
    await waitFor(() => expect(spec()).toBe('new:load'))
    fireEvent.click(within(screen.getByRole('list', { name: 'Steps' })).getByRole('button', { name: /Name it/ }))
    await waitFor(() => expect(spec()).toBe(`new:name:${dir}:load`))
  })
})
