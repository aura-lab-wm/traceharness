// @vitest-environment jsdom
/* A machine's page (docs/REMOTE.md): its GPUs and the jobs on them, Stop and Use it on your own, the models that fit
   per field, and Serve. Every value here is invented. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../test/rig-testing'
import { MACHINES_KEY } from '../remote/remoteApi'
import { renderToStaticMarkup } from 'react-dom/server'
import { Icon } from '../ui'
import { TASK_TYPES } from '../datasetInfo'

afterEach(() => { resetRig(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear() })
const el = (name) => document.querySelector(`[data-el~="${name}"]`)
const json = (body, status = 200) => ({ ok: status < 400, status, statusText: 'x', headers: { get: () => 'application/json' }, json: async () => body })

const MINE = { pid: 4242, mine: true, mib: 38000, seconds: 3600, started: '123', cmd: 'llama-server -m acme-coder-27b.gguf --port 8086', server: { engine: 'llama.cpp', port: 8086 } }
const OTHER = { pid: 5151, mine: false, mib: 900, seconds: null, started: null, cmd: null, server: null }
const TWO_GPUS = { host: 'rocco', kind: 'nvidia', apple: null, cpu: { cores: 64, ram_mib: 512000 }, engines: { ollama: true, llama_server: false },
  gpus: [{ index: 0, uuid: 'GPU-a', name: 'NVIDIA A100-PCIE-40GB', total_mib: 40960, used_mib: 38237, free_mib: 2723, util: 96, jobs: [MINE] },
    { index: 1, uuid: 'GPU-b', name: 'NVIDIA A100 80GB PCIe', total_mib: 81920, used_mib: 1000, free_mib: 80920, util: 3, jobs: [OTHER] }] }
const FULL = { ...TWO_GPUS, gpus: TWO_GPUS.gpus.map((g) => ({ ...g, used_mib: g.total_mib - 200, free_mib: 200, jobs: [OTHER] })) }
const PICK = (o) => ({ provider: 'acme', params: '7.6B', quant: 'Q8_0', need_gb: 10.2, fit: 'perfect', tps: 112.3, ollama: null, gguf: 'acme/coder-7b-GGUF', installed: false, now: true, original: true, ...o })
const PICKS = {
  coding: [PICK({ name: 'Qwen/acme-coder-7b', ollama: 'acme-coder:7b' }), PICK({ name: 'someone/acme-coder-7b-remix', original: false })],
  computer: [PICK({ name: 'google/acme-vision-12b', need_gb: 25, params: '12B', gguf: 'acme/vision-12b-GGUF' })],
}
const PREVIEW = { job: { pid: 4242, cmd: MINE.cmd }, run: { pid: 4200, started: '99', cmd: 'python3 -I /home/me/scripts/gpu_sched.py /home/me/scripts/jobs.json', processes: 5, cwd: '/home/me' },
  process_alone: 1, logs: ['/data/runs/round.log', '/data/runs/server.log'], claude_md: '/home/me/.claude/CLAUDE.md' }
const CATALOG = { harnesses: [{ id: 'claude_code', name: 'Claude Code', hash: 'h1', blocks: [{ type: 'prompt', text: 'x' }], summary: 's' }] }

const HUB = {
  search: { models: [{ repo: 'acme/all-round-27b-GGUF', downloads: 9231356, pictures: false }, { repo: 'someone/all-round-27b-remix-GGUF', downloads: 50, pictures: true }] },
  files: { repo: 'acme/all-round-27b-GGUF', pictures: true, quants: [{ quant: 'Q4_K_M', gb: 16.6 }, { quant: 'Q8_0', gb: 29 }, { quant: 'BF16', gb: 154.7 }] },
}

function machine({ status = TWO_GPUS, calls = [], kept = [], hubFiles = null, forgetFails = false, servedList = null, paused = [] } = {}) {
  const data = { ...rigFixture(), '/remote/here': { remote: null }, '/remote/hosts': { aliases: ['rocco'], patterns: [] },
    '/remote/served': { served: [] }, '/remote/machine/used': { used: [] }, '/blocks/catalog': CATALOG }
  let served = null
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const body = opts.body ? JSON.parse(opts.body) : null
    calls.push([opts.method || 'GET', u, body])
    if (u === '/remote/machine') return json(status)
    if (u === '/remote/machine/pause/preview') return json(PREVIEW)
    if (u === '/remote/machine/pause') {
      const rec = { id: 'p20261212-104100-4242', paused_at: '2026-12-12T10:41:00-0500', gpus: body.gpus, scope: body.whole ? 'run' : 'process',
        job: MINE.cmd, root: body.whole ? PREVIEW.run.cmd : MINE.cmd, cwd: '/home/me', stopped: body.whole ? 5 : 1, logs: PREVIEW.logs, resumed_at: null, resumed_pid: null, error: null }
      paused = [...paused, rec]
      return json({ paused: rec })
    }
    if (u === '/remote/machine/paused') return json({ paused })
    if (u === '/remote/machine/resume' && body.id.endsWith('-fails')) return json({ error: 'It could not be started again: no such file' })
    if (u === '/remote/machine/resume') { paused = paused.map((r) => (r.id === body.id ? { ...r, resumed_at: '2026-12-12T11:00:00-0500', resumed_pid: 5555 } : r)); return json({ resumed: paused.find((r) => r.id === body.id) }) }
    if (u === '/remote/machine/forget') { paused = paused.filter((r) => r.id !== body.id); return json({ forgot: true }) }
    if (u === '/remote/served' && servedList) return json({ served: servedList() })
    if (u.startsWith('/remote/kept?host=')) return json({ models: kept })
    if (u === '/remote/kept') { const { host: _h, ...entry } = body; kept = [entry, ...kept.filter((m) => m.name !== entry.name || m.quant !== entry.quant)]; return json({ models: kept }) }
    if (u === '/remote/kept/forget' && forgetFails) return json({ detail: 'the lab folder is read-only' }, 500)
    if (u === '/remote/kept/forget') { kept = kept.filter((m) => m.name !== body.name || (m.quant || '') !== (body.quant || '')); return json({ models: kept }) }
    if (u.startsWith('/remote/hub/search?q=')) return json(HUB.search)
    if (u.startsWith('/remote/hub/files?repo=')) return json(hubFiles ? await hubFiles(decodeURIComponent(u.split('=')[1])) : HUB.files)
    if (u === '/remote/machine/picks') return json({ picks: PICKS[body.field] || [], free_gb: body.free_gb })
    if (u === '/remote/machine/stop') return json({ stopped: true })
    if (u === '/remote/served/stop' || u === '/remote/machine/unuse') return json({ stopped: true })
    if (u === '/remote/machine/use') return json({ id: 'f1', host: 'rocco', state: 'ready', models: ['acme-coder-27b'], error: null, steps: [] })
    if (u === '/remote/serve') {
      const gpus = [body.gpu].flat().map((index) => ({ index }))
      served = { id: 's1', host: 'rocco', gpu: gpus[0], gpus, state: 'ready', steps: [], models: [], pulls: {} }
      return json(served)
    }
    if (u.startsWith('/remote/served?id=')) return json(served)
    if (u === '/remote/served/pull') { served = { ...served, pulls: { [body.name]: { name: body.name, state: 'pulling', completed: 1, total: 4 } } }; return json(served.pulls[body.name]) }
    if (u === '/blocks/compile') return json({ ok: true, hash: 'h1', harness: { id: 'built_h1' }, warnings: [] })
    return json({ detail: 'not primed' }, 404)
  })
  return { data, fetchImpl, calls }
}

async function open(env, spec = 'machine:rocco') {
  renderRig(`#/rig/${spec}`, env)
  return waitFor(() => { const g = el('mh-gpus'); expect(g).toBeTruthy(); return g })
}

describe('a machine over ssh', () => {
  it('a click anywhere on a GPU card ticks it, and again unticks it; its own buttons keep their own jobs', async () => {
    const env = machine()
    const gpus = await open(env)
    const card = () => within(gpus).getAllByRole('listitem').filter((li) => li.dataset.el === 'mh-gpu')[0]
    const box = () => within(card()).getByRole('checkbox')
    const was = box().checked
    act(() => { fireEvent.click(card().querySelector('.rg-mh-free')) })   // the free-memory figure
    expect(box().checked).toBe(!was)
    act(() => { fireEvent.click(card()) })
    expect(box().checked).toBe(was)
    // the tick box itself still works once, not twice
    act(() => { fireEvent.click(box()) })
    expect(box().checked).toBe(!was)
    act(() => { fireEvent.click(box()) })
    // a button inside the card does its own job and leaves the tick alone
    const mine = within(card()).getByText(/your job/).closest('[data-el~="mh-job"]')
    act(() => { fireEvent.click(within(mine).getByRole('button', { name: 'Use it' })) })
    expect(box().checked).toBe(was)
  })

  it('shows each GPU, your job with Stop and Use it, and another user\'s job with neither', async () => {
    const env = machine()
    const gpus = await open(env)
    const [g0, g1] = within(gpus).getAllByRole('listitem').filter((li) => li.dataset.el === 'mh-gpu')
    expect(g0.textContent).toContain('NVIDIA A100-PCIE-40GB')
    expect(g0.textContent).toContain('37.3 of 40.0 GB used')
    expect(g0.textContent).toContain('busy')
    const mine = within(g0).getByText(/your job/).closest('[data-el~="mh-job"]')
    expect(mine.textContent).toContain('llama-server -m acme-coder-27b.gguf')
    expect(within(mine).getByRole('button', { name: 'Use it' })).toBeTruthy()
    expect(within(mine).getByRole('button', { name: 'Stop' })).toBeTruthy()
    const other = within(g1).getByText(/another user's job/).closest('[data-el~="mh-job"]')
    expect(within(other).queryAllByRole('button')).toHaveLength(0)
  })

  it('Stop asks first, then sends the job as it was listed', async () => {
    const env = machine()
    const gpus = await open(env)
    const mine = within(gpus).getByText(/your job/).closest('[data-el~="mh-job"]')
    act(() => { fireEvent.click(within(mine).getByRole('button', { name: 'Stop' })) })
    expect(env.calls.some(([, u]) => u === '/remote/machine/stop')).toBe(false)
    await act(async () => { fireEvent.click(within(mine).getByRole('button', { name: 'Stop it' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/stop')[2]).toEqual({ host: 'rocco', pid: 4242, started: '123', cmd: MINE.cmd }))
  })

  it('Use it reaches the model your job serves', async () => {
    const env = machine()
    const gpus = await open(env)
    await act(async () => { fireEvent.click(within(gpus).getByRole('button', { name: 'Use it' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/use')[2]).toEqual({ host: 'rocco', pid: 4242, port: 8086 }))
  })

  it('lists the models that fit the GPU with the most room, makers first, remixes folded', async () => {
    const env = machine()
    await open(env)
    const picks = await waitFor(() => { const p = el('mh-picks'); expect(p.textContent).toContain('acme-coder-7b'); return p })
    expect(env.calls.find(([, u]) => u === '/remote/machine/picks')[2]).toEqual({ host: 'rocco', field: 'coding', free_gb: 79, mine_gb: 0 })
    expect(within(picks).getByText('Qwen/acme-coder-7b')).toBeTruthy()
    expect(picks.querySelector('details').textContent).toContain('someone/acme-coder-7b-remix')
    expect(picks.textContent).toContain('10.2 GB')
    expect(picks.textContent).toContain('estimate')
  })

  it('each field tab carries the icon the dataset list uses for that kind of work', async () => {
    const env = machine()
    await open(env)
    for (const [name, type] of [['Coding', 'coding'], ['Browser use', 'browser_use'], ['Computer use', 'computer_use']]) {
      const svg = screen.getByRole('tab', { name }).querySelector('svg')
      expect(svg, name).toBeTruthy()
      expect(svg.outerHTML).toBe(renderToStaticMarkup(<Icon name={TASK_TYPES[type].icon} size={14} />))
    }
  })

  it('each field asks for its own models', async () => {
    const env = machine()
    await open(env)
    await waitFor(() => expect(el('mh-picks').textContent).toContain('acme-coder-7b'))
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Computer use' })) })
    await waitFor(() => expect(el('mh-picks').textContent).toContain('google/acme-vision-12b'))
    expect(env.calls.filter(([, u]) => u === '/remote/machine/picks').at(-1)[2].field).toBe('computer')
  })

  it('Serve starts Ollama on that GPU and downloads the pick by its Ollama name', async () => {
    const env = machine()
    await open(env)
    const picks = await waitFor(() => { const p = el('mh-picks'); expect(p.textContent).toContain('acme-coder-7b'); return p })
    const row = within(picks).getByText('Qwen/acme-coder-7b').closest('[data-el~="mh-pick"]')
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Serve' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')).toBeTruthy())
    expect(env.calls.find(([, u]) => u === '/remote/serve')[2]).toEqual({ host: 'rocco', gpu: 1, folder: null })
    expect(env.calls.find(([, u]) => u === '/remote/served/pull')[2]).toEqual({ id: 's1', name: 'acme-coder:7b' })
  })

  it('a second GPU can be ticked: the models that fit count both GPUs\' room, and Serve starts one Ollama on both', async () => {
    const env = machine()
    await open(env)
    await waitFor(() => expect(el('mh-picks').textContent).toContain('acme-coder-7b'))
    const g0 = screen.getByRole('checkbox', { name: 'GPU 0' }), g1 = screen.getByRole('checkbox', { name: 'GPU 1' })
    expect([g0.checked, g1.checked]).toEqual([false, true])
    act(() => { fireEvent.click(g0) })
    expect([g0.checked, g1.checked]).toEqual([true, true])
    await waitFor(() => expect(env.calls.filter(([, u]) => u === '/remote/machine/picks').at(-1)[2].free_gb).toBeCloseTo(81.7, 5))
    expect(env.calls.filter(([, u]) => u === '/remote/machine/picks').at(-1)[2].mine_gb).toBeCloseTo(37.1, 5)
    expect(el('mh-picks').textContent).toContain("the 2 GPUs' 120 GB")
    expect(document.querySelector('.rg-mh-side').textContent).toContain('rocco, GPUs 0 and 1')
    const row = await waitFor(() => within(el('mh-picks')).getByText('Qwen/acme-coder-7b').closest('[data-el~="mh-pick"]'))
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Serve' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')).toBeTruthy())
    expect(env.calls.find(([, u]) => u === '/remote/serve')[2]).toEqual({ host: 'rocco', gpu: [0, 1], folder: null })
  })

  it('the last ticked GPU stays ticked: a model needs at least one', async () => {
    const env = machine()
    await open(env)
    const g1 = await waitFor(() => screen.getByRole('checkbox', { name: 'GPU 1' }))
    act(() => { fireEvent.click(g1) })
    expect(g1.checked).toBe(true)
  })

  it('says plainly when nothing fits anywhere, and offers no Serve', async () => {
    const env = machine({ status: FULL })
    await open(env)
    await waitFor(() => expect(el('mh-picks').textContent).toContain('Nothing fits on rocco right now'))
    expect(screen.queryByRole('button', { name: 'Serve' })).toBeNull()
    expect(env.calls.some(([, u]) => u === '/remote/machine/picks')).toBe(false)
  })
})

describe('the models of a machine', () => {
  const MANY = Array.from({ length: 12 }, (_, i) => PICK({ name: `Qwen/acme-model${i + 1}-7B-Instruct`, gguf: `acme/model${i + 1}-7b-GGUF` }))
  const picks = () => el('mh-picks')
  const shownRows = () => [...picks().querySelectorAll('[data-el="mh-pick"]')].filter((li) => !li.closest('details:not([open])') && !li.closest('[data-el="mh-kept"]'))
  const names = () => shownRows().map((li) => li.dataset.name)

  it('one row per model: its sizes are buttons, the best that fits now is chosen, and Serve takes the size chosen', async () => {
    const env = machine()
    const was = PICKS.coding
    PICKS.coding = [
      PICK({ name: 'Qwen/acme-coder-14B-Instruct', params: '14.8B', need_gb: 22, tps: 40, gguf: 'acme/coder-14b-GGUF' }),
      PICK({ name: 'Qwen/acme-coder-7B', params: '7.6B', need_gb: 10, gguf: 'acme/coder-7b-base-GGUF' }),
      PICK({ name: 'Qwen/acme-coder-7B-Instruct', params: '7.6B', need_gb: 10.2, tps: 112.3, gguf: 'acme/coder-7b-GGUF' }),
      PICK({ name: 'Qwen/acme-coder-480B-A35B-Instruct', params: '480.2B', need_gb: 70, tps: 3, gguf: 'acme/coder-480b-GGUF' }),
      PICK({ name: 'someone/acme-coder-7b-remix', original: false }),
    ]
    try {
      await open(env)
      const row = await waitFor(() => { const r = picks().querySelector('[data-family="qwen/acme-coder"]'); expect(r).toBeTruthy(); return r })
      expect(shownRows()).toHaveLength(1)                       // three sizes, one row
      const sizes = within(row).getAllByRole('button', { name: /^Size / })
      expect(sizes.map((b) => b.textContent)).toEqual(['7B', '14B', '480B'])
      expect(sizes.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])   // llmfit's first that fits
      expect(row.textContent).toContain('needs 22.0 GB')
      expect(row.textContent).toContain('fits now')
      act(() => { fireEvent.click(within(row).getByRole('button', { name: 'Size 480B' })) })
      expect(row.textContent).toContain('needs 70.0 GB')
      act(() => { fireEvent.click(within(row).getByRole('button', { name: 'Size 7B' })) })
      expect(row.textContent).toContain('needs 10.2 GB')
      expect(row.textContent).toContain('≈ 112 tok/s')
      await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Serve' })) })
      // the 7B came twice, a base and an Instruct build: the Instruct one is served
      await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')[2].name).toBe('hf.co/acme/coder-7b-GGUF:Q8_0'))
    } finally { PICKS.coding = was }
  })

  it('one row per line of models: its versions and its sizes are buttons; Serve takes the version and size chosen', async () => {
    const env = machine()
    const was = PICKS.coding
    PICKS.coding = [
      PICK({ name: 'Qwen/Qwen2.5-Coder-14B-Instruct', params: '14.8B', need_gb: 22, gguf: 'q/25c14-GGUF' }),
      PICK({ name: 'Qwen/Qwen3-Coder-30B-A3B-Instruct', params: '30.5B', need_gb: 36, gguf: 'q/3c30-GGUF' }),
      PICK({ name: 'Qwen/Qwen2.5-Coder-7B-Instruct', params: '7.6B', need_gb: 10, gguf: 'q/25c7-GGUF' }),
      PICK({ name: 'Qwen/Qwen3-Coder-480B-A35B-Instruct', params: '480.2B', need_gb: 90, now: false, gguf: 'q/3c480-GGUF' }),
      PICK({ name: 'Qwen/Qwen3-Coder-Next', params: '79.7B', need_gb: 67, now: false, gguf: 'q/3cn-GGUF' }),
    ]
    try {
      await open(env)
      const row = await waitFor(() => { const r = picks().querySelector('[data-el="mh-pick"]'); expect(r).toBeTruthy(); return r })
      expect(shownRows()).toHaveLength(1)
      expect(row.querySelector('.rg-mh-fname b').textContent).toBe('Qwen Coder')
      const versions = () => within(row).getAllByRole('button', { name: /^Version / })
      const sizes = () => within(row).getAllByRole('button', { name: /^Size / })
      expect(versions().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['2.5', 'true'], ['3', 'false'], ['3 Next', 'false']])
      expect(sizes().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['7B', 'false'], ['14B', 'true']])
      act(() => { fireEvent.click(within(row).getByRole('button', { name: 'Version 3' })) })
      expect(sizes().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['30B', 'true'], ['480B', 'false']])
      expect(row.textContent).toContain('needs 36.0 GB')
      act(() => { fireEvent.click(within(row).getByRole('button', { name: 'Version 3 Next' })) })
      expect(within(row).queryAllByRole('button', { name: /^Size / })).toHaveLength(0)       // one size: shown, not a choice
      expect(row.textContent).toContain('needs 67.0 GB')
      act(() => { fireEvent.click(within(row).getByRole('button', { name: 'Version 3' })) })
      await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Serve' })) })
      await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')[2].name).toBe('hf.co/q/3c30-GGUF:Q8_0'))
    } finally { PICKS.coding = was }
  })

  it('models are grouped by their maker, the best three of each shown, the rest behind Show more', async () => {
    const env = machine()
    const was = PICKS.coding
    PICKS.coding = [
      PICK({ name: 'Qwen/Qwen2.5-Coder-14B-Instruct' }), PICK({ name: 'codellama/CodeLlama-34b-Instruct-hf' }),
      PICK({ name: 'Qwen/Qwen3-Coder-30B-A3B-Instruct' }), PICK({ name: 'google/gemma-3-12b-it' }), PICK({ name: 'Qwen/Qwen3-8B' }),
      PICK({ name: 'Qwen/Qwen3.5-9B' }), PICK({ name: 'Qwen/Qwen2.5-VL-7B-Instruct' }), PICK({ name: 'Qwen/Qwen2.5-Math-7B-Instruct' }),
      PICK({ name: 'deepseek-ai/DeepSeek-R1-0528-Qwen3-8B' }),
    ]
    try {
      await open(env)
      const groups = await waitFor(() => { const g = [...picks().querySelectorAll('[data-el="mh-maker"]')]; expect(g.length).toBeGreaterThan(0); return g })
      expect(groups.map((g) => g.querySelector('.rg-mh-makerh b').textContent)).toEqual(['Qwen', 'Meta Llama', 'Google', 'DeepSeek'])
      expect(groups.map((g) => g.querySelector('.rg-logo')?.getAttribute('data-brand'))).toEqual(['qwen', 'meta', 'google', 'deepseek'])
      const qwen = groups[0]
      expect(qwen.querySelector('.rg-mh-makerh').textContent).toContain('6 models')
      expect(within(qwen).getAllByRole('listitem').map((li) => li.querySelector('.rg-mh-fname b').textContent)).toEqual(['Qwen Coder', 'Qwen', 'Qwen2.5-VL'])
      // a row says its publisher only where the group's name does not already say it
      expect(qwen.querySelector('[data-el="mh-pick"] .rg-mh-fname').textContent).not.toMatch(/^Qwen CoderQwen/)
      expect(groups[1].querySelector('[data-el="mh-pick"] .rg-mh-fname').textContent).toContain('codellama')
      act(() => { fireEvent.click(within(qwen).getByRole('button', { name: 'Show 1 more from Qwen' })) })
      expect(within(qwen).getAllByRole('listitem')).toHaveLength(4)
      act(() => { fireEvent.click(within(qwen).getByRole('button', { name: 'Show fewer from Qwen' })) })
      expect(within(qwen).getAllByRole('listitem')).toHaveLength(3)
    } finally { PICKS.coding = was }
  })

  it('a find searches every model, shown or folded', async () => {
    const env = machine()
    const was = PICKS.coding
    PICKS.coding = [...MANY, PICK({ name: 'someone/special-remix', original: false })]
    try {
      await open(env)
      const find = await waitFor(() => within(picks()).getByRole('searchbox', { name: 'Find a model in this list' }))
      expect(names()).toEqual(MANY.slice(0, 3).map((p) => p.name))
      act(() => { fireEvent.change(find, { target: { value: 'MODEL12' } }) })
      expect(names()).toEqual(['Qwen/acme-model12-7B-Instruct'])
      act(() => { fireEvent.change(find, { target: { value: 'special' } }) })
      expect(names()).toEqual(['someone/special-remix'])
      act(() => { fireEvent.change(find, { target: { value: 'nothing-like-this' } }) })
      expect(picks().textContent).toContain('No model in this list has “nothing-like-this” in its name')
    } finally { PICKS.coding = was }
  })

  it('a short list has no find box', async () => {
    const env = machine()
    await open(env)
    await waitFor(() => expect(names().length).toBeGreaterThan(0))
    expect(within(picks()).queryByRole('searchbox', { name: 'Find a model in this list' })).toBeNull()
  })

  it('a Hugging Face search lists repositories; one opens to its sizes; a size becomes a card that is remembered', async () => {
    const env = machine()
    await open(env)
    const box = await waitFor(() => within(picks()).getByRole('searchbox', { name: 'Search Hugging Face for a model' }))
    act(() => { fireEvent.change(box, { target: { value: 'all round 27b' } }) })
    const results = await waitFor(() => { const r = el('mh-hub-results'); expect(r).toBeTruthy(); return r }, { timeout: 3000 })
    expect(env.calls.find(([, u]) => u.startsWith('/remote/hub/search'))[1]).toBe('/remote/hub/search?q=all%20round%2027b')
    expect(results.textContent).toContain('acme/all-round-27b-GGUF')
    expect(results.textContent).toContain('9,231,356 downloads')
    act(() => { fireEvent.click(within(results).getByRole('button', { name: /acme\/all-round-27b-GGUF/ })) })
    const sizes = await waitFor(() => { const q = el('mh-hub-quants'); expect(q).toBeTruthy(); return q })
    expect(env.calls.find(([, u]) => u.startsWith('/remote/hub/files'))[1]).toBe('/remote/hub/files?repo=acme%2Fall-round-27b-GGUF')
    // GPU 1 is ticked: 79 GB free. The 154.7 GB file is said to be larger than that, the others not
    expect(within(sizes).getByRole('button', { name: /Q4_K_M · 16.6 GB/ }).textContent).not.toContain('larger')
    expect(within(sizes).getByRole('button', { name: /BF16 · 154.7 GB/ }).textContent).toContain('larger than the free memory')
    act(() => { fireEvent.click(within(sizes).getByRole('button', { name: /Q4_K_M · 16.6 GB/ })) })
    await waitFor(() => expect(env.calls.find(([m, u]) => m === 'POST' && u === '/remote/kept')[2]).toEqual(
      { host: 'rocco', name: 'acme/all-round-27b-GGUF', gguf: 'acme/all-round-27b-GGUF', ollama: null, quant: 'Q4_K_M', gb: 16.6, pictures: true }))
    const mine = await waitFor(() => { const k = el('mh-kept'); expect(k).toBeTruthy(); return k })
    const card = within(mine).getByText('all-round-27b-GGUF').closest('[data-el="mh-pick"]')
    for (const said of ['acme', 'file 16.6 GB', 'Q4_K_M', 'reads pictures', 'fits the free memory']) expect(card.textContent).toContain(said)
    // Serve pulls exactly that file
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Serve' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')[2].name).toBe('hf.co/acme/all-round-27b-GGUF:Q4_K_M'))
  })

  it('a kept model shows its size as a tag and its file type in the small line, as the other rows do', async () => {
    const env = machine({ kept: [{ name: 'acme/Coder-27B-GGUF', gguf: 'acme/Coder-27B-GGUF', ollama: null, quant: 'Q4_K_M', gb: 16.6, pictures: true }] })
    await open(env)
    const row = await waitFor(() => { const r = document.querySelector('[data-el="mh-pick"][data-name="acme/Coder-27B-GGUF"]'); expect(r).toBeTruthy(); return r })
    expect([...row.querySelectorAll('.rg-mh-size')].map((x) => x.textContent)).toEqual(['27B'])
    expect(row.querySelector('.rg-mh-fspeed').textContent).toBe('Q4_K_M · reads pictures')
  })

  it('kept models are cards on top of every tab; one that reads no pictures says so on a picture tab; Forget drops it', async () => {
    const env = machine({ kept: [{ name: 'acme/text-only-GGUF', gguf: 'acme/text-only-GGUF', ollama: null, quant: 'Q8_0', gb: 120, pictures: false }] })
    await open(env)
    await waitFor(() => expect(el('mh-kept')).toBeTruthy())
    expect(env.calls.find(([, u]) => u.startsWith('/remote/kept?host='))[1]).toBe('/remote/kept?host=rocco')
    const card = () => within(el('mh-kept')).getByText('text-only-GGUF').closest('[data-el="mh-pick"]')
    expect(card().textContent).toContain('larger than the free memory')
    expect(card().textContent).not.toContain('screenshots')
    expect(within(card()).getByRole('button', { name: 'Serve' }).disabled).toBe(false)      // your call: it is not blocked
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    await waitFor(() => expect(card().textContent).toContain('not listed as reading pictures'))
    await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: 'Forget acme/text-only-GGUF' })) })
    await waitFor(() => expect(el('mh-kept')).toBeNull())
    expect(env.calls.find(([, u]) => u === '/remote/kept/forget')[2]).toEqual({ host: 'rocco', name: 'acme/text-only-GGUF', quant: 'Q8_0' })
  })

  it('the sizes shown are those of the repository clicked last, whichever answer comes back last', async () => {
    const waiting = {}
    const env = machine({ hubFiles: (repo) => new Promise((done) => { waiting[repo] = () => done({ ...HUB.files, repo, quants: [{ quant: repo.startsWith('acme') ? 'Q4_K_M' : 'Q8_0', gb: 5 }] }) }) })
    await open(env)
    const box = await waitFor(() => within(picks()).getByRole('searchbox', { name: 'Search Hugging Face for a model' }))
    act(() => { fireEvent.change(box, { target: { value: 'all round' } }) })
    const results = await waitFor(() => { const r = el('mh-hub-results'); expect(r).toBeTruthy(); return r }, { timeout: 3000 })
    act(() => { fireEvent.click(within(results).getByRole('button', { name: /acme\/all-round-27b-GGUF/ })) })
    act(() => { fireEvent.click(within(results).getByRole('button', { name: /someone\/all-round-27b-remix-GGUF/ })) })
    await waitFor(() => expect(Object.keys(waiting)).toHaveLength(2))
    await act(async () => { waiting['someone/all-round-27b-remix-GGUF']() })
    await waitFor(() => expect(el('mh-hub-quants').textContent).toContain('someone/all-round-27b-remix-GGUF'))
    await act(async () => { waiting['acme/all-round-27b-GGUF']() })       // the first click answers late
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(el('mh-hub-quants').textContent).toContain('someone/all-round-27b-remix-GGUF')
    expect(el('mh-hub-quants').textContent).toContain('Q8_0 · 5 GB')
  })

  it('a model that could not be forgotten stays, and the page says why', async () => {
    const env = machine({ forgetFails: true, kept: [{ name: 'acme/text-only-GGUF', gguf: 'acme/text-only-GGUF', ollama: null, quant: 'Q8_0', gb: 12, pictures: false }] })
    await open(env)
    const mine = await waitFor(() => { const k = el('mh-kept'); expect(k).toBeTruthy(); return k })
    await act(async () => { fireEvent.click(within(mine).getByRole('button', { name: 'Forget acme/text-only-GGUF' })) })
    await waitFor(() => expect(within(el('mh-kept')).getByRole('alert').textContent).toContain('the lab folder is read-only'))
    expect(within(el('mh-kept')).getByText('text-only-GGUF')).toBeTruthy()
  })

  it('a model served from the list is remembered for that machine', async () => {
    const env = machine()
    await open(env)
    const card = await waitFor(() => { const c = picks().querySelector('[data-name="Qwen/acme-coder-7b"]'); expect(c).toBeTruthy(); return c })
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Serve' })) })
    await waitFor(() => expect(env.calls.find(([m, u]) => m === 'POST' && u === '/remote/kept')).toBeTruthy(), { timeout: 4000 })
    expect(env.calls.find(([m, u]) => m === 'POST' && u === '/remote/kept')[2]).toEqual(
      { host: 'rocco', name: 'Qwen/acme-coder-7b', gguf: 'acme/coder-7b-GGUF', ollama: 'acme-coder:7b', quant: 'Q8_0', gb: 10.2, pictures: false })
  })
})

describe('pausing a job to free its GPU', () => {
  const job = () => within(el('mh-gpus')).getByText(/your job/).closest('[data-el~="mh-job"]')

  it('Pause shows what would stop, the whole run by default, and where it will say why; Pause it pauses that', async () => {
    const env = machine()
    await open(env)
    act(() => { fireEvent.click(within(job()).getByRole('button', { name: 'Pause' })) })
    const box = await waitFor(() => { const b = el('mh-pause'); expect(b).toBeTruthy(); expect(b.textContent).toContain('gpu_sched.py'); return b })
    expect(env.calls.find(([, u]) => u === '/remote/machine/pause/preview')[2]).toEqual({ host: 'rocco', pid: 4242, started: '123', cmd: MINE.cmd })
    const whole = within(box).getByRole('radio', { name: /The whole run it belongs to/ })
    expect(whole.checked).toBe(true)
    expect(whole.closest('label').textContent).toContain('5 processes')
    expect(within(box).getByRole('radio', { name: /Only this process/ }).closest('label').textContent).toContain('the run it belongs to may stop')
    for (const said of ['round.log', 'server.log', '~/.traceharness-remote/paused.log', 'Claude Code on rocco']) expect(box.textContent).toContain(said)
    expect(within(box).getByText('round.log').getAttribute('data-hint')).toBe('/data/runs/round.log')      // the whole path on hover
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Pause it' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/pause')[2]).toEqual(
      { host: 'rocco', pid: 4242, started: '123', cmd: MINE.cmd, whole: true, gpus: [0], root_pid: 4200, root_started: '99' }))
    const list = await waitFor(() => { const l = el('mh-paused'); expect(l).toBeTruthy(); return l })
    expect(list.textContent).toContain('gpu_sched.py')
    expect(list.textContent).toContain('GPU 0')
    expect(list.textContent).toContain('starts again when you stop serving on GPU 0')
  })

  it('only this process can be chosen instead, and Cancel pauses nothing', async () => {
    const env = machine()
    await open(env)
    act(() => { fireEvent.click(within(job()).getByRole('button', { name: 'Pause' })) })
    let box = await waitFor(() => { const b = el('mh-pause'); expect(b.textContent).toContain('gpu_sched.py'); return b })
    act(() => { fireEvent.click(within(box).getByRole('button', { name: 'Cancel' })) })
    expect(el('mh-pause')).toBeNull()
    act(() => { fireEvent.click(within(job()).getByRole('button', { name: 'Pause' })) })
    box = await waitFor(() => { const b = el('mh-pause'); expect(b.textContent).toContain('gpu_sched.py'); return b })
    act(() => { fireEvent.click(within(box).getByRole('radio', { name: /Only this process/ })) })
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Pause it' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/pause')[2].whole).toBe(false))
  })

  it('a paused job can be started again or forgotten from the list', async () => {
    const rec = (id, gpus) => ({ id, paused_at: '2026-12-12T10:41:00-0500', gpus, scope: 'run', job: 'llama-server', root: 'python3 gpu_sched.py jobs.json', cwd: '/home/me', stopped: 5, logs: [], resumed_at: null, resumed_pid: null, error: null })
    const env = machine({ paused: [rec('p20261212-104100-1', [1]), rec('p20261212-104200-2', [0])] })
    await open(env)
    const list = await waitFor(() => { const l = el('mh-paused'); expect(l).toBeTruthy(); return l })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    await act(async () => { fireEvent.click(within(rows[0]).getByRole('button', { name: 'Resume' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/resume')[2]).toEqual({ host: 'rocco', id: 'p20261212-104100-1' }))
    await waitFor(() => expect(el('mh-paused').textContent).toContain('Started again'))
    await act(async () => { fireEvent.click(within(within(el('mh-paused')).getAllByRole('listitem')[1]).getByRole('button', { name: 'Forget' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/forget')[2]).toEqual({ host: 'rocco', id: 'p20261212-104200-2' }))
  })

  it('Stop serving starts again the jobs paused on the GPUs it frees, and only those', async () => {
    const rec = (id, gpus) => ({ id, paused_at: '2026-12-12T10:41:00-0500', gpus, scope: 'run', job: 'llama-server', root: 'python3 gpu_sched.py jobs.json', cwd: '/home/me', stopped: 5, logs: [], resumed_at: null, resumed_pid: null, error: null })
    const served = { id: 's1', host: 'rocco', gpu: { index: 1 }, gpus: [{ index: 1 }], folder: null, state: 'ready', error: null, steps: [], pulls: {}, models: [] }
    const env = machine({ paused: [rec('p20261212-104100-1', [1]), rec('p20261212-104200-2', [0])] })
    env.data['/remote/served'] = { served: [served] }
    await open(env)
    await waitFor(() => expect(el('mh-paused')).toBeTruthy())
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Stop serving' })) })
    await waitFor(() => expect(env.calls.some(([, u]) => u === '/remote/machine/resume')).toBe(true))
    expect(env.calls.filter(([, u]) => u === '/remote/machine/resume').map((c) => c[2].id)).toEqual(['p20261212-104100-1'])
  })
})

describe('starting paused jobs again on their own', () => {
  const rec = (id, gpus) => ({ id, paused_at: '2026-12-12T10:41:00-0500', gpus, scope: 'run', job: 'llama-server', root: 'python3 gpu_sched.py jobs.json', cwd: '/home/me', stopped: 5, logs: [], resumed_at: null, resumed_pid: null, error: null })
  const served = { id: 's1', host: 'rocco', gpu: { index: 1 }, gpus: [{ index: 1 }], folder: null, state: 'ready', error: null, steps: [], pulls: {}, models: [] }

  it('Stop using a job\'s model frees nothing a paused job waits for: nothing starts again', async () => {
    const used = { id: 'f1', host: 'rocco', pid: 9999, port: 8086, state: 'ready', error: null, models: ['other-model'], steps: [] }
    const env = machine({ paused: [rec('p20261212-104100-1', [1])] })
    env.data['/remote/served'] = { served: [served] }
    env.data['/remote/machine/used'] = { used: [used] }
    await open(env)
    await waitFor(() => expect(el('mh-paused')).toBeTruthy())
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b.textContent).toContain('Using'); return b })
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Stop using' })) })
    await waitFor(() => expect(env.calls.some(([, u]) => u === '/remote/machine/unuse')).toBe(true))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(env.calls.some(([, u]) => u === '/remote/machine/resume')).toBe(false)
  })

  it('a job that could not start again says why, and the others still start', async () => {
    const env = machine({ paused: [rec('p20261212-104100-1-fails', [1]), rec('p20261212-104200-2', [1])] })
    env.data['/remote/served'] = { served: [served] }
    await open(env)
    await waitFor(() => expect(el('mh-paused')).toBeTruthy())
    await act(async () => { fireEvent.click(within(el('mh-serving')).getByRole('button', { name: 'Stop serving' })) })
    await waitFor(() => expect(env.calls.filter(([, u]) => u === '/remote/machine/resume').map((c) => c[2].id)).toEqual(['p20261212-104100-1-fails', 'p20261212-104200-2']))
    await waitFor(() => expect(document.querySelector('[data-el="mh-page"]').textContent).toContain('It could not be started again: no such file'))
  })
})

describe('a model that stopped being served', () => {
  const withState = (extra, opts) => { const env = machine(opts); return { ...env, data: { ...env.data, ...extra } } }

  it('a dropped connection says why and offers Serve again on the same GPU', async () => {
    const dropped = { id: 's1', host: 'rocco', gpu: { index: 1 }, folder: '/data/models', state: 'dropped', error: 'The connection to rocco dropped, so Ollama there stopped.', steps: [], models: [], pulls: {} }
    const env = withState({ '/remote/served': { served: [dropped] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    expect(box.textContent).toContain('The connection to rocco dropped')
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Serve again' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/serve')[2]).toEqual({ host: 'rocco', gpu: 1, folder: '/data/models' }))
  })

  it('an Ollama dropped on two GPUs names both and serves again on both', async () => {
    const dropped = { id: 's1', host: 'rocco', gpu: { index: 0 }, gpus: [{ index: 0 }, { index: 1 }], folder: '/data/models', state: 'dropped', error: 'The connection to rocco dropped, so Ollama there stopped.', steps: [], models: [], pulls: {} }
    const env = withState({ '/remote/served': { served: [dropped] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    expect(box.textContent).toContain('rocco · GPUs 0 and 1')
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Serve again' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/serve')[2]).toEqual({ host: 'rocco', gpu: [0, 1], folder: '/data/models' }))
  })

  it('a model that failed its start says why and can be dismissed', async () => {
    const failed = { id: 's9', host: 'rocco', gpu: { index: 1 }, folder: null, state: 'failed', error: 'acme-coder cannot call tools here: no tool support', steps: [], models: [], pulls: {} }
    const env = withState({ '/remote/served': { served: [failed] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    expect(box.textContent).toContain('cannot call tools here')
    expect(screen.getByRole('button', { name: 'Start' }).disabled).toBe(true)
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Dismiss' })) })
    await waitFor(() => expect(env.calls.some(([, u, b]) => u === '/remote/served/stop' && b.id === 's9')).toBe(true))
  })

  it('a dropped Use it says why and offers Use it again', async () => {
    const used = { id: 'f1', host: 'rocco', pid: 4242, port: 8086, state: 'dropped', error: 'The connection to rocco dropped. Use it again to go on.', models: ['acme-coder-27b'], steps: [] }
    const env = withState({ '/remote/machine/used': { used: [used] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    expect(box.textContent).toContain('Use it again to go on')
    expect(screen.getByRole('button', { name: 'Start' }).disabled).toBe(true)
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Use it again' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/use')[2]).toEqual({ host: 'rocco', pid: 4242, port: 8086 }))
  })

  it('while a job\'s model is in use, Serve waits and says why', async () => {
    const used = { id: 'f1', host: 'rocco', pid: 4242, port: 8086, state: 'ready', error: null, models: ['acme-coder-27b'], steps: [] }
    const env = withState({ '/remote/machine/used': { used: [used] } })
    await open(env)
    const picks = await waitFor(() => { const p = el('mh-picks'); expect(p.textContent).toContain('acme-coder-7b'); return p })
    expect(within(picks).getAllByRole('button', { name: 'Serve' }).every((b) => b.disabled)).toBe(true)
    expect(picks.textContent).toContain('To serve another model from this list, stop using this one first')
  })

  it('the model in use shows where it is: on its GPU\'s card, at the top of the models, and as the run\'s machine', async () => {
    const used = { id: 'f1', host: 'rocco', pid: 4242, port: 8086, state: 'ready', error: null, models: ['acme-coder-27b'], steps: [] }
    const env = withState({ '/remote/machine/used': { used: [used] } })
    const gpus = await open(env)
    const g0 = within(gpus).getAllByRole('listitem').filter((li) => li.dataset.el === 'mh-gpu')[0]
    // GPU 0 holds the job (pid 4242) whose model the runs use, though GPU 1 is the one ticked
    const job = await waitFor(() => { const j = g0.querySelector('[data-el~="mh-job"][data-in-use]'); expect(j).toBeTruthy(); return j })
    expect(job.textContent).toContain('Serving acme-coder-27b')
    expect(job.textContent).toContain('runs here use it')
    expect(within(job).queryByRole('button', { name: 'Use it' })).toBeNull()
    expect(within(job).getByRole('button', { name: 'Stop using' })).toBeTruthy()
    const now = await waitFor(() => { const n = el('mh-in-use'); expect(n).toBeTruthy(); return n })
    expect(now.closest('[data-el~="mh-picks"]')).toBeTruthy()
    expect(now.textContent).toContain('rocco/acme-coder-27b')
    expect(now.textContent).toContain('GPU 0')
    expect(now.textContent).toContain('ready for runs')
    expect(document.querySelector('.rg-mh-side').textContent).toContain('rocco, GPU 0')
    // said on the card and at the top of the models, not a third time in a line under the GPUs
    expect(screen.getAllByRole('button', { name: 'Stop using' })).toHaveLength(2)
    expect(el('mh-serving')).toBeNull()
    await act(async () => { fireEvent.click(within(now).getByRole('button', { name: 'Stop using' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/machine/unuse')[2]).toEqual({ id: 'f1' }))
  })

  it('a model already in the folder is listed as not checked, and is not offered for runs', async () => {
    const served = { id: 's1', host: 'rocco', gpu: { index: 1 }, folder: '/data/models', state: 'ready', error: null, steps: [], pulls: {}, models: [{ name: 'acme-old:7b', tools: 'not checked' }] }
    const env = withState({ '/remote/served': { served: [served] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    expect(within(box).getByText('acme-old:7b').closest('[data-el="mh-model"]').textContent).toContain('downloaded')
    expect(screen.getByRole('button', { name: 'Start' }).disabled).toBe(true)
  })

  const PULL = 'hf.co/unsloth/Qwen3.8-27B-GGUF:Q4_K_M'
  const busyServe = (pct) => ({ id: 's1', host: 'rocco', gpu: { index: 1 }, gpus: [{ index: 1 }], folder: null, state: 'ready', error: null, steps: [],
    models: [{ name: 'qwen2.5-coder:7b', size: 4.7e9, tools: 'ok' }, { name: 'llama3.2-vision:11b', size: 7.8e9, tools: 'checking' },
      { name: 'qwen3:8b', size: 5.2e9, tools: 'not checked' }, { name: 'tiny:1b', size: 1.3e9, tools: 'It answered without calling the tool it was given.' }],
    pulls: { [PULL]: { name: PULL, state: 'pulling', status: 'pulling sha256:ab12', completed: pct * 166e6, total: 16.6e9, error: null } } })

  it('a download shows its progress, and the panel stays on screen every time it is read again', async () => {
    let pct = 14
    const env = withState({ '/remote/served': { served: [busyServe(14)] } }, { servedList: () => { pct += 10; return [busyServe(pct)] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    expect(box.querySelector('[data-el="mh-serving-head"]').textContent).toContain('Serving on rocco · GPU 1')
    const pull = () => el('mh-pull')
    expect(pull().textContent).toContain('Qwen3.8-27B-GGUF')
    expect(pull().textContent).toContain('14% · 2.3 of 16.6 GB')
    expect(pull().querySelector('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('14')
    // the blink was the panel leaving the page while it was read again: watch for that across two reads
    let left = 0
    const watch = new MutationObserver(() => { if (!document.querySelector('[data-el~="mh-serving"]')) left += 1 })
    watch.observe(document.body, { childList: true, subtree: true })
    await waitFor(() => expect(Number(pull().querySelector('[role="progressbar"]').getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(34), { timeout: 5000 })
    watch.disconnect()
    expect(left).toBe(0)
    const now = pull().querySelector('[role="progressbar"]').getAttribute('aria-valuenow')
    expect(pull().textContent).toContain(`${now}% · `)
  })

  it('a download that failed says why and can be tried again', async () => {
    const failed = { ...busyServe(14), models: [], pulls: { [PULL]: { name: PULL, state: 'failed', status: 'pulling 5fcd', completed: 17.4e9, total: 17.5e9,
      error: "Ollama: file does not exist. Hugging Face's listing for this size can name a file it does not serve; another size of the same model may download." } } }
    const env = withState({ '/remote/served': { served: [failed] } })
    await open(env)
    const row = await waitFor(() => { const r = el('mh-pull'); expect(r).toBeTruthy(); return r })
    expect(within(row).getByRole('alert').textContent).toContain('another size of the same model may download')
    expect(row.querySelector('[role="progressbar"]')).toBeNull()
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: `Try ${PULL} again` })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')[2]).toEqual({ id: 's1', name: PULL }))
  })

  it('each model says where it stands, and one that is only downloaded or failed its check can be tried for runs', async () => {
    const env = withState({ '/remote/served': { served: [busyServe(14)] } })
    await open(env)
    const box = await waitFor(() => { const b = el('mh-serving'); expect(b).toBeTruthy(); return b })
    const row = (name) => within(box).getByText(name).closest('[data-el="mh-model"]')
    expect(row('qwen2.5-coder:7b').textContent).toContain('ready for runs')
    expect(row('qwen2.5-coder:7b').textContent).toContain('4.7 GB')
    expect(within(row('qwen2.5-coder:7b')).queryByRole('button')).toBeNull()
    expect(row('llama3.2-vision:11b').textContent).toContain('checking it can call tools')
    expect(row('qwen3:8b').textContent).toContain('downloaded')
    expect(row('tiny:1b').textContent).toContain('It answered without calling the tool it was given.')
    await act(async () => { fireEvent.click(within(row('qwen3:8b')).getByRole('button', { name: 'Use qwen3:8b for runs' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/remote/served/pull')[2]).toEqual({ id: 's1', name: 'qwen3:8b' }))
    await act(async () => { fireEvent.click(within(row('tiny:1b')).getByRole('button', { name: 'Try tiny:1b again' })) })
    await waitFor(() => expect(env.calls.filter(([, u]) => u === '/remote/served/pull').map((c) => c[2].name)).toEqual(['qwen3:8b', 'tiny:1b']))
  })
})

describe('the machine badge', () => {
  it('lists the machines used before without asking any of them anything; their GPUs are the top bar\'s Machines', async () => {
    localStorage.setItem(MACHINES_KEY, JSON.stringify([{ host: 'rocco', folder: '/data/lab' }]))
    const env = machine()
    renderRig('#/rig/workspaces', env)
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    expect(screen.getByRole('menuitem', { name: 'rocco · /data/lab' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /GPUs and runs|Serve a model/ })).toBeNull()
    expect(env.calls.some(([, u]) => u.startsWith('/remote/machine'))).toBe(false)
  })

  it('Machines in the top bar opens the machine looked at last', async () => {
    localStorage.setItem('rig.machine.pages', JSON.stringify(['rocco']))
    renderRig('#/rig/workspaces', machine())
    const place = await waitFor(() => { const b = document.querySelector('[data-el="topbar"] [data-el~="nav-machines"]'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(place) })
    await waitFor(() => expect(location.hash).toContain('machine:rocco'))
  })
})

/* The stream of one run, driven by hand (the rig's own stub has no addEventListener). */
class FakeES {
  constructor(url) { this.url = url; this.listeners = {}; FakeES.instances.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  emit(data) { if (this.onmessage) this.onmessage({ data: JSON.stringify(data) }) }
}
FakeES.instances = []

function running({ calls = [], dataset = 'lab' } = {}) {
  if (dataset) localStorage.setItem('rig.machine.dataset', dataset)
  const base = machine({ calls })
  const served = { id: 's1', host: 'rocco', gpu: { index: 1 }, state: 'ready', steps: [], pulls: {}, models: [{ name: 'acme-coder-7b', tools: 'ok' }] }
  const data = { ...base.data, '/remote/served': { served: [served] } }
  let job = null
  let live = []
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const body = opts.body ? JSON.parse(opts.body) : null
    if (u === '/jobs' && opts.method === 'POST') {
      calls.push(['POST', u, body])
      job = { id: 'j1', status: 'running', out: body.out, tasks: body.tasks, repeats: body.repeats, total: 2, done: 0, running: [], results: [], errors: [] }
      return json(job)
    }
    if (u === '/jobs') return json(job ? [job] : [])
    if (u.startsWith('/live')) return json(live)
    return base.fetchImpl(url, opts)
  })
  const step = (fn) => { const r = fn({ job, live }); job = r.job || job; live = r.live || live }
  return { data, fetchImpl, calls, step }
}

describe('runs on a machine', () => {
  it('Start posts the served model, the harness inline and one run at a time, under <model>-<date>', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-08T12:00:00'))
    const env = running()
    await open(env)
    const start = await waitFor(() => { const b = screen.getByRole('button', { name: 'Start' }); expect(b.disabled).toBe(false); return b })
    expect(screen.getByRole('textbox', { name: 'Output name' }).value).toBe('acme-coder-7b-20261208')
    await act(async () => { fireEvent.click(start) })
    await waitFor(() => expect(env.calls.find(([m, u]) => m === 'POST' && u === '/jobs')).toBeTruthy())
    expect(env.calls.find(([m, u]) => m === 'POST' && u === '/jobs')[2]).toEqual({
      out: 'acme-coder-7b-20261208', models: ['rocco/acme-coder-7b'], harnesses: ['built_h1'],
      harness_inline: { built_h1: { id: 'built_h1' } }, tasks: ['t1', 't2'], repeats: 1, parallel: 1 })
    vi.useRealTimers()
  })

  /** `running()` with no dataset chosen yet, two tasks of a set beside the lab's, and the routes the ways in use. */
  function withSets({ imported = true } = {}) {
    const env = running({ dataset: null })
    const ov = env.data['/overview']
    const extra = [{ id: 'humaneval_000', title: 'double: twice x', suite: 'imported', set: 'humaneval' }, { id: 'humaneval_001', title: 'last', suite: 'imported', set: 'humaneval' }]
    let have = imported
    const headers = []
    const tasks = () => [...ov.tasks, ...(have ? extra : [])]
    const data = { ...env.data, '/overview': { ...ov, tasks: tasks() }, '/remote/hosts': { aliases: ['rocco', 'gpu1'], patterns: [] } }
    const fetchImpl = vi.fn(async (url, opts = {}) => {
      const u = String(url).replace(/^\/api/, '')
      const body = opts.body ? JSON.parse(opts.body) : null
      if (u === '/task-sets') return json({ sets: [], max_zip: 1400000, hub: [{ dataset: 'openai/openai_humaneval', label: 'HumanEval', set: 'humaneval', have }] })
      if (u.startsWith('/task-sets/hub/search')) return json({ datasets: [{ id: 'acme/func-bench', downloads: 1200 }, { id: 'acme/agent-traces', downloads: 90 }] })
      if (u.startsWith('/task-sets/hub/check')) {
        return json(u.includes('agent-traces') ? { dataset: 'acme/agent-traces', runnable: false, columns: ['messages'], why: 'Its rows are not tasks to run: it holds messages.' }
          : { dataset: 'acme/func-bench', runnable: true, config: 'default', split: 'test', rows: 164, columns: ['prompt', 'test', 'entry_point'],
            suggested: false, code: 'def check(candidate):\n    assert candidate(3) == 6', code_of: 'Bench/0' })
      }
      if (u === '/task-sets/hub' && opts.method === 'POST') { env.calls.push(['POST', u, body]); have = true; return json({ id: 'humaneval', tasks: 2 }) }
      if (u === '/task-sets/import' && opts.method === 'POST') { env.calls.push(['POST', u, body]); headers.push(opts.headers || {}); return json({ detail: 'adder: issue.md is missing' }, 400) }
      if (u === '/task-sets/remote' && opts.method === 'POST') { env.calls.push(['POST', u, body]); have = true; return json({ id: 'humaneval', tasks: 2 }) }
      if (u === '/overview') return json({ ...ov, tasks: tasks() })
      return env.fetchImpl(url, opts)
    })
    return { ...env, data, fetchImpl, headers }
  }
  const from = () => within(el('mh-tasks-from'))
  const way = (name) => { act(() => { fireEvent.click(from().getByRole('button', { name })) }); act(() => { fireEvent.click(from().getByRole('checkbox', { name: /I trust the one/ })) }) }

  it('lists no task until a dataset is chosen; a chosen one is one line with its count, and Choose tasks lists them', async () => {
    const env = withSets()
    await open(env)
    await waitFor(() => expect(from().getByRole('button', { name: 'Use humaneval' })).toBeTruthy())
    expect(el('mh-run').querySelector('[data-el="mh-tasks"]')).toBeNull()
    expect(el('mh-run').textContent).not.toContain('humaneval_000')
    expect(screen.getByRole('button', { name: 'Start' }).disabled).toBe(true)
    expect(el('mh-run-why').textContent).toBe('Choose a dataset for the runs.')
    expect(from().getByRole('button', { name: 'Use TraceHarness sample tasks' })).toBeTruthy()
    act(() => { fireEvent.click(from().getByRole('button', { name: 'Use humaneval' })) })
    expect(el('mh-tasks-from').textContent).toContain('humaneval · 2 tasks')
    expect(el('mh-tasks-count').textContent).toBe('All 2 tasks will run')
    expect(el('mh-run').querySelectorAll('.rg-mh-task')).toHaveLength(0)
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Choose tasks' })) })
    expect([...el('mh-run').querySelectorAll('.rg-mh-task')].map((x) => x.textContent)).toEqual(['humaneval_000double: twice x', 'humaneval_001last'])
    act(() => { fireEvent.click(within(el('mh-run')).getByRole('checkbox', { name: /humaneval_001/ })) })
    expect(el('mh-tasks-count').textContent).toBe('1 of 2 tasks will run')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start' })) })
    await waitFor(() => expect(env.calls.find(([m, u]) => m === 'POST' && u === '/jobs')[2].tasks).toEqual(['humaneval_000']))
    expect(localStorage.getItem('rig.machine.dataset')).toBe('humaneval')
  })

  it('Hugging Face: a search, a check that says a dataset of runs is not tasks, and Import brings a task dataset in and chooses it', async () => {
    const env = withSets({ imported: false })
    await open(env)
    await waitFor(() => expect(from().getByRole('button', { name: 'Hugging Face' })).toBeTruthy())
    way('Hugging Face')
    fireEvent.change(from().getByRole('textbox', { name: 'Search Hugging Face' }), { target: { value: 'bench' } })
    await act(async () => { fireEvent.click(from().getByRole('button', { name: 'Search' })) })
    await waitFor(() => expect(el('mh-way-hub').querySelectorAll('[data-el="mh-hub-row"]')).toHaveLength(2))
    await act(async () => { fireEvent.click(from().getByRole('button', { name: 'Check acme/agent-traces' })) })
    await waitFor(() => expect(el('mh-way-hub').textContent).toContain('not tasks to run'))
    await act(async () => { fireEvent.click(from().getByRole('button', { name: 'Check acme/func-bench' })) })
    const imp = await waitFor(() => from().getByRole('button', { name: 'Import acme/func-bench' }))
    // before anything comes in: the code it would run here, open, and a word that it is not a suggested benchmark
    expect(el('mh-hub-code').open).toBe(true)
    expect(el('mh-hub-code').textContent).toContain('assert candidate(3) == 6')
    expect(el('mh-hub-code').textContent).toContain('(Bench/0)')
    expect(el('mh-hub-unvetted').textContent).toContain('Not one of the suggested benchmarks')
    await act(async () => { fireEvent.click(imp) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/task-sets/hub')[2]).toEqual({ dataset: 'acme/func-bench', limit: 20, trusted: true }))
    await waitFor(() => expect(el('mh-tasks-from').textContent).toContain('humaneval · 2 tasks'))
  })

  it('nothing is brought in until its code is said to be trusted', async () => {
    const env = withSets({ imported: false })
    await open(env)
    await waitFor(() => expect(from().getByRole('button', { name: 'This computer' })).toBeTruthy())
    act(() => { fireEvent.click(from().getByRole('button', { name: 'This computer' })) })
    fireEvent.change(from().getByRole('textbox', { name: 'Folder on this computer' }), { target: { value: '~/my-tasks' } })
    expect(from().getByRole('button', { name: 'Import the folder' }).disabled).toBe(true)
    act(() => { fireEvent.click(from().getByRole('checkbox', { name: /I trust the one/ })) })
    expect(from().getByRole('button', { name: 'Import the folder' }).disabled).toBe(false)
  })

  it('a zip that is refused says why, and nothing is chosen', async () => {
    const env = withSets({ imported: false })
    await open(env)
    await waitFor(() => expect(from().getByRole('button', { name: 'This computer' })).toBeTruthy())
    way('This computer')
    const file = new File([new Uint8Array([80, 75, 3, 4])], 'my tasks.zip', { type: 'application/zip' })
    await act(async () => { fireEvent.change(from().getByLabelText('Zip of task folders'), { target: { files: [file] } }) })
    expect(from().getByRole('textbox', { name: 'Name for these tasks' }).value).toBe('my_tasks')
    await act(async () => { fireEvent.click(from().getByRole('button', { name: 'Import the zip' })) })
    await waitFor(() => expect(from().getByRole('alert').textContent).toContain('issue.md is missing'))
    const sent = env.calls.find(([, u]) => u === '/task-sets/import')[2]
    expect(sent).toMatchObject({ name: 'my_tasks', filename: 'my tasks.zip', zip_b64: 'UEsDBA==', trusted: true })
    // a console reachable beyond this computer wants the pause token this tab was given, as every other write does
    sessionStorage.setItem('traceharness.pauseToken', 'tok-9')
    await act(async () => { fireEvent.click(from().getByRole('button', { name: 'Import the zip' })) })
    await waitFor(() => expect(env.headers.at(-1)).toMatchObject({ 'X-Pause-Token': 'tok-9' }))
    sessionStorage.removeItem('traceharness.pauseToken')
    expect(el('mh-run').querySelector('[data-el="mh-tasks"]')).toBeNull()
  })

  it('a machine over SSH: its folder of task folders is brought in by the machine of the SSH config picked', async () => {
    const env = withSets({ imported: false })
    await open(env)
    await waitFor(() => expect(from().getByRole('button', { name: 'A machine (SSH)' })).toBeTruthy())
    way('A machine (SSH)')
    const ssh = await waitFor(() => { const w = el('mh-way-ssh'); expect(within(w).getByRole('combobox', { name: 'Machine' }).value).toBe('rocco'); return w })
    fireEvent.change(within(ssh).getByRole('combobox', { name: 'Machine' }), { target: { value: 'gpu1' } })
    fireEvent.change(within(ssh).getByRole('textbox', { name: 'Folder on that machine' }), { target: { value: '/scratch/me/my-tasks' } })
    expect(within(ssh).getByRole('textbox', { name: 'Name for these tasks' }).value).toBe('my_tasks')
    await act(async () => { fireEvent.click(within(ssh).getByRole('button', { name: 'Import from the machine' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/task-sets/remote')[2]).toEqual({ name: 'my_tasks', host: 'gpu1', folder: '/scratch/me/my-tasks', trusted: true }))
    await waitFor(() => expect(el('mh-tasks-from').textContent).toContain('humaneval · 2 tasks'))
  })

  it('each task gets a row: queued, then running with its steps as they are written, then done', async () => {
    const env = running()
    await open(env)
    const start = await waitFor(() => { const b = screen.getByRole('button', { name: 'Start' }); expect(b.disabled).toBe(false); return b })
    FakeES.instances = []
    vi.stubGlobal('EventSource', FakeES)
    await act(async () => { fireEvent.click(start) })
    const rows = await waitFor(() => { const r = document.querySelectorAll('[data-el~="mh-row"]'); expect(r).toHaveLength(2); return r })
    expect([...rows].map((r) => r.dataset.state)).toEqual(['queued', 'queued'])
    env.step(({ job }) => ({ live: [{ dir: job.out, run_id: 'r1', task_id: 't1', repeat_index: 0, state: 'running' }] }))
    const row = await waitFor(() => { const r = document.querySelector('[data-el~="mh-row"][data-state="running"]'); expect(r).toBeTruthy(); return r }, { timeout: 5000 })
    const es = await waitFor(() => { expect(FakeES.instances.length).toBeGreaterThan(0); return FakeES.instances.at(-1) })
    expect(es.url).toContain('/r1/stream')
    act(() => { es.emit({ seq: 2, span: 'execute_tool', 'gen_ai.tool.name': 'read_file', args: "{'path': 'pkg/rows.py'}", status: 'ok' }) })
    await waitFor(() => expect(row.textContent).toContain('read_file'))
    env.step(({ job }) => ({ job: { ...job, status: 'finished', done: 2, results: [
      { run_id: 'r1', task: 't1', repeat: 0, hidden_pass: true, steps: 6, model: 'rocco/acme-coder-7b', harness: 'built_h1' },
      { run_id: 'r2', task: 't2', repeat: 0, hidden_pass: false, steps: 30, model: 'rocco/acme-coder-7b', harness: 'built_h1' }] },
    live: [] }))
    await waitFor(() => expect([...document.querySelectorAll('[data-el~="mh-row"]')].map((r) => r.dataset.state)).toEqual(['pass', 'fail']), { timeout: 5000 })
  })

  it('Start waits for a served model, and for the coding field', async () => {
    const env = machine()
    await open(env)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' }).disabled).toBe(true))
    expect(el('mh-run').textContent).toContain('Serve a model above')
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Computer use' })) })
    expect(el('mh-run').textContent).toContain('later project')
  })
})

const TASKS = Array.from({ length: 15 }, (_, i) => `miniwob.task-${String(i + 1).padStart(2, '0')}`)
const SETUP = { ready: true, why: null, benchmarks: [
  { id: 'miniwob', label: 'MiniWoB++ (practice web pages)', tasks: TASKS, max_steps: 10 },
  { id: 'workarena_l1', label: 'WorkArena L1 (ServiceNow)', tasks: ['workarena.servicenow.all-menu'], max_steps: 15 }] }

// the episode being watched: its steps grow as the run's row for it does
const episodeOf = (run) => {
  const row = (run.episodes || [])[0] || { steps: 0, state: 'running' }
  return { run: 1, task: 'miniwob.task-01', state: row.state, reward: row.state === 'pass' ? 1 : null, error: null,
    steps: Array.from({ length: row.steps }, (_, n) => ({ n, action: `click('${n + 5}')`, think: `thought ${n}`, url: 'miniwob/x.html', error: '', input_tokens: 1200 + n, output_tokens: 30 })) }
}

function browser({ setup = SETUP, calls = [], going = null } = {}) {
  const base = running({ calls })
  let run = going
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const body = opts.body ? JSON.parse(opts.body) : null
    if (u === '/browser/setup') return json(setup)
    if (u === '/browser/runs' && opts.method === 'POST') {
      calls.push(['POST', u, body])
      run = { id: 'b1', model: body.model, state: 'running', out: body.out, total: body.tasks.length * body.runs, done: 0, passed: 0, errors: 0, error: null,
        episodes: [], kept: null, keep_on: body.keep_on || null }
      return json(run)
    }
    if (u === '/browser/runs') return json({ runs: run ? [run] : [] })
    if (u.startsWith('/browser/runs/episode?')) { calls.push(['GET', u, null]); return json(episodeOf(run)) }
    if (u === '/browser/runs/stop') { calls.push(['POST', u, body]); run = { ...run, state: 'stopped' }; return json({ stopped: true }) }
    return base.fetchImpl(url, opts)
  })
  const step = (fn) => { run = fn(run) }
  return { data: base.data, fetchImpl, calls, step }
}

describe('browser-use runs on a machine', () => {
  it('without the agent\'s Python set up, the Browser use tab says what to set and offers no Start', async () => {
    const env = browser({ setup: { ready: false, why: 'Set TRACEHARNESS_BROWSER_PYTHON to a Python that has agentlab and browsergym', benchmarks: [] } })
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    await waitFor(() => expect(el('mh-run').textContent).toContain('TRACEHARNESS_BROWSER_PYTHON'))
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
  })

  it('Start sends the served model, the benchmark, the first 12 tasks three times each, and shows the run as it goes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-10T12:00:00'))
    const env = browser()
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    const start = await waitFor(() => { const b = screen.getByRole('button', { name: 'Start' }); expect(b.disabled).toBe(false); return b })
    expect(el('mh-run').textContent).toContain('MiniWoB++ (practice web pages)')
    // 125 chips would bury the Start button: they wait folded under the two quick picks
    expect(el('mh-run').querySelector('details:not([open]) .rg-an-tchips')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Output name' }).value).toBe('miniwob-acme-coder-7b-20261210')
    expect(screen.getByRole('textbox', { name: 'Folder on rocco for a copy' }).value).toBe('')
    expect(el('mh-browser-keep').textContent).toContain('saved on this computer only')
    await act(async () => { fireEvent.click(start) })
    await waitFor(() => expect(env.calls.find(([m, u]) => m === 'POST' && u === '/browser/runs')).toBeTruthy())
    expect(env.calls.find(([m, u]) => m === 'POST' && u === '/browser/runs')[2]).toEqual({
      model: 'rocco/acme-coder-7b', benchmark: 'miniwob', tasks: TASKS.slice(0, 12), runs: 3, temperature: 1,
      out: 'miniwob-acme-coder-7b-20261210', at_once: 4 })
    vi.useRealTimers()
    env.step((r) => ({ ...r, done: 5, passed: 4 }))
    await waitFor(() => expect(el('mh-browser-progress').textContent).toContain('5 of 36 episodes'), { timeout: 5000 })
    expect(el('mh-browser-progress').textContent).toContain('4 passed')
    expect(screen.getByRole('button', { name: 'Open the dataset' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop the run' })) })
    await waitFor(() => expect(env.calls.find(([, u]) => u === '/browser/runs/stop')[2]).toEqual({ id: 'b1' }))
  })

  it('each episode is a row, and clicking one shows its steps and the screen the agent saw, as they come', async () => {
    const env = browser()
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    const start = await waitFor(() => { const b = screen.getByRole('button', { name: 'Start' }); expect(b.disabled).toBe(false); return b })
    await act(async () => { fireEvent.click(start) })
    env.step((r) => ({ ...r, episodes: [
      { run: 1, task: 'miniwob.task-01', state: 'running', steps: 2, last: "click('6')" },
      { run: 1, task: 'miniwob.task-02', state: 'pass', steps: 3, last: "click('9')" }] }))
    const rows = await waitFor(() => { const r = document.querySelectorAll('[data-el~="mh-browser-row"]'); expect(r).toHaveLength(2); return r }, { timeout: 5000 })
    expect([...rows].map((r) => r.dataset.state)).toEqual(['running', 'pass'])
    expect(rows[0].textContent).toContain('task-01')
    expect(rows[0].textContent).toContain("click('6')")
    await act(async () => { fireEvent.click(within(rows[0]).getByRole('button', { name: /Watch/ })) })
    const dlg = await waitFor(() => { const d = el('mh-browser-episode'); expect(d).toBeTruthy(); return d })
    const stepButtons = () => within(dlg).getAllByRole('button', { name: /^Step \d+/ })
    await waitFor(() => expect(stepButtons()).toHaveLength(2))
    // it follows the newest step: its screenshot and what the model thought
    const shot = () => dlg.querySelector('img')
    expect(shot().getAttribute('src')).toBe('/api/browser/runs/screen?id=b1&run=1&task=miniwob.task-01&step=1')
    expect(dlg.textContent).toContain('thought 1')
    env.step((r) => ({ ...r, episodes: [{ ...r.episodes[0], steps: 3, last: "click('7')" }, r.episodes[1]] }))
    await waitFor(() => expect(shot().getAttribute('src')).toContain('step=2'), { timeout: 6000 })
    // picking an earlier step stops following: a newer step arrives and the picked one stays
    act(() => { fireEvent.click(stepButtons()[0]) })
    expect(shot().getAttribute('src')).toContain('step=0')
    expect(dlg.textContent).toContain('thought 0')
    expect(stepButtons()[0].getAttribute('aria-pressed')).toBe('true')
    env.step((r) => ({ ...r, episodes: [{ ...r.episodes[0], steps: 4, last: "click('8')" }, r.episodes[1]] }))
    await waitFor(() => expect(stepButtons()).toHaveLength(4), { timeout: 6000 })
    expect(shot().getAttribute('src')).toContain('step=0')
    act(() => { fireEvent.click(within(dlg).getByRole('button', { name: 'Follow the newest step' })) })
    expect(shot().getAttribute('src')).toContain('step=3')
    // a screenshot that is not on disk yet says so, and is tried again when the next step comes
    act(() => { fireEvent.error(shot()) })
    expect(dlg.querySelector('img')).toBeNull()
    expect(dlg.textContent).toContain('The screenshot of this step is not saved yet')
    env.step((r) => ({ ...r, episodes: [{ ...r.episodes[0], steps: 5 }, r.episodes[1]] }))
    await waitFor(() => expect(shot() && shot().getAttribute('src')).toContain('step=4'), { timeout: 6000 })
    // when the episode ends, its steps are read once more, so the last page is listed
    const before = env.calls.filter(([m, u]) => m === 'GET' && u.startsWith('/browser/runs/episode?')).length
    env.step((r) => ({ ...r, episodes: [{ ...r.episodes[0], state: 'pass', steps: 6 }, r.episodes[1]] }))
    await waitFor(() => expect(stepButtons()).toHaveLength(6), { timeout: 6000 })
    expect(env.calls.filter(([m, u]) => m === 'GET' && u.startsWith('/browser/runs/episode?')).length).toBeGreaterThan(before)
  }, 40000)

  it('Start cannot be pressed twice, nor while a run on this machine is going', async () => {
    const env = browser()
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    const start = await waitFor(() => { const b = screen.getByRole('button', { name: 'Start' }); expect(b.disabled).toBe(false); return b })
    await act(async () => { fireEvent.click(start); fireEvent.click(start) })
    await waitFor(() => expect(el('mh-run-why').textContent).toContain('A run is going on this machine'), { timeout: 5000 })
    expect(env.calls.filter(([m, u]) => m === 'POST' && u === '/browser/runs')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Start' }).disabled).toBe(true)
  })

  it('an agent that lists no benchmark says so; the page stays up', async () => {
    const env = browser({ setup: { ready: true, why: null, benchmarks: [] } })
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    await waitFor(() => expect(el('mh-run').textContent).toContain('lists no benchmark'))
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
  })

  it('the episodes fill the main card, the run is still shown after a reload, and it says where it is saved', async () => {
    const going = { id: 'b9', model: 'rocco/acme-coder-7b', state: 'running', out: 'web-runs', total: 6, done: 2, passed: 1, errors: 0, error: null,
      episodes: [{ run: 1, task: 'miniwob.task-01', state: 'pass', steps: 2, last: "click('6')" }],
      keep_on: { host: 'rocco', folder: '/data/lab' }, kept: { host: 'rocco', path: '/data/lab/incoming/browser/web-runs', imported: true, error: null } }
    const env = browser({ going })
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    const live = await waitFor(() => { const l = el('mh-browser-live'); expect(l.textContent).toContain('2 of 6 episodes'); return l }, { timeout: 5000 })
    expect(live.closest('.rg-mh-main')).toBeTruthy()
    expect(live.querySelectorAll('[data-el~="mh-browser-row"]')).toHaveLength(1)
    expect(live.textContent).toContain('A copy is on rocco: /data/lab/incoming/browser/web-runs, and it is a dataset there too.')
    // the harness card gives way to the run on this tab only
    expect(screen.queryByRole('radiogroup', { name: 'Harness' })).toBeNull()
  })

  it('Start asks for a copy on the machine when the console knows its lab folder there', async () => {
    localStorage.setItem(MACHINES_KEY, JSON.stringify([{ host: 'rocco', folder: '/data/lab' }]))
    const env = browser()
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    const start = await waitFor(() => { const b = screen.getByRole('button', { name: 'Start' }); expect(b.disabled).toBe(false); return b })
    const box = screen.getByRole('textbox', { name: 'Folder on rocco for a copy' })
    expect(box.value).toBe('/data/lab')
    // another folder can be typed, and is remembered for this machine
    act(() => { fireEvent.change(box, { target: { value: '/data/other' } }) })
    await act(async () => { fireEvent.click(start) })
    const sent = await waitFor(() => { const c = env.calls.find(([m, u]) => m === 'POST' && u === '/browser/runs'); expect(c).toBeTruthy(); return c[2] })
    expect(sent.keep_on).toEqual({ host: 'rocco', folder: '/data/other' })
    expect(JSON.parse(localStorage.getItem(MACHINES_KEY))[0]).toEqual({ host: 'rocco', folder: '/data/other' })
  })

  it('another benchmark and its tasks can be picked, and how many runs each', async () => {
    const env = browser()
    await open(env)
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Browser use' })) })
    await waitFor(() => expect(screen.getByRole('button', { name: /WorkArena/ })).toBeTruthy())
    act(() => { fireEvent.click(screen.getByRole('button', { name: /WorkArena/ })) })
    const runs = screen.getByRole('spinbutton', { name: 'Runs per task' })
    act(() => { fireEvent.change(runs, { target: { value: '5' } }); fireEvent.blur(runs) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start' })) })
    const sent = await waitFor(() => { const c = env.calls.find(([m, u]) => m === 'POST' && u === '/browser/runs'); expect(c).toBeTruthy(); return c[2] })
    expect([sent.benchmark, sent.tasks, sent.runs]).toEqual(['workarena_l1', ['workarena.servicenow.all-menu'], 5])
  })
})

