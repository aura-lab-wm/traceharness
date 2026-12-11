// @vitest-environment jsdom
/* Live (#/rig/live): active and recent sessions, one session's events, the sentinel command. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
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

  it('an empty server says no session has been forwarded', () => {
    renderRig('#/rig/live', { data: { '/live-sessions': { sessions: [] } } })
    expect(page().querySelector('[data-el="live-empty"]').textContent).toContain('No live session yet')
    expect(page().querySelector('[data-el="live-pick"]').textContent).toContain('Select a session')
  })
})
