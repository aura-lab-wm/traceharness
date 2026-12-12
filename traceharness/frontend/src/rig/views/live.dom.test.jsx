// @vitest-environment jsdom
/* Live (#/rig/live): active and recent sessions, one session's events, the sentinel command. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig } from '../../../test/rig-testing'
import { WATCH_CMD } from './live.jsx'

afterEach(resetRig)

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
    ...row, id: OTHER, source: 'cursor', agent: 'cursor', title: 'Rename a flag', status: 'completed', model: '',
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
  it('lists active and completed sessions and shows the sentinel command', () => {
    renderRig('#/rig/live', { data: data() })
    const live = page()
    expect(live.querySelector('h1').textContent).toBe('Live')
    const rows = [...live.querySelectorAll('[data-el="live-session"]')]
    expect(rows.map((r) => r.querySelector('.rg-live-title').textContent)).toEqual(['Fix the slugify bug', 'Rename a flag'])
    expect(rows[0].textContent).toContain('Active')
    expect(rows[0].textContent).toContain('3 in · 120 out')
    expect(rows[1].textContent).toContain('Completed')
    expect(rows[1].textContent).toContain('tokens not recorded')
    expect(live.querySelector('[data-el="live-cmd"]').textContent).toBe(WATCH_CMD)
    expect(document.querySelector('[data-el="nav-live"]').getAttribute('aria-current')).toBe('page')
  })

  it('opens a session and shows it as steps, with its numbers on top', () => {
    renderRig('#/rig/live', { data: data() })
    act(() => { fireEvent.click(page().querySelector('[data-session="' + ID + '"]')) })
    expect(location.hash).toContain('live:' + ID)
    const stream = page().querySelector('[data-el="live-stream"]')
    const facts = stream.querySelector('[data-el="live-session-meta"]').textContent
    for (const said of ['/work/demo', 'Steps', '3 in · 120 out', 'claude-opus-5', 'laptop']) expect(facts).toContain(said)
    const steps = [...stream.querySelectorAll('[data-el="live-step"]')]
    expect(steps).toHaveLength(1)
    expect(steps[0].querySelector('.rg-live-strow').textContent).toContain('pytest -q')
    // an active session follows its newest step: it is open, with what was asked and the call in a code box
    const detail = steps[0].querySelector('[data-el="live-step-detail"]')
    expect(detail.textContent).toContain('Fix the slugify bug')
    expect(detail.querySelector('[data-el="live-call"] pre').textContent).toBe('pytest -q')
    expect(detail.textContent).toContain('Waiting for the result')
  })

  it('a session that times its model calls is one step per call; a step opens and folds on a click', () => {
    const d = data()
    const ev = (seq, kind, summary, detail = {}) => ({ seq, kind, summary, detail, ts: '2026-09-10T10:00:00Z', at: '2026-09-10T10:00:00Z' })
    d[`/live-sessions/${ID}`] = {
      ...d[`/live-sessions/${ID}`], source: 'codex', agent: 'codex-1', status: 'completed',
      events: [
        ev(1, 'note', 'System prompt (1,200 characters, 12 tools): You are a coding agent.', { chars: 1200, tools: 12 }),
        ev(2, 'turn', 'Count the lines', { role: 'user' }),
        ev(3, 'shell', 'Bash wc -l words.txt', { tool: 'Bash', command: 'wc -l words.txt' }),
        ev(4, 'usage', '2 in · 138 out', { input_tokens: 2, output_tokens: 138, cache_read_tokens: 900 }),
        ev(5, 'timing', 'Model call 1: m, 2.2 s', { ms: 2200, first_byte_ms: 1000 }),
        ev(6, 'tool_result', '3 words.txt', {}),
        ev(7, 'turn', 'It has 3 lines.', { role: 'assistant' }),
        ev(8, 'usage', '2 in · 27 out', { input_tokens: 2, output_tokens: 27 }),
        ev(9, 'timing', 'Model call 2: m, 0.7 s', { ms: 700 }),
      ],
    }
    renderRig('#/rig/live:' + ID, { data: d })
    const stream = page().querySelector('[data-el="live-stream"]')
    const facts = stream.querySelector('[data-el="live-session-meta"]').textContent
    for (const said of ['codex · codex-1', 'Model time', '2.9 s', 'Read from cache', '900']) expect(facts).toContain(said)
    expect(stream.querySelector('[data-el="live-system"] summary').textContent).toBe('System prompt · 1,200 characters · 12 tools')
    const rows = () => [...stream.querySelectorAll('[data-el="live-step"]')]
    expect(rows().map((r) => r.querySelector('.rg-live-strow').textContent.replace(/\s+/g, ' '))).toEqual([
      'S1Bash wc -l words.txt138 tok out · 2.2 s', 'A2Reply It has 3 lines.27 tok out · 0.7 s'])
    // a finished session opens at its first step: the call, and the output that came with the next call
    const first = rows()[0]
    expect(first.querySelector('.rg-live-strow').getAttribute('aria-expanded')).toBe('true')
    expect([...first.querySelectorAll('[data-el="live-call"] pre')].map((p) => p.textContent)).toEqual(['wc -l words.txt', '3 words.txt'])
    expect(first.querySelector('[data-el="live-step-numbers"]').textContent).toContain('first byte 1.0 s')
    act(() => { fireEvent.click(rows()[1].querySelector('.rg-live-strow')) })
    expect(rows()[0].querySelector('[data-el="live-step-detail"]')).toBeNull()
    expect(rows()[1].querySelector('[data-el="live-step-detail"]').textContent).toContain('It has 3 lines.')
    act(() => { fireEvent.click(rows()[1].querySelector('.rg-live-strow')) })
    expect(stream.querySelector('[data-el="live-step-detail"]')).toBeNull()
  })

  it('offers one way to start: the sentinel reading session files', () => {
    renderRig('#/rig/live', { data: data() })
    const start = page().querySelector('[data-el="live-start"]')
    expect(start.querySelectorAll('[data-el="live-how"]').length).toBe(1)
    expect(start.querySelector('[data-el="live-cmd"]').textContent).toBe(WATCH_CMD)
  })

  it('a session whose agent has a name of its own shows it', () => {
    const d = data()
    d['/live-sessions'].sessions[0] = { ...d['/live-sessions'].sessions[0], source: 'codex', agent: 'codex-2' }
    renderRig('#/rig/live', { data: d })
    const rows = [...page().querySelectorAll('[data-el="live-session"]')]
    expect(rows[0].textContent).toContain('codex · codex-2')
    expect(rows[1].textContent).not.toContain('cursor · cursor')
  })

  it('heads the list with how many sessions there are; a row keeps its state and time on one line, its agent and model on the next', () => {
    renderRig('#/rig/live', { data: data() })
    expect(page().querySelector('[data-el="live-count"]').textContent).toBe('Sessions 2 · 1 active')
    const lines = [...page().querySelector('[data-el="live-session"]').querySelectorAll('.rg-live-meta')].map((x) => x.textContent)
    expect(lines[0]).toMatch(/^Active · /)
    expect(lines[0]).not.toContain('claude_code')
    expect(lines[1]).toBe('claude_code · claude-opus-5 · 3 in · 120 out')
  })

  it('a session whose first words were instructions is named by where it came from', () => {
    const d = data()
    d['/live-sessions'].sessions[0] = { ...d['/live-sessions'].sessions[0], title: '<system-reminder> Codebase and user instructions are shown below…' }
    renderRig('#/rig/live', { data: d })
    const row = page().querySelector('[data-el="live-session"]')
    expect(row.querySelector('.rg-live-title').textContent).toBe('Session from claude_code')
    expect(row.textContent).not.toContain('system-reminder')
  })

  it('says it keeps nothing as a dataset, and Record a session goes to where sessions are kept', async () => {
    renderRig('#/rig/live', { data: data() })
    const note = page().querySelector('[data-el="live-vs-record"]')
    expect(note.textContent).toContain('not kept as a dataset')
    act(() => { fireEvent.click(within(note).getByRole('button', { name: 'Record a session' })) })
    await waitFor(() => expect(location.hash).toContain('new:record'))
  })

  it('an empty server says no session has been forwarded', () => {
    renderRig('#/rig/live', { data: { '/live-sessions': { sessions: [] } } })
    expect(page().querySelector('[data-el="live-empty"]').textContent).toContain('No live session yet')
    expect(page().querySelector('[data-el="live-pick"]').textContent).toContain('Select a session')
  })
})
