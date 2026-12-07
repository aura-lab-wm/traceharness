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
