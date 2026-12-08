// @vitest-environment jsdom
/* Working on another machine over SSH (docs/REMOTE.md): the machine badge in the top bar, the Connect dialog, the way
   back, and what a console on another machine says it has off. Every value here is invented. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../test/rig-testing'
import * as R from './remoteApi'
import * as env from '../../environment'

afterEach(() => { resetRig(); vi.restoreAllMocks(); sessionStorage.clear() })
const el = (name) => document.querySelector(`[data-el~="${name}"]`)
const json = (body, status = 200) => ({ ok: status < 400, status, statusText: 'x', headers: { get: () => 'application/json' }, json: async () => body })
const STEPS = ['check', 'copy', 'start', 'tunnel'].map((id) => ({ id, label: id, state: 'todo', detail: '' }))

/** A console here: no machine of its own, two machines in the ssh config, a check and a connection that answer. */
function local({ connections = [], calls = [] } = {}) {
  const data = { ...rigFixture(), '/remote/here': { remote: null }, '/remote/hosts': { aliases: ['rocco', 'gpu1'], patterns: ['gpu*'] }, '/remote/status': { connections } }
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url)
    calls.push([opts.method || 'GET', u, opts.body ? JSON.parse(opts.body) : null])
    if (u.endsWith('/api/remote/check')) return json({ host: 'rocco', python: '3.12.3', ok_python: true, folder: '/home/m/traceharness-lab', exists: true, writable: true, datasets: ['osworld_holo4', 'swe_live'], installed: false })
    if (u.endsWith('/api/remote/connect')) return json({ id: 'abc', host: 'rocco', folder: '/home/m/traceharness-lab', state: 'connecting', url: null, error: null, steps: STEPS })
    if (u.includes('/api/remote/status?id=abc')) return json({ id: 'abc', host: 'rocco', state: 'ready', url: 'http://127.0.0.1:8810/', error: null, steps: STEPS.map((s) => ({ ...s, state: 'done' })) })
    if (u.endsWith('/api/remote/disconnect')) return json({ stopped: true })
    return json({ detail: 'not primed' }, 404)
  })
  return { data, fetchImpl, calls }
}

describe('on this computer', () => {
  it('the badge says so and opens the Connect dialog', async () => {
    const { data, fetchImpl } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    expect(badge.textContent).toContain('This computer')
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Connect to a machine…' })) })
    expect(el('connect-dialog')).toBeTruthy()
  })

  it('Check says what the machine has, Connect walks the steps and opens the console there', async () => {
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const { data, fetchImpl, calls } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Connect to a machine…' })) })
    const dlg = el('connect-dialog')
    const host = within(dlg).getByRole('combobox', { name: 'Machine' })
    expect([...host.options].map((o) => o.value)).toEqual(['rocco', 'gpu1', ''])
    expect(within(dlg).getByRole('textbox', { name: 'Folder on that machine' }).value).toBe('~/traceharness-lab')
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Check' })) })
    const said = await waitFor(() => { const s = el('connect-check'); expect(s).toBeTruthy(); return s })
    expect(said.textContent).toContain('Python 3.12.3')
    expect(said.textContent).toContain('2 datasets')
    expect(said.textContent).toContain('TraceHarness will be copied')
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Connect' })) })
    expect(within(el('connect-steps')).getAllByRole('listitem')).toHaveLength(4)
    await waitFor(() => expect(go).toHaveBeenCalledWith('http://127.0.0.1:8810/?connection=abc#/rig/workspaces'), { timeout: 3000 })
    expect(calls.find((c) => c[1].endsWith('/api/remote/connect'))[2]).toEqual({ host: 'rocco', folder: '~/traceharness-lab' })
  })

  it('Cancel while connecting ends that connection, so nothing starts on the machine after it', async () => {
    vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const { data, fetchImpl, calls } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Connect to a machine…' })) })
    const dlg = el('connect-dialog')
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Connect' })) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' })) })
    expect(calls.some((c) => c[1].endsWith('/api/remote/disconnect') && c[2].id === 'abc')).toBe(true)
  })

  it('another machine a pattern takes can be typed', async () => {
    const { data, fetchImpl, calls } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Connect to a machine…' })) })
    const dlg = el('connect-dialog')
    act(() => { fireEvent.change(within(dlg).getByRole('combobox', { name: 'Machine' }), { target: { value: '' } }) })
    act(() => { fireEvent.change(within(dlg).getByRole('textbox', { name: 'Machine name' }), { target: { value: 'gpu13' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Check' })) })
    expect(calls.find((c) => c[1].endsWith('/api/remote/check'))[2].host).toBe('gpu13')
  })

  it('asks nothing of the server on a page here, until this tab has connected somewhere', async () => {
    const { data, fetchImpl, calls } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl })
    await waitFor(() => expect(el('machine-badge')).toBeTruthy())
    expect(calls.filter((c) => c[1].includes('/api/remote/'))).toEqual([])
  })

  it('lists a connection still open, to go back to it or end it', async () => {
    sessionStorage.setItem('rig.remote.used', '1')
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const { data, fetchImpl, calls } = local({ connections: [{ id: 'abc', host: 'rocco', folder: '/scratch/x', state: 'ready', url: 'http://127.0.0.1:8810/' }] })
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Open rocco · /scratch/x' })) })
    expect(go).toHaveBeenCalledWith('http://127.0.0.1:8810/?connection=abc#/rig/workspaces')
    act(() => { fireEvent.click(within(el('machine-badge')).getByRole('button')) })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Disconnect rocco' })) })
    expect(calls.some((c) => c[1].endsWith('/api/remote/disconnect') && c[2].id === 'abc')).toBe(true)
  })

  it('coming back with ?disconnect= stops that connection and drops the word from the address', async () => {
    const { data, fetchImpl, calls } = local()
    history.replaceState(null, '', '/?disconnect=abc#/rig/workspaces')
    renderRig('#/rig/workspaces', { data, fetchImpl })
    await waitFor(() => expect(calls.some((c) => c[1].endsWith('/api/remote/disconnect') && c[2].id === 'abc')).toBe(true))
    expect(location.search).toBe('')
  })

  it('the Load door offers another machine', async () => {
    const { data, fetchImpl } = local()
    renderRig('#/rig/new:load', { data, fetchImpl })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'On another machine (SSH)' })) })
    expect(el('connect-dialog')).toBeTruthy()
  })
})

const copy = (x) => JSON.parse(JSON.stringify(x))   // each answer its own object, as over the wire
const SERVE_STEPS = ['check', 'start', 'tunnel'].map((id) => ({ id, label: id, state: 'todo', detail: '' }))
const GPUS = [
  { index: 0, name: 'NVIDIA A100 80GB PCIe', total_mib: 81920, used_mib: 2048, free_mib: 79872, util: 35 },
  { index: 1, name: 'NVIDIA A100-PCIE-40GB', total_mib: 40960, used_mib: 0, free_mib: 40960, util: 0 },
]

/** A console here that can serve a model on gpu1: its GPUs, a start that goes ready, one download, a stop. */
function serving({ probe = {}, served = [], calls = [] } = {}) {
  const base = local({ calls })
  const st = { id: 's1', host: 'gpu1', gpu: GPUS[1], folder: '/scratch/m/traceharness-models', url: 'http://127.0.0.1:11500', error: null, state: 'connecting', steps: SERVE_STEPS, models: [], pulls: {} }
  const data = { ...base.data, '/remote/served': { served } }
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const u = String(url)
    const body = opts.body ? JSON.parse(opts.body) : null
    calls.push([opts.method || 'GET', u, body])
    if (u.endsWith('/api/remote/gpus') && opts.method === 'POST') return json({ host: 'gpu1', gpus: GPUS, ollama: true, models_dir: '/scratch/m/traceharness-models', port: 41234, no_gpu: null, ...probe })
    if (u.endsWith('/api/remote/serve')) return json(copy(st))
    if (u.includes('/api/remote/served?id=s1')) {
      Object.assign(st, { state: 'ready', steps: SERVE_STEPS.map((x) => ({ ...x, state: 'done' })), models: [{ name: 'llama3:8b', size: 4_700_000_000 }] })
      if (st.pulls['qwen2.5-coder:7b']) st.pulls = { ...st.pulls, 'qwen2.5-coder:7b': { name: 'qwen2.5-coder:7b', state: 'done', status: 'success', completed: 100, total: 100, error: null } }
      if (st.pulls['missing:1b']) st.pulls = { ...st.pulls, 'missing:1b': { name: 'missing:1b', state: 'failed', status: '', completed: 0, total: null, error: 'Ollama: pull model manifest: file does not exist' } }
      return json(copy(st))
    }
    if (u.includes('/api/remote/served/size?')) return json({ name: 'qwen2.5-coder:7b', bytes: 4_683_000_000, fits: true, estimate: true })
    if (u.endsWith('/api/remote/served/pull')) {
      st.pulls = { ...st.pulls, [body.name]: { name: body.name, state: 'pulling', status: 'pulling manifest', completed: 0, total: null, error: null } }
      return json(st.pulls[body.name])
    }
    if (u.endsWith('/api/remote/served/stop')) return json({ stopped: true })
    return base.fetchImpl(url, opts)
  })
  return { data, fetchImpl, calls }
}

async function openServe(env) {
  renderRig('#/rig/workspaces', env)
  const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
  act(() => { fireEvent.click(within(badge).getByRole('button')) })
  act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Serve a model on a machine…' })) })
  return el('serve-dialog')
}

describe('machines connected to before', () => {
  const menu = async () => {
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
  }
  const connectVia = async (folder) => {
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Connect to a machine…' })) })
    const dlg = el('connect-dialog')
    fireEvent.change(within(dlg).getByRole('textbox', { name: 'Folder on that machine' }), { target: { value: folder } })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Connect' })) })
  }

  it('are offered again in one click: the dialog opens filled in and connects at once', async () => {
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const first = local()
    renderRig('#/rig/workspaces', { data: first.data, fetchImpl: first.fetchImpl })
    await menu()
    await connectVia('/scratch/lab')
    await waitFor(() => expect(go).toHaveBeenCalled(), { timeout: 3000 })
    const kept = localStorage.getItem(R.MACHINES_KEY)
    expect(JSON.parse(kept)).toEqual([{ host: 'rocco', folder: '/scratch/lab' }])

    resetRig(); sessionStorage.clear()
    const again = local()
    renderRig('#/rig/workspaces', { data: again.data, fetchImpl: again.fetchImpl, storage: { [R.MACHINES_KEY]: kept } })
    await menu()
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Connect to rocco · /scratch/lab' })) })
    await waitFor(() => expect(again.calls.find((c) => c[1].endsWith('/api/remote/connect'))).toBeTruthy())
    expect(again.calls.find((c) => c[1].endsWith('/api/remote/connect'))[2]).toEqual({ host: 'rocco', folder: '/scratch/lab' })
    const dlg = el('connect-dialog')
    expect(within(dlg).getByRole('textbox', { name: 'Folder on that machine' }).value).toBe('/scratch/lab')
    expect(within(dlg).getByRole('combobox', { name: 'Machine' }).value).toBe('rocco')
    expect(el('connect-steps')).toBeTruthy()
  })

  it('a connection that fails is not kept', async () => {
    const { data, fetchImpl } = local()
    const failing = vi.fn(async (url, opts) => (String(url).endsWith('/api/remote/connect') ? json({ detail: 'ssh: no route to host' }, 502) : fetchImpl(url, opts)))
    renderRig('#/rig/workspaces', { data, fetchImpl: failing })
    await menu()
    await connectVia('/scratch/lab')
    await waitFor(() => expect(el('connect-error')).toBeTruthy())
    expect(localStorage.getItem(R.MACHINES_KEY)).toBeNull()
  })

  it('one with a connection still open is offered as Open, not twice', async () => {
    sessionStorage.setItem('rig.remote.used', '1')
    const { data, fetchImpl } = local({ connections: [{ id: 'abc', host: 'rocco', folder: '/scratch/x', state: 'ready', url: 'http://127.0.0.1:8810/' }] })
    renderRig('#/rig/workspaces', { data, fetchImpl, storage: { [R.MACHINES_KEY]: JSON.stringify([{ host: 'rocco', folder: '/scratch/x' }, { host: 'gpu1', folder: '/data/lab' }]) } })
    await menu()
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Open rocco · /scratch/x' })).toBeTruthy())
    expect(screen.queryByRole('menuitem', { name: 'Connect to rocco · /scratch/x' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Connect to gpu1 · /data/lab' })).toBeTruthy()
  })

  it('keeps five, newest first, each once; anything else stored there is ignored', () => {
    for (const n of [1, 2, 3, 4, 5, 6]) R.rememberMachine(`m${n}`, '/lab')
    R.rememberMachine('m3', '/lab')
    expect(R.knownMachines().map((x) => x.host)).toEqual(['m3', 'm6', 'm5', 'm4', 'm2'])
    localStorage.setItem(R.MACHINES_KEY, '{"not":"a list"}')
    expect(R.knownMachines()).toEqual([])
    localStorage.setItem(R.MACHINES_KEY, JSON.stringify([{ host: 'ok', folder: '/f' }, { host: 3 }, 'x', null]))
    expect(R.knownMachines()).toEqual([{ host: 'ok', folder: '/f' }])
  })
})

describe('serving a model on a machine', () => {
  it('lists the GPUs with their free memory, starts Ollama on the one picked and shows its models', async () => {
    const env = serving()
    const dlg = await openServe(env)
    act(() => { fireEvent.change(within(dlg).getByRole('combobox', { name: 'Machine' }), { target: { value: 'gpu1' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Find GPUs' })) })
    const gpus = await waitFor(() => { const g = el('serve-gpus'); expect(g).toBeTruthy(); return g })
    expect(gpus.textContent).toContain('GPU 0 · NVIDIA A100 80GB PCIe · 78.0 GiB free of 80.0 GiB · 35% busy')
    expect(within(dlg).getByRole('textbox', { name: 'Models folder on that machine' }).value).toBe('/scratch/m/traceharness-models')
    expect(within(dlg).getByRole('button', { name: 'Start' }).disabled).toBe(true)
    act(() => { fireEvent.click(within(gpus).getByRole('radio', { name: /GPU 1/ })) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Start' })) })
    expect(env.calls.find((c) => c[1].endsWith('/api/remote/serve'))[2]).toEqual({ host: 'gpu1', gpu: 1, folder: '/scratch/m/traceharness-models' })
    // a POST: the cross-site guard covers it, so no other web page can make this console log in to a machine
    expect(env.calls.filter((c) => c[1].includes('/api/remote/gpus')).map((c) => [c[0], c[2]])).toEqual([['POST', { host: 'gpu1' }]])
    const models = await waitFor(() => { const m = el('serve-models'); expect(m).toBeTruthy(); return m }, { timeout: 3000 })
    expect(models.textContent).toContain('gpu1/llama3:8b')
    // the runner's Experiments read their own catalog, so only Run a model offers served models
    expect(models.textContent).toContain('Run a model lists them under these names')
    expect(models.textContent).not.toContain('Experiments')
  })

  it('a machine with no GPU visible says so, and nothing can start', async () => {
    const env = serving({ probe: { gpus: [], no_gpu: 'No GPU is visible to your login on this machine.' } })
    const dlg = await openServe(env)
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Find GPUs' })) })
    await waitFor(() => expect(dlg.textContent).toContain('No GPU is visible to your login'))
    expect(within(dlg).getByRole('button', { name: 'Start' }).disabled).toBe(true)
  })

  it('a machine without Ollama says so, and nothing can start', async () => {
    const env = serving({ probe: { ollama: false } })
    const dlg = await openServe(env)
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Find GPUs' })) })
    await waitFor(() => expect(dlg.textContent).toContain('Ollama is not installed on rocco'))
    expect(within(dlg).getByRole('button', { name: 'Start' }).disabled).toBe(true)
  })

  it('a download shows its size, whether it fits, its progress, and what Ollama said when it fails', async () => {
    const env = serving()
    const dlg = await openServe(env)
    act(() => { fireEvent.change(within(dlg).getByRole('combobox', { name: 'Machine' }), { target: { value: 'gpu1' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Find GPUs' })) })
    await waitFor(() => expect(el('serve-gpus')).toBeTruthy())
    act(() => { fireEvent.click(within(el('serve-gpus')).getByRole('radio', { name: /GPU 1/ })) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Start' })) })
    await waitFor(() => expect(el('serve-models')).toBeTruthy(), { timeout: 3000 })
    const name = within(dlg).getByRole('textbox', { name: 'Model to download' })
    act(() => { fireEvent.change(name, { target: { value: 'qwen2.5-coder:7b' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Size' })) })
    await waitFor(() => expect(el('serve-size').textContent).toBe('4.4 GiB to download · fits the free memory of GPU 1 (an estimate)'))
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Download' })) })
    expect(env.calls.find((c) => c[1].endsWith('/api/remote/served/pull'))[2]).toEqual({ id: 's1', name: 'qwen2.5-coder:7b' })
    await waitFor(() => expect(el('serve-pulls').textContent).toContain('qwen2.5-coder:7b · done'), { timeout: 3000 })
    act(() => { fireEvent.change(name, { target: { value: 'missing:1b' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Download' })) })
    await waitFor(() => expect(el('serve-pulls').textContent).toContain('file does not exist'), { timeout: 3000 })
  })

  it('Stop serving ends it on the machine', async () => {
    const env = serving()
    const dlg = await openServe(env)
    act(() => { fireEvent.change(within(dlg).getByRole('combobox', { name: 'Machine' }), { target: { value: 'gpu1' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Find GPUs' })) })
    await waitFor(() => expect(el('serve-gpus')).toBeTruthy())
    act(() => { fireEvent.click(within(el('serve-gpus')).getByRole('radio', { name: /GPU 1/ })) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Start' })) })
    await waitFor(() => expect(el('serve-models')).toBeTruthy(), { timeout: 3000 })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Stop serving' })) })
    expect(env.calls.some((c) => c[1].endsWith('/api/remote/served/stop') && c[2].id === 's1')).toBe(true)
  })

  it('the badge lists what this tab serves, to see its models or stop it', async () => {
    sessionStorage.setItem('rig.remote.used', '1')
    const env = serving({ served: [{ id: 's1', host: 'gpu1', gpu: GPUS[1], state: 'ready', steps: [], models: [], pulls: {} }] })
    renderRig('#/rig/workspaces', env)
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    expect(screen.getByRole('menuitem', { name: 'Models on gpu1 · GPU 1' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Stop serving on gpu1' })) })
    expect(env.calls.some((c) => c[1].endsWith('/api/remote/served/stop') && c[2].id === 's1')).toBe(true)
  })
})

// last: a console on another machine stays one (remote_off cannot be undone), so these run after the rest
describe('on another machine', () => {
  it('the badge names it and its folder, and Disconnect goes back to this computer', async () => {
    env.applyRuntime({ capabilities: { 'capture.local': { reason: 'remote_off' } } })
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    sessionStorage.setItem('rig.remote.connection', 'abc')
    const data = { ...rigFixture(), '/remote/here': { remote: { label: 'rocco', folder: '/scratch/x', back: 'http://127.0.0.1:8765' } } }
    renderRig('#/rig/workspaces', { data })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b.textContent).toContain('rocco'); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    expect(screen.getByText('/scratch/x')).toBeTruthy()
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Disconnect' })) })
    expect(go).toHaveBeenCalledWith('http://127.0.0.1:8765/?disconnect=abc#/rig/workspaces')
  })

  it('a capability it has off says why', () => {
    env.applyRuntime({ capabilities: { 'judge.run': { reason: 'remote_off' } } })
    const data = { ...rigFixture(), '/judge': { status: 'idle', report: null, history: [] } }
    renderRig('#/rig/an:mini:judge', { data })
    expect(el('llm-judge').textContent).toContain('off on another machine')
  })
})
