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
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Another machine…' })) })
    expect(el('connect-dialog')).toBeTruthy()
  })

  it('Check says what the machine has, Connect walks the steps and opens the console there', async () => {
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const { data, fetchImpl, calls } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Another machine…' })) })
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
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Another machine…' })) })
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
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Another machine…' })) })
    const dlg = el('connect-dialog')
    act(() => { fireEvent.change(within(dlg).getByRole('combobox', { name: 'Machine' }), { target: { value: '' } }) })
    act(() => { fireEvent.change(within(dlg).getByRole('textbox', { name: 'Machine name' }), { target: { value: 'gpu13' } }) })
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Check' })) })
    expect(calls.find((c) => c[1].endsWith('/api/remote/check'))[2].host).toBe('gpu13')
  })

  it('asks nothing of the server on a page here, until the menu is opened or this tab has connected somewhere', async () => {
    const { data, fetchImpl, calls } = local()
    const { '/remote/hosts': _hosts, ...unprimed } = data
    renderRig('#/rig/workspaces', { data: unprimed, fetchImpl })
    await waitFor(() => expect(el('machine-badge')).toBeTruthy())
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    // the names of the SSH config are read when the menu is opened, not before
    expect(calls.filter((c) => c[1].includes('/api/remote/'))).toEqual([])
  })

  it('lists a connection still open, to go back to it or end it', async () => {
    sessionStorage.setItem('rig.remote.used', '1')
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const { data, fetchImpl, calls } = local({ connections: [{ id: 'abc', host: 'rocco', folder: '/scratch/x', state: 'ready', url: 'http://127.0.0.1:8810/' }] })
    renderRig('#/rig/workspaces', { data, fetchImpl })
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'rocco · /scratch/x · connected' })) })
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

describe('the badge switches machines', () => {
  const open = async () => {
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
    return screen.getByRole('menu')
  }

  it('lists this computer, then every machine of the SSH config by name: one connected to before with its folder', async () => {
    const { data, fetchImpl } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl, storage: { [R.MACHINES_KEY]: JSON.stringify([{ host: 'rocco', folder: '/scratch/lab' }]) } })
    const menu = await open()
    const read = () => [...menu.children].map((n) => (n.getAttribute('role') === 'menuitem' ? n.textContent : `# ${n.textContent}`))
    await waitFor(() => expect(read()).toEqual(['# Work on', 'This computer', 'rocco · /scratch/lab', 'gpu1', 'Another machine…']))
    expect(within(menu).getByRole('menuitem', { name: 'This computer' }).getAttribute('aria-current')).toBe('true')
    // a machine's GPUs and runs are the Machines place of the top bar, not a second list here
    expect(within(menu).queryByRole('menuitem', { name: /GPUs and runs/ })).toBeNull()
    expect(document.querySelector('[data-el="topbar"] [data-el~="nav-machines"]')).toBeTruthy()
  })

  it('a machine known only from its GPU page opens Connect filled in with it, and connects nothing yet', async () => {
    const { data, fetchImpl, calls } = local()
    renderRig('#/rig/workspaces', { data, fetchImpl, storage: { 'rig.machine.pages': JSON.stringify(['gpu1']) } })
    await open()
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'gpu1' })) })
    const dlg = el('connect-dialog')
    expect(within(dlg).getByRole('combobox', { name: 'Machine' }).value).toBe('gpu1')
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(calls.some((c) => c[1].endsWith('/api/remote/connect'))).toBe(false)
  })
})

describe('the Connect box finds the data', () => {
  const open = async (opts) => {
    renderRig('#/rig/workspaces', opts)
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
  }
  /** A machine whose default folder is empty and whose data is in /scratch/me/lab. */
  function elsewhere() {
    const base = local()
    const fetchImpl = vi.fn(async (url, opts = {}) => {
      if (String(url).endsWith('/api/remote/check')) {
        const folder = JSON.parse(opts.body).folder
        base.calls.push(['POST', String(url), JSON.parse(opts.body)])
        const here = folder === '/scratch/me/lab'
        return json({ host: 'gpu1', python: '3.12.3', ok_python: true, folder: here ? folder : '/home/m/traceharness-lab', exists: here, writable: true,
          datasets: here ? ['osworld_holo4', 'swe_live'] : [], found: here ? [] : [{ folder: '/scratch/me/lab', datasets: 2 }], installed: true })
      }
      return base.fetchImpl(url, opts)
    })
    return { ...base, fetchImpl }
  }

  it('opened on a machine, it checks by itself and offers the folders there that hold datasets; Use fills one in', async () => {
    const { data, fetchImpl, calls } = elsewhere()
    await open({ data, fetchImpl, storage: { 'rig.machine.pages': JSON.stringify(['gpu1']) } })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'gpu1' })) })
    const said = await waitFor(() => { const c = el('connect-check'); expect(c).toBeTruthy(); return c })
    expect(said.textContent).toContain('No datasets in this folder')
    const found = el('connect-found')
    expect(found.textContent).toContain('/scratch/me/lab')
    expect(found.textContent).toContain('2 datasets')
    await act(async () => { fireEvent.click(within(found).getByRole('button', { name: 'Use /scratch/me/lab' })) })
    const dlg = el('connect-dialog')
    expect(within(dlg).getByRole('textbox', { name: 'Folder on that machine' }).value).toBe('/scratch/me/lab')
    await waitFor(() => expect(el('connect-check').textContent).toContain('2 datasets: osworld_holo4, swe_live'))
    expect(el('connect-found')).toBeNull()
    expect(calls.some((c) => c[1].endsWith('/api/remote/connect'))).toBe(false)
  })

  it('a machine connected to before whose folder holds nothing is not connected at once: its folders with data are offered', async () => {
    const { data, fetchImpl, calls } = elsewhere()
    await open({ data, fetchImpl, storage: { [R.MACHINES_KEY]: JSON.stringify([{ host: 'gpu1', folder: '~/traceharness-lab' }]) } })
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'gpu1 · ~/traceharness-lab' })) })
    await waitFor(() => expect(el('connect-found')).toBeTruthy())
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(calls.some((c) => c[1].endsWith('/api/remote/connect'))).toBe(false)
  })

  it('while it connects, the step under way is marked as such and the fields are held still', async () => {
    vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const { data, fetchImpl } = local()
    await open({ data, fetchImpl })
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Another machine…' })) })
    const dlg = el('connect-dialog')
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: 'Connect' })) })
    expect(within(dlg).getByRole('textbox', { name: 'Folder on that machine' }).disabled).toBe(true)
    expect(within(el('connect-steps')).getAllByRole('listitem').every((li) => li.querySelector('.rg-rem-mark'))).toBe(true)
  })
})

describe('machines connected to before', () => {
  const menu = async () => {
    const badge = await waitFor(() => { const b = el('machine-badge'); expect(b).toBeTruthy(); return b })
    act(() => { fireEvent.click(within(badge).getByRole('button')) })
  }
  const connectVia = async (folder) => {
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Another machine…' })) })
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
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'rocco · /scratch/lab' })) })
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

  it('one with a connection still open is offered once, to open it', async () => {
    sessionStorage.setItem('rig.remote.used', '1')
    const { data, fetchImpl } = local({ connections: [{ id: 'abc', host: 'rocco', folder: '/scratch/x', state: 'ready', url: 'http://127.0.0.1:8810/' }] })
    renderRig('#/rig/workspaces', { data, fetchImpl, storage: { [R.MACHINES_KEY]: JSON.stringify([{ host: 'rocco', folder: '/scratch/x' }, { host: 'gpu1', folder: '/data/lab' }]) } })
    await menu()
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'rocco · /scratch/x · connected' })).toBeTruthy())
    expect(screen.queryByRole('menuitem', { name: 'rocco · /scratch/x' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'gpu1 · /data/lab' })).toBeTruthy()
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

  it('Machines opens that machine\'s page in this computer\'s console, and the connection stays open', async () => {
    env.applyRuntime({ capabilities: { 'capture.local': { reason: 'remote_off' }, 'run.local': { reason: 'remote_off' } } })
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    sessionStorage.setItem('rig.remote.connection', 'abc')
    const data = { ...rigFixture(), '/remote/here': { remote: { label: 'rocco', folder: '/scratch/x', back: 'http://127.0.0.1:8765' } } }
    renderRig('#/rig/machine:here', { data })
    await waitFor(() => expect(go).toHaveBeenCalledWith('http://127.0.0.1:8765/#/rig/machine:rocco'))
    expect(go.mock.calls.some(([url]) => url.includes('disconnect'))).toBe(false)
    expect(el('machine-away').textContent).toContain('rocco')
  })

  it('with no way back, Machines says where that machine\'s page is', async () => {
    env.applyRuntime({ capabilities: { 'capture.local': { reason: 'remote_off' }, 'run.local': { reason: 'remote_off' } } })
    const go = vi.spyOn(R, 'goTo').mockImplementation(() => {})
    const data = { ...rigFixture(), '/remote/here': { remote: { label: 'rocco', folder: '/scratch/x', back: null } } }
    renderRig('#/rig/machine:here', { data })
    const note = await waitFor(() => { const n = el('machine-away'); expect(n.textContent).toContain('Machines › rocco'); return n })
    expect(note.textContent).toContain('your own computer')
    expect(go).not.toHaveBeenCalled()
  })

  it('a capability it has off says why', () => {
    env.applyRuntime({ capabilities: { 'judge.run': { reason: 'remote_off' } } })
    const data = { ...rigFixture(), '/judge': { status: 'idle', report: null, history: [] } }
    renderRig('#/rig/an:mini:judge', { data })
    expect(el('llm-judge').textContent).toContain('off on another machine')
  })
})
