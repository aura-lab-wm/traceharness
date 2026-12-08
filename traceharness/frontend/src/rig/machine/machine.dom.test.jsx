// @vitest-environment jsdom
/* A machine's page (docs/REMOTE.md): its GPUs and the jobs on them, Stop and Use it on your own, the models that fit
   per field, and Serve. Every value here is invented. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../test/rig-testing'
import { MACHINES_KEY } from '../remote/remoteApi'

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
const CATALOG = { harnesses: [{ id: 'claude_code', name: 'Claude Code', hash: 'h1', blocks: [{ type: 'prompt', text: 'x' }], summary: 's' }] }

function machine({ status = TWO_GPUS, calls = [] } = {}) {
  const data = { ...rigFixture(), '/remote/here': { remote: null }, '/remote/hosts': { aliases: ['rocco'], patterns: [] },
    '/remote/served': { served: [] }, '/remote/machine/used': { used: [] }, '/blocks/catalog': CATALOG }
  let served = null
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const body = opts.body ? JSON.parse(opts.body) : null
    calls.push([opts.method || 'GET', u, body])
    if (u === '/remote/machine') return json(status)
    if (u === '/remote/machine/picks') return json({ picks: PICKS[body.field] || [], free_gb: body.free_gb })
    if (u === '/remote/machine/stop') return json({ stopped: true })
    if (u === '/remote/machine/use') return json({ id: 'f1', host: 'rocco', state: 'ready', models: ['acme-coder-27b'], error: null, steps: [] })
    if (u === '/remote/serve') { served = { id: 's1', host: 'rocco', gpu: { index: body.gpu }, state: 'ready', steps: [], models: [], pulls: {} }; return json(served) }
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

  it('says plainly when nothing fits anywhere, and offers no Serve', async () => {
    const env = machine({ status: FULL })
    await open(env)
    await waitFor(() => expect(el('mh-picks').textContent).toContain('Nothing fits on rocco right now'))
    expect(screen.queryByRole('button', { name: 'Serve' })).toBeNull()
    expect(env.calls.some(([, u]) => u === '/remote/machine/picks')).toBe(false)
  })
})

describe('the machine badge', () => {
  it('lists this computer and the machines used before, without asking the server anything', async () => {
    localStorage.setItem(MACHINES_KEY, JSON.stringify([{ host: 'rocco', folder: '/data/lab' }]))
    const env = machine()
    renderRig('#/rig/workspaces', env)
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    expect(screen.getByRole('menuitem', { name: "This computer's page" })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: "rocco's page" })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /Serve a model/ })).toBeNull()
    expect(env.calls.some(([, u]) => u.startsWith('/remote/machine'))).toBe(false)
  })
})
