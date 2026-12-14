// @vitest-environment jsdom
/* Live (#/rig/live): active and recent sessions, one session's events, the sentinel command. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, within, waitFor } from '@testing-library/react'
import { renderRig, resetRig } from '../../../test/rig-testing'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { peek } from '../data'
import { WATCH_CMD } from './live.jsx'

afterEach(() => { resetRig(); vi.useRealTimers() })

const ID = 'ls0123456789abcdef'
const OTHER = 'lsfedcba9876543210'

function data() {
  const row = {
    id: ID, source: 'claude_code', title: 'Fix the slugify bug', status: 'active', host: 'laptop',
    model: 'claude-opus-5', cwd: '/work/demo', agent: 'claude_code',
    started_at: 1700000000, started: '2026-09-10T10:00:00Z',
    updated_at: 1700000100, updated: '2026-09-10T10:00:10Z', ended_at: null, ended: null, error: null,
    event_count: 2, input_tokens: 3, output_tokens: 120, cost_usd: null, tool_calls: 1,
  }
  const done = {
    ...row, id: OTHER, source: 'cursor', title: 'Rename a flag', status: 'completed', model: '',
    input_tokens: null, output_tokens: null, tool_calls: 2, updated: '2026-09-10T09:00:00Z', updated_at: 1699990000,
  }
  return {
    '/live-sessions': { sessions: [row, done] },
    [`/live-sessions/${ID}`]: {
      ...row,
      events: [
        { seq: 1, kind: 'turn', summary: 'Fix the slugify bug', detail: { role: 'user' }, ts: '2026-09-10T10:00:00Z', at: '2026-09-10T10:00:00Z' },
        { seq: 2, kind: 'shell', summary: 'Bash pytest -q', detail: { command: 'pytest -q' }, ts: '2026-09-10T10:00:05Z', at: '2026-09-10T10:00:05Z' },
      ],
    },
  }
}

const page = () => document.querySelector('[data-el="live"]')

describe('Live', () => {
  it('a Project picker shows one project\'s sessions, by its folder, and is kept for next time', () => {
    const d = data()
    const rows0 = d['/live-sessions'].sessions
    d['/live-sessions'] = { sessions: [rows0[0], { ...rows0[1], cwd: '/work/other-app' }, { ...rows0[1], id: 'ls00000000000000aa', title: 'No folder kept', cwd: '' }] }
    renderRig('#/rig/live', { data: d })
    const pick = page().querySelector('[data-el="live-project"]')
    expect([...pick.options].map((o) => o.textContent)).toEqual(['All projects', 'demo (1)', 'other-app (1)', 'No folder (1)'])
    const titles = () => [...page().querySelectorAll('[data-el="live-session"] .rg-live-title')].map((t) => t.textContent)
    expect(titles()).toHaveLength(3)
    act(() => { fireEvent.change(pick, { target: { value: '/work/other-app' } }) })
    expect(titles()).toEqual(['Rename a flag'])
    expect(localStorage.getItem('rig.live.project')).toBe('/work/other-app')
  })

  it('the session header says what harness it ran under: app and version, permission mode, branch, how it started', async () => {
    const d = data()
    const row = { ...d['/live-sessions'].sessions[0], harness: { harness_version: '2.1.337', permission_mode: 'auto', git_branch: 'main', entrypoint: 'cli' } }
    d['/live-sessions'] = { sessions: [row, d['/live-sessions'].sessions[1]] }
    d[`/live-sessions/${ID}`] = { ...d[`/live-sessions/${ID}`], ...row }
    renderRig(`#/rig/live:${ID}`, { data: d })
    const head = await waitFor(() => { const h = document.querySelector('[data-el="live-session-meta"]'); expect(h).toBeTruthy(); return h })
    const chips = [...head.querySelectorAll('[data-el="live-harness"] > span')].map((c) => c.textContent)
    expect(chips).toEqual(['claude code 2.1.337', 'permission: auto', 'branch: main', 'started from: cli'])
  })

  it('the session list has an edge you drag to make it wider, kept for next time', () => {
    renderRig('#/rig/live', { data: data() })
    const edge = page().querySelector('[data-el="live-resize"]')
    expect(edge.getAttribute('aria-label')).toBe('Resize the session list')
    resetRig()
    renderRig('#/rig/live', { data: data(), storage: { 'rig.split.live': '300' } })
    act(() => { fireEvent.keyDown(page().querySelector('[data-el="live-resize"]'), { key: 'ArrowRight' }) })
    expect(page().style.getPropertyValue('--rig-live-rail-w')).toBe('316px')
    expect(localStorage.getItem('rig.split.live')).toBe('316')
  })

  it('lists active and completed sessions and shows the sentinel command', () => {
    renderRig('#/rig/live', { data: data() })
    const live = page()
    expect(live.querySelector('h1').textContent).toBe('My sessions')
    const rows = [...live.querySelectorAll('[data-el="live-session"]')]
    expect(rows.map((r) => r.querySelector('.rg-live-title').textContent)).toEqual(['Fix the slugify bug', 'Rename a flag'])
    expect(rows[0].textContent).toContain('Active')
    expect(rows[0].textContent).toContain('3 in · 120 out')
    expect(rows[1].textContent).toContain('Completed')
    expect(rows[1].textContent).toContain('tokens not recorded')
    expect(live.querySelector('[data-el="live-cmd"]').textContent).toBe(WATCH_CMD)
    expect(document.querySelector('[data-el="nav-live"]').getAttribute('aria-current')).toBe('page')
  })

  it('opens a session and shows its events', () => {
    renderRig('#/rig/live', { data: data() })
    act(() => { fireEvent.click(page().querySelector('[data-session="' + ID + '"]')) })
    expect(location.hash).toContain('live:' + ID)
    const stream = page().querySelector('[data-el="live-stream"]')
    const events = [...stream.querySelectorAll('[data-el="live-event"]')]
    expect(events.map((e) => e.getAttribute('data-kind'))).toEqual(['turn', 'shell'])
    expect(events[1].textContent).toContain('pytest -q')
    expect(stream.querySelector('[data-el="live-session-meta"]').textContent).toContain('/work/demo')
  })

  it('explains an empty server and copies the documented command', async () => {
    renderRig('#/rig/live', { data: { '/live-sessions': { sessions: [] } } })
    expect(page().querySelector('[data-el="live-empty"]').textContent).toContain('No live session yet')
    const writeText = clipboard()
    fireEvent.click(button('Copy command'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WATCH_CMD))
    expect(button('Copied')).toBeTruthy()
    expect(page().textContent).toContain('--path')
    expect(page().textContent).toContain('--server https://HOST')
    expect(page().textContent).not.toContain('--server http://')
  })
})

function clipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  return writeText
}

const button = name => within(page()).getByRole('button', { name })
const cards = () => [...page().querySelectorAll('[data-el="live-event"]')]
const inspector = () => page().querySelector('[data-el="live-inspector"]')
const timeline = () => within(page()).getByRole('region', { name: 'Activity timeline' })
const eventSearch = () => within(page()).getByRole('searchbox', { name: /Search events/ })
const key = (key, target = window) => fireEvent.keyDown(target, { key })
const metric = label => within(page().querySelector('dl')).getByText(label).nextElementSibling.textContent
const emit = (es, event) => es.onmessage({ data: JSON.stringify(event) })

function populated() {
  const fixture = data()
  const row = fixture['/live-sessions/' + ID]
  const more = [
    ['turn', 'Checking tests', { role: 'assistant' }],
    ['tool_call', 'Find tests', { tool: 'Find', args: '{"pattern":"*.py"}', status: 'ok', duration_ms: 120 }],
    ['file_change', 'Edit demo.py', { path: 'demo.py', diff: '-a\n+b' }],
    ['tool_result', 'See [redacted:secret]', { is_error: true, password: '[redacted]' }],
    ['usage', 'Tokens', { input_tokens: 3000, output_tokens: 120, cache_read_tokens: 22, cache_write_tokens: 5, cost_usd: 0.1234 }],
    ['note', 'Check the fixture', {}],
    ['status', 'Slow', { status: 'warning' }],
    ['timing', 'Checkpoint', {}],
  ]
  row.events.push(...more.map(([kind, summary, detail], i) => ({ kind, summary, detail, seq: i + 3 })))
  const meta = { source: 'codex', agent: 'codex', input_tokens: 3000, cost_usd: 0.1234, event_count: row.events.length, tool_calls: 2 }
  Object.assign(row, meta)
  Object.assign(fixture['/live-sessions'].sessions[0], meta)
  fixture['/live-sessions/' + OTHER] = { ...fixture['/live-sessions'].sessions[1], ended_at: 1700000061, events: [] }
  renderRig('#/rig/live', { data: fixture })
  return fixture
}

describe('session telemetry', () => {
  it('shows the first session, usage, cache reads, tool and error counts, and SVG series', () => {
    populated()
    expect(metric('Total tokens')).toBe('3,120')
    expect(metric('Input')).toBe('3,000')
    expect(metric('Output')).toBe('120')
    expect(metric('Cached')).toBe('22')
    expect(metric('Cost (USD)')).toBe('$0.1234')
    expect(metric('Tool calls')).toBe('2')
    expect(metric('Errors')).toBe('1')
    const plots = within(page()).getAllByRole('img', { name: /Cumulative/ })
    expect(plots).toHaveLength(2)
    for (const plot of plots) expect(plot.querySelector('path').getAttribute('d')).toContain('H')
    const segments = within(page()).getByRole('img', { name: /Event distribution/ }).querySelectorAll('rect')
    expect([...segments].reduce((n, rect) => n + Number(rect.getAttribute('width')), 0)).toBe(10)
  })

  it('ticks for an active session, then freezes elapsed time and leaves missing values unknown', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1700000000000)
    populated()
    act(() => vi.advanceTimersByTime(1000))
    expect(metric('Elapsed')).toBe('00:00:01')
    fireEvent.click(button(/Rename a flag/))
    expect(metric('Elapsed')).toBe('00:01:01')
    expect(metric('Total tokens')).toBe('—')
    expect(metric('Cached')).toBe('—')
    expect(metric('Cost (USD)')).toBe('—')
    expect(page().textContent).toContain('Ended')
    expect(page().textContent).toContain('No events recorded')
    expect(page().querySelector('.rg-live-spark')).toBeNull()
  })

  it('filters and searches the session rail and keeps the selected row and filters across navigation', () => {
    populated()
    const input = within(page()).getByLabelText('Search sessions')
    fireEvent.change(input, { target: { value: 'CURSOR' } })
    expect(page().querySelectorAll('[data-el="live-session"]')).toHaveLength(1)
    const select = within(page()).getByLabelText('Session status')
    fireEvent.change(select, { target: { value: 'active' } })
    expect(page().textContent).toContain('No matching sessions')
    fireEvent.change(select, { target: { value: 'completed' } })
    fireEvent.click(button(/Rename a flag/))
    expect(button(/Rename a flag/).getAttribute('aria-pressed')).toBe('true')
    expect(within(page()).getByLabelText('Search sessions').value).toBe('CURSOR')
    expect(location.hash).toContain(OTHER)
  })
})

describe('activity timeline', () => {
  it('renders structured previews and combines type filters with case-insensitive detail search', () => {
    populated()
    const events = cards()
    expect(events[2].textContent).toContain('Assistant')
    expect(events[3].textContent).toContain('Find')
    expect(events[3].textContent).toContain('120 ms')
    expect(events[3].textContent).toContain('"pattern": "*.py"')
    expect(events[4].querySelector('[data-sign="+"]').textContent).toContain('+b')
    expect(events[5].textContent).toContain('Error')
    expect(events[7].textContent).toContain('Reasoning')
    expect(events[8].textContent).toContain('Warning')
    fireEvent.click(button(/Tools 1/))
    expect(cards()).toHaveLength(1)
    fireEvent.change(eventSearch(), { target: { value: 'PATTERN' } })
    expect(cards()[0].dataset.seq).toBe('4')
    fireEvent.click(button(/Files 1/))
    expect(cards()).toHaveLength(0)
    fireEvent.click(button('Clear filters'))
    expect(cards()).toHaveLength(10)
  })

  it('folds single cards and the whole stream', () => {
    populated()
    fireEvent.click(button('Collapse event 2'))
    expect(cards()[1].textContent).not.toContain('pytest')
    fireEvent.click(button('Collapse all'))
    expect(timeline().querySelectorAll('[aria-expanded="true"]')).toHaveLength(0)
    fireEvent.click(button('Expand all'))
    expect(timeline().querySelectorAll('[aria-expanded="true"]')).toHaveLength(10)
  })

  it('inspects the stored JSON and marks redacted fields without moving the timeline', async () => {
    const fixture = populated()
    const writeText = clipboard()
    Object.defineProperties(timeline(), { scrollHeight: { value: 1000 }, clientHeight: { value: 400 } })
    timeline().scrollTop = 80
    fireEvent.scroll(timeline())
    fireEvent.click(cards()[5].querySelector('button'))
    expect(inspector().textContent).toContain('Redacted')
    expect(inspector().textContent).toContain('[redacted:secret]')
    fireEvent.click(button('Copy JSON'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(JSON.stringify(fixture['/live-sessions/' + ID].events[5], null, 2)))
    fireEvent.click(button('Close inspector'))
    expect(inspector()).toBeNull()
    expect(timeline().scrollTop).toBe(80)
    expect(document.activeElement).toBe(cards()[5].querySelector('button'))
  })

  it('steps through matching events, ignores typing and returns focus on Escape', () => {
    populated()
    key('/')
    expect(document.activeElement).toBe(eventSearch())
    key('j', eventSearch())
    expect(inspector()).toBeNull()
    eventSearch().blur()
    key('j')
    expect(inspector().textContent).toContain('Event #1')
    expect(inspector().textContent).toContain('Source time')
    key('j')
    expect(inspector().textContent).toContain('pytest -q')
    key('k')
    expect(inspector().textContent).toContain('Event #1')
    key('Escape')
    expect(inspector()).toBeNull()
    fireEvent.click(button(/Usage 1/))
    key('k')
    expect(inspector().textContent).toContain('Cache write Δ5')
    expect(inspector().textContent).toContain('Cost Δ$0.1234')
  })

  it('mounts a bounded window while keeping older events searchable and reachable', () => {
    const fixture = data()
    fixture['/live-sessions/' + ID].events = Array.from({ length: 501 }, (_, i) => ({ seq: i + 1, kind: 'note', summary: 'Row ' + i }))
    renderRig('#/rig/live', { data: fixture })
    expect(cards().length).toBeLessThan(501)
    expect(cards().at(-1).dataset.seq).toBe('501')
    fireEvent.click(button('Earlier events'))
    expect(Number(cards().at(-1).dataset.seq)).toBeLessThan(501)
    expect(document.activeElement).toBe(cards()[0].querySelector('button'))
    fireEvent.click(button('Jump to latest'))
    expect(document.activeElement).toBe(timeline())
    expect(cards().at(-1).dataset.seq).toBe('501')
    fireEvent.change(eventSearch(), { target: { value: 'Row 0' } })
    expect(cards()[0].dataset.seq).toBe('1')
  })
})

describe('sentinel SSE', () => {
  function stream() {
    const index = EventSource.mock.calls.findLastIndex(([url]) => url === '/api/live-sessions/' + ID + '/stream')
    return EventSource.mock.instances[index]
  }

  it('batches frames, skips replays, handles reconnects and pauses the display without losing events', () => {
    vi.useFakeTimers()
    populated()
    const es = stream()
    expect(page().textContent).toContain('Connecting')
    act(() => es.onopen())
    expect(page().textContent).toContain('SSE live')
    act(() => es.onerror())
    expect(page().textContent).toContain('Reconnecting')
    act(() => es.onopen())
    fireEvent.click(button('Pause'))
    const usage = { seq: 11, kind: 'usage', detail: { input_tokens: 30, output_tokens: 2, cost_usd: 0.1, cache_read_tokens: 50 } }
    act(() => {
      emit(es, usage)
      emit(es, usage)
      emit(es, { seq: 12, kind: 'shell', summary: 'ls' })
      vi.advanceTimersByTime(100)
    })
    expect(page().textContent).toContain('Paused')
    expect(cards()).toHaveLength(10)
    fireEvent.click(button('Resume'))
    expect(cards()).toHaveLength(12)
    expect(metric('Total tokens')).toBe('3,152')
    expect(metric('Cached')).toBe('72')
    expect(metric('Cost (USD)')).toBe('$0.2234')
    expect(metric('Tool calls')).toBe('3')
    fireEvent.click(button(/Rename a flag/))
    expect(es.close).toHaveBeenCalled()
  })

  it('holds the scroll position during a burst and follows again after Jump to latest', () => {
    vi.useFakeTimers()
    populated()
    const el = timeline()
    const es = stream()
    Object.defineProperties(el, { scrollHeight: { value: 1200 }, clientHeight: { value: 300 } })
    el.scrollTop = 40
    fireEvent.scroll(el)
    act(() => {
      for (let seq = 11; seq <= 40; seq++) emit(es, { seq, kind: 'note', summary: 'new' })
      expect(cards()).toHaveLength(10)
      vi.advanceTimersByTime(100)
    })
    expect(cards()).toHaveLength(40)
    expect(el.scrollTop).toBe(40)
    fireEvent.click(button('Jump to latest'))
    expect(el.scrollTop).toBe(1200)
    expect(page().textContent).not.toContain('Jump to latest')
  })
})

describe('live boundary cases', () => {
  const path = '/live-sessions/' + ID
  const response = body => ({ ok: true, json: async () => body, headers: { get: () => 'application/json' } })

  it('aborts a switched detail read, ignores its late response and reloads on return', async () => {
    const fixture = data()
    const slow = Promise.withResolvers()
    const requests = []
    const fetchImpl = vi.fn(async (url, opts) => {
      if (url === '/api' + path) {
        requests.push(opts.signal)
        if (requests.length === 1) return slow.promise
        return response(fixture[path])
      }
      if (url.endsWith(OTHER)) return response({ ...fixture['/live-sessions'].sessions[1], event_count: 0, events: [] })
      return response({})
    })
    renderRig('#/rig/live', { data: { '/live-sessions': fixture['/live-sessions'] }, fetchImpl })
    await act(async () => fireEvent.click(button(/Rename a flag/)))
    expect(requests[0].aborted).toBe(true)
    await act(async () => slow.resolve(response(fixture[path])))
    expect(cards()).toHaveLength(0)
    await act(async () => fireEvent.click(button(/Fix the slugify bug/)))
    expect(requests).toHaveLength(2)
    expect(cards()).toHaveLength(2)
    expect(peek(path)).toBeUndefined()
  })

  it('keeps an explicit selection outside the list and restores rail focus on mobile', async () => {
    vi.useFakeTimers()
    const fixture = populated()
    const browse = page().querySelector('.rg-live-browse')
    fireEvent.click(browse)
    fireEvent.click(button(/Fix the slugify bug/))
    expect(document.activeElement).toBe(browse)
    expect(browse.getAttribute('aria-expanded')).toBe('false')
    // A specifically requested ID remains readable even outside the current list.
    fetch.mockImplementation(async () => response({ sessions: [fixture['/live-sessions'].sessions[1]] }))
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(cards()).toHaveLength(10)
  })

  it('follows a new first session only after the implicit selection leaves the list', async () => {
    vi.useFakeTimers()
    const fixture = populated()
    const [first, second] = fixture['/live-sessions'].sessions
    fetch.mockImplementationOnce(async () => response({ sessions: [second, first] }))
      .mockImplementationOnce(async () => response({ sessions: [second] }))
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(cards()).toHaveLength(10)
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(button(/Rename a flag/).getAttribute('aria-pressed')).toBe('true')
  })

  it('rejects invalid list containers and offers a retry', () => {
    renderRig('#/rig/live', { data: { '/live-sessions': { sessions: {} } } })
    expect(page().textContent).toContain('Invalid live session list')
    expect(button('Retry')).toBeTruthy()
    expect(page().querySelector('[data-el="live-empty"]')).toBeNull()
  })

  it('handles null rows, duplicate IDs and unknown statuses, and rejects a mismatched detail', () => {
    const fixture = data()
    const row = { id: ID, status: 'constructor', title: {}, cwd: 12, agent: [], source: null }
    fixture['/live-sessions'].sessions = [null, {}, { id: '..' }, row, row]
    fixture[path].id = OTHER
    renderRig('#/rig/live', { data: fixture })
    expect(page().querySelectorAll('.rg-live-row')).toHaveLength(1)
    expect(button(/Unknown/).textContent).toContain(ID)
    expect(page().textContent).toContain('Invalid live session response')
    expect(EventSource.mock.calls.some(([url]) => url.includes('/live-sessions/'))).toBe(false)
  })

  it('renders markup as text and keeps secrets out of cards, search, hints and copied JSON', async () => {
    const fixture = data()
    const attack = '<img src=x onerror=alert(1)>'
    fixture[path].events[0] = { seq: 1, kind: 'constructor', ts: {}, summary: attack,
      detail: { password: 'hidden-value', path: {}, args: '{"api_key":"hidden-value"}', output: 'Bearer hidden-value' } }
    fixture[path].events[1].detail = null
    fixture[path].model = 'password=hidden-value'
    renderRig('#/rig/live', { data: fixture })
    const write = clipboard()
    fireEvent.click(cards()[0].querySelector('button'))
    expect(inspector().textContent).toContain(attack)
    expect(inspector().querySelector('img')).toBeNull()
    expect(page().outerHTML).not.toContain('hidden-value')
    await act(async () => fireEvent.click(button('Copy JSON')))
    expect(write.mock.calls[0][0]).toContain('[redacted]')
    expect(write.mock.calls[0][0]).not.toContain('hidden-value')
    key('/')
    expect(document.activeElement).toBe(eventSearch())
    fireEvent.change(eventSearch(), { target: { value: 'hidden-value' } })
    expect(cards()).toHaveLength(0)
  })

  it('makes a long session error keyboard scrollable', () => {
    const fixture = data()
    fixture[path].status = 'errored'
    fixture[path].error = 'error '.repeat(60)
    renderRig('#/rig/live', { data: fixture })
    const error = within(page()).getByRole('region', { name: 'Session error' })
    expect(error.tabIndex).toBe(0)
    expect(error.textContent).toContain('error')
  })

  it('bounds deeply nested JSON previews and newline-heavy diffs', () => {
    const fixture = data()
    fixture[path].events[0].detail = { args: '['.repeat(400) + ']'.repeat(400) }
    fixture[path].events[1].detail = { diff: '+x\n'.repeat(50000) }
    renderRig('#/rig/live', { data: fixture })
    expect(cards()[0].textContent.length).toBeLessThan(1200)
    expect(cards()[1].textContent.length).toBeLessThan(1200)
    expect(cards()[1].querySelectorAll('[data-sign]').length).toBeLessThanOrEqual(100)
  })

  it('contains focus, announces the selected event and restores focus after stepping and Escape', () => {
    populated()
    const opener = button(/Inspect event 1 · User/)
    fireEvent.click(opener)
    const dialog = within(page()).getByRole('dialog', { name: 'Event inspector' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.open).toBe(true)
    expect(within(dialog).getByRole('region', { name: 'Event details' }).tabIndex).toBe(0)
    expect(document.activeElement).toBe(button('Close inspector'))
    fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(button('Copy JSON'))
    key('Tab', document.activeElement)
    expect(document.activeElement).toBe(button('Close inspector'))
    key('j', document.activeElement)
    expect(dialog.querySelector('[aria-live="polite"]').textContent).toBe('Event #2')
    expect(document.activeElement).toBe(button('Close inspector'))
    key('Escape', document.activeElement)
    expect(document.activeElement).toBe(cards()[1].querySelector('button'))
  })

  it('selects the displayed text on clipboard failure and restores the action after feedback', async () => {
    vi.useFakeTimers()
    renderRig('#/rig/live', { data: { '/live-sessions': { sessions: [] } } })
    const write = clipboard().mockRejectedValueOnce(new Error('denied'))
    await act(async () => fireEvent.click(button('Copy command')))
    expect(window.getSelection().toString()).toBe(WATCH_CMD)
    expect(button('Copy selected text manually')).toBeTruthy()
    act(() => vi.advanceTimersByTime(3000))
    await act(async () => fireEvent.click(button('Copy command')))
    expect(write).toHaveBeenCalledTimes(2)
    expect(button('Copied')).toBeTruthy()
  })

  it('uses the responsive Rig drawer and keeps mobile controls, active filters and reduced motion styles', () => {
    const css = name => readFileSync(join(__dirname, name), 'utf8')
    const live = css('live.css')
    expect(live).toMatch(/@container live \(max-width:440px\)\{\s*\.rg-live-metrics\{grid-template-columns:repeat\(2,/)
    expect(live).toMatch(/@container rgdoc \(max-width:950px\)[\s\S]*?\.rg-live-browse\{display:inline-flex/)
    expect(live).toMatch(/\.rg-live-metrics dd\{[^}]*flex-wrap:wrap/)
    // Header sparklines own a clipped grid track beside their figure, so they cannot spill into the next stat.
    expect(live).toMatch(/\.rg-live-metrics>\.rg-live-metric-spark>dd\{display:grid;grid-template-columns:minmax\(0,auto\) minmax\(0,1fr\)/)
    expect(live).toMatch(/\.rg-live-spark\{[^}]*overflow:hidden/)
    expect(live).toMatch(/\.rg-live-metrics>div\{overflow:hidden\}/)
    expect(live).toMatch(/\.rg-live-chips \.rg-filt\[aria-pressed=true\]\{[^}]*text-decoration:underline/)
    expect(live).toMatch(/\.rg-live-scroll:has\(\+\.rg-live-jump\)\{[^}]*scroll-padding-bottom:/)
    expect(css('../rig.css')).toMatch(/prefers-reduced-motion:reduce\)\{\.rig \*[^}]*animation:none!important/)
    expect(css('../primitives.css')).toMatch(/\.rg-modal\.rg-drawer\{[^}]*width:min\(var\(--rig-modal-w\),100vw\)/)
    populated()
    key('j')
    expect(inspector().classList.contains('rg-drawer')).toBe(true)
  })
})

describe('live lifecycle', () => {
  it('keeps shortcuts out of other overlays, disconnects observers and drops a pending frame on switch', () => {
    vi.useFakeTimers()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() { disconnect() }
      unobserve() {}
    })
    populated()
    const es = EventSource.mock.instances[EventSource.mock.calls.findIndex(([url]) => url.endsWith(ID + '/stream'))]
    const overlay = document.createElement('dialog')
    overlay.setAttribute('open', '')
    page().appendChild(overlay)
    key('j')
    expect(inspector()).toBeNull()
    overlay.remove()
    const late = es.onmessage
    act(() => emit(es, { seq: 11, kind: 'note', summary: 'old activity' }))
    fireEvent.click(button(/Rename a flag/))
    expect(es.close).toHaveBeenCalledTimes(1)
    expect(es.onmessage).toBeNull()
    expect(disconnect).toHaveBeenCalled()
    act(() => {
      late({ data: JSON.stringify({ seq: 12, kind: 'note', summary: 'stale' }) })
      vi.advanceTimersByTime(200)
    })
    expect(cards()).toHaveLength(0)
  })

  it('keeps the focused event mounted while a full timeline receives new frames', () => {
    vi.useFakeTimers()
    const fixture = data()
    fixture['/live-sessions/' + ID].events = Array.from({ length: 150 }, (_, i) => ({ kind: 'note', seq: i + 1 }))
    renderRig('#/rig/live', { data: fixture })
    const first = cards()[0].querySelector('button')
    act(() => first.focus())
    const es = EventSource.mock.instances[EventSource.mock.calls.findIndex(([url]) => url.endsWith(ID + '/stream'))]
    act(() => {
      emit(es, { seq: 151, kind: 'note' })
      vi.advanceTimersByTime(100)
    })
    expect(first.isConnected).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(button('Jump to latest')).toBeTruthy()
  })
})
