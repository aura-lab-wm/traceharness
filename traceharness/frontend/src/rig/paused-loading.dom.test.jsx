// @vitest-environment jsdom
/* The Waiting page says "No run is waiting" only once the server has said so: while /api/paused is on its way it
   shows that it is reading, and a request that failed says it failed. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { PausedRuns } from './PausePanel'

const RUN = {
  dir: 'demo', run_id: '20260101-000000-abc123', task_id: 't02_intervals', harness_id: 'baseline', model: 'mock', step: 2,
  reason: ['before_tools: run_tests'], timeout_s: 900, on_timeout: 'abort', deadline_ts: Date.now() / 1000 + 600,
  pending: [{ index: 0, id: 'c1', name: 'run_tests', arguments: {} }],
}
const ok = (body) => ({ ok: true, status: 200, statusText: 'OK', json: async () => body, headers: { get: () => 'application/json' } })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); try { sessionStorage.clear() } catch { /* */ } })
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })

describe('the Waiting page before the answer', () => {
  it('reads first, and lists the waiting run once /api/paused answers', async () => {
    let release
    const held = new Promise((r) => { release = r })
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/pause/config') ? ok({ token_required: false }) : held)))
    const { container } = render(<PausedRuns />)
    await flush()
    expect(screen.queryByText('No run is waiting for you.')).toBeNull()
    expect(container.querySelector('[data-el="paused-loading"]')).toBeTruthy()
    await act(async () => { release(ok([RUN])) })
    await flush()
    expect(container.querySelector('[data-el="paused-loading"]')).toBeNull()
    expect(screen.getByRole('region', { name: /is waiting for a decision/ })).toBeTruthy()
  })
  it('a list that failed to load says so, not that nothing waits', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/pause/config') ? ok({ token_required: false })
      : { ok: false, status: 500, statusText: 'Server Error', json: async () => ({ detail: 'boom' }), headers: { get: () => 'application/json' } })))
    const { container } = render(<PausedRuns />)
    await flush()
    expect(screen.queryByText('No run is waiting for you.')).toBeNull()
    expect(container.querySelector('[data-el="paused-error"]')).toBeTruthy()
  })
  it('quiet (inside Run setup) stays silent while reading', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/pause/config') ? ok({ token_required: false }) : new Promise(() => {}))))
    const { container } = render(<PausedRuns quiet />)
    await flush()
    expect(container.innerHTML).toBe('')
  })
})
