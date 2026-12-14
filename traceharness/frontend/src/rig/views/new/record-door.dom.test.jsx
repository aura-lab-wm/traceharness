// @vitest-environment jsdom
/* The Record door on a server reachable beyond loopback: its capture writes need the pause token, as the
   pause panel's decisions do (pause_api.token_required); and what the door says matches what the command does. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { parseHash } from '../../route'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { captureControl } from '../../../api'
import { TOKEN_KEY } from '../../PausePanel'

const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })
const allowDoc = (paths) => ({ file: '/home/someone/with/a/long/home/folder/.traceharness/capture.json', paths, changes: [], terminal: { python: '/opt/py/bin/python', lab: '/labs/one' },
  defaults: [{ source: 'claude_code', path: '~/.claude/projects', exists: true, listed: paths.some((p) => p.path === '~/.claude/projects') }] })
const CAPTURE = { runs_indexed: 0, open_runs: 0, open: [], totals: {}, adapters: ['claude_code'], sniffer: { state: 'never_started' }, control: { paused: false }, cursors: {} }

/** A console that wants the token: capture writes without the right one are refused, as the route refuses them. */
function server(token = 'tok-1') {
  const calls = []
  let allow = []
  const fetch = vi.fn(async (url, o = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const method = (o.method || 'GET').toUpperCase()
    const sent = (o.headers || {})['X-Pause-Token']
    calls.push({ u, method, sent })
    if (u === '/pause/config') return reply(200, { token_required: true, header: 'X-Pause-Token' })
    if (u === '/capture/allowlist' && method === 'POST') {
      if (sent !== token) return reply(403, { detail: "a X-Pause-Token header with this server's pause token is required" })
      allow = [{ path: '~/.claude/projects', exists: true, default: true }]
      return reply(200, allowDoc(allow))
    }
    if (u === '/capture/control' && method === 'POST') return sent === token ? reply(200, { paused: true, nudge_at: 0 }) : reply(403, { detail: 'token' })
    return reply(404, { detail: `not served: ${u}` })
  })
  return { fetch, calls }
}
const data = () => ({ ...rigFixture(), 'private:/capture/status': CAPTURE, 'private:/capture/runs?limit=25': { rows: [], total: 0 }, 'private:/capture/allowlist': allowDoc([]) })
const agents = () => waitFor(() => { const a = document.querySelector('[data-el="record-agents"]'); expect(a).toBeTruthy(); return a })
const tick = (a) => fireEvent.click(a.querySelector('[data-source="claude_code"] input'))

afterEach(resetRig)

describe('the Record door sends the pause token', () => {
  it('with a token this tab was given, a tick is sent with it and goes through', async () => {
    sessionStorage.setItem(TOKEN_KEY, 'tok-1')
    const srv = server()
    renderRig('#/rig/new:record', { data: data(), fetchImpl: srv.fetch })
    tick(await agents())
    await waitFor(() => expect(srv.calls.some((c) => c.u === '/capture/allowlist' && c.method === 'POST')).toBe(true))
    expect(srv.calls.find((c) => c.u === '/capture/allowlist' && c.method === 'POST').sent).toBe('tok-1')
    expect(document.querySelector('[data-el="record-agents-error"]')).toBeNull()
  })
  it('with none, it asks for the token first, then sends it', async () => {
    const srv = server()
    renderRig('#/rig/new:record', { data: data(), fetchImpl: srv.fetch })
    const a = await agents()
    const field = await waitFor(() => { const f = document.querySelector('[data-el="record-token"]'); expect(f).toBeTruthy(); return f })
    expect(a.querySelector('[data-source="claude_code"] input').disabled).toBe(true)
    fireEvent.change(field.querySelector('input'), { target: { value: 'tok-1' } })
    fireEvent.submit(field.querySelector('form'))
    await waitFor(() => expect(a.querySelector('[data-source="claude_code"] input').disabled).toBe(false))
    tick(a)
    await waitFor(() => expect(srv.calls.filter((c) => c.u === '/capture/allowlist' && c.method === 'POST').map((c) => c.sent)).toEqual(['tok-1']))
    expect(sessionStorage.getItem(TOKEN_KEY)).toBe('tok-1')
  })
  it('pause, resume and capture now carry it too', async () => {
    sessionStorage.setItem(TOKEN_KEY, 'tok-1')
    const srv = server()
    vi.stubGlobal('fetch', srv.fetch)
    await captureControl('pause')
    expect(srv.calls.find((c) => c.u === '/capture/control').sent).toBe('tok-1')
  })
})

describe('the Record door says what the command does', () => {
  it('names the folders question and the pass interval the command uses', async () => {
    renderRig('#/rig/new:record', { data: data(), fetchImpl: server().fetch })
    const cmd = await waitFor(() => { const c = document.querySelector('[data-el="record-command"]'); expect(c).toBeTruthy(); return c })
    const watch = cmd.querySelector('code').textContent
    expect(watch).toMatch(/--watch --interval 5$/)
    expect(cmd.textContent).toMatch(/lists the folders it will read and asks/)
    // --yes is for one start; only a yes typed at a terminal is kept (capture/consent.py)
    expect(cmd.textContent).toMatch(/--yes.*for that start only/)
    expect(document.querySelector('[data-el="record-none"]').textContent).toMatch(/every 5 s/)
    expect(document.querySelector('[data-el="record-none"]').textContent).toMatch(/within about 10 s/)
  })
})

describe('the Record door says each thing once', () => {
  const doc = () => ({ ...allowDoc([{ path: '/home/someone/practice', exists: true, default: false }]),
    defaults: [{ source: 'claude_code', path: '~/.claude/projects', exists: true, listed: false },
      { source: 'qwen_code', path: '~/.qwen/projects', exists: false, listed: false },
      { source: 'cursor', path: '~/.cursor/projects', exists: false, listed: false }] })
  const open = async () => {
    renderRig('#/rig/new:record', { data: { ...data(), 'private:/capture/allowlist': doc() }, fetchImpl: server().fetch })
    return waitFor(() => { const n = document.querySelector('[data-el="record-now"]'); expect(n).toBeTruthy(); return n })
  }

  it('says how it differs from My sessions, and Open My sessions goes there', async () => {
    renderRig('#/rig/new:record', { data: data(), fetchImpl: server().fetch })
    const note = await waitFor(() => { const n = document.querySelector('[data-el="record-vs-live"]'); expect(n).toBeTruthy(); return n })
    expect(note.textContent).toContain('a private dataset you open and analyse')
    expect(note.textContent).toContain('step by step')
    fireEvent.click(within(note).getByRole('button', { name: 'Open My sessions' }))
    await waitFor(() => expect(parseHash(location.hash).panes.flatMap((p) => p.tabs)).toContain('live'))
  })

  it('numbers only the page\'s own steps, not the parts inside the door', async () => {
    const now = await open()
    expect(now.querySelectorAll('.rg-new-n')).toHaveLength(0)
    expect([...now.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['Which agents to record', 'Agree, then start recording', 'Live status', 'Runs as they are written'])
  })

  it('folds the agents that are not on this computer into one line', async () => {
    const now = await open()
    const rows = [...now.querySelectorAll('[data-el="record-agent"]')]
    expect(rows.map((r) => r.dataset.source)).toEqual(['claude_code'])
    // every row left is on this computer, so the rows no longer say so
    expect(rows[0].textContent).not.toMatch(/on this computer/)
    const absent = now.querySelector('[data-el="record-absent"]')
    expect(absent.textContent).toMatch(/^Not on this computer: /)
    expect(absent.textContent).toContain('Qwen Code')
    expect(absent.textContent).toContain('Cursor')
    expect(absent.querySelector('input')).toBeNull()
  })

  it('says what a folder outside the agents\' own is', async () => {
    const now = await open()
    const extra = now.querySelector('[data-el="record-extra"]')
    expect(extra.previousElementSibling.textContent).toBe('Other folders you added')
    expect(extra.textContent).toContain('/home/someone/practice')
  })

  it('shows one command; the once-only and the short one wait folded below it', async () => {
    const now = await open()
    const cmd = now.querySelector('[data-el="record-command"]')
    const shown = [...cmd.querySelectorAll('[data-el="copy-command"]')].filter((c) => !c.closest('details'))
    expect(shown).toHaveLength(1)
    expect(shown[0].textContent).toMatch(/--watch/)
    const folded = cmd.querySelector('details')
    expect(folded.querySelector('summary').textContent).toBe('Other ways to start')
    expect(folded.textContent).toMatch(/--backfill/)
  })

  it('says once that nothing is read before a yes, and names the badge once', async () => {
    const now = await open()
    const cmd = now.querySelector('[data-el="record-command"]')
    expect(cmd.querySelector('p').textContent.match(/reads nothing/g)).toHaveLength(1)
    expect(document.querySelector('.rg-new-recordd .rg-new-head').textContent).not.toMatch(/Badged/)
  })
})

