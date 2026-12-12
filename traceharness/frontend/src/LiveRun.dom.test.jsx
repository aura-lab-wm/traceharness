// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { useLiveRun } from './api'
import { useSession } from './rig/views/live/useSession'

/* A fake EventSource the tests drive by hand: emit() dispatches a message or a named event,
   open()/fail() play the browser's readyState semantics -- CLOSED (2) after a non-200 response
   (no retry), CONNECTING (0) after a dropped connection (retry with Last-Event-ID). */
class FakeES {
  static instances = []
  constructor(url) { this.url = url; this.readyState = 0; this.listeners = {}; this.closed = false; FakeES.instances.push(this) }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true; this.readyState = 2 }
  emit(type, data) {
    const ev = { data: typeof data === 'string' ? data : JSON.stringify(data) }
    if (type === 'message' && this.onmessage) this.onmessage(ev)
    for (const fn of this.listeners[type] || []) fn(ev)
  }
  open() { this.readyState = 1; this.onopen?.({}) }
  fail(closed) { this.readyState = closed ? 2 : 0; this.onerror?.({}) }
}

function Probe({ dir, runId, enabled = true }) {
  const s = useLiveRun(dir, runId, enabled)
  return <pre data-testid="s">{JSON.stringify({ phase: s.phase, n: s.spans.length, last: s.lastSeq, un: s.unreadable, rc: s.reconnecting, sum: s.summary && s.summary.exit_reason })}</pre>
}
const state = () => JSON.parse(screen.getByTestId('s').textContent)
const span = (seq, span = 'chat') => ({ seq, span, run_id: 'r1' })

beforeEach(() => { FakeES.instances = []; vi.stubGlobal('EventSource', FakeES) })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('useLiveRun', () => {
  it('opens the stream for the run and appends spans in order, ignoring a replayed seq', () => {
    render(<Probe dir="demo mock" runId="r1" />)
    const es = FakeES.instances[0]
    expect(es.url).toBe('/api/runs/demo%20mock/r1/stream')
    expect(state().phase).toBe('connecting')
    act(() => { es.open(); es.emit('message', span(0, 'invoke_agent')); es.emit('message', span(1)); es.emit('message', span(1)) })
    expect(state()).toMatchObject({ phase: 'live', n: 2, last: 1 })
  })

  it('finishes on the end event with its summary and closes the source', () => {
    render(<Probe dir="d" runId="r1" />)
    const es = FakeES.instances[0]
    act(() => { es.open(); es.emit('message', span(0)); es.emit('end', { exit_reason: 'submitted' }) })
    expect(state()).toMatchObject({ phase: 'finished', n: 1, sum: 'submitted' })
    expect(es.closed).toBe(true)
  })

  it('an end event with a null body still finishes (the page then reads run_detail)', () => {
    render(<Probe dir="d" runId="r1" />)
    act(() => { FakeES.instances[0].emit('end', 'null') })
    expect(state()).toMatchObject({ phase: 'finished', sum: null })
  })

  it('marks the run abandoned on the synthetic status and closes', () => {
    render(<Probe dir="d" runId="r1" />)
    const es = FakeES.instances[0]
    act(() => { es.open(); es.emit('message', { span: 'live_status', status: 'abandoned' }) })
    expect(state().phase).toBe('abandoned')
    expect(es.closed).toBe(true)
  })

  it('a closed connection (non-200) means the run is missing; a dropped one means reconnecting', () => {
    render(<Probe dir="d" runId="r1" />)
    const es = FakeES.instances[0]
    act(() => es.fail(false))
    expect(state()).toMatchObject({ rc: true })
    act(() => es.open())
    expect(state()).toMatchObject({ rc: false })
    act(() => es.fail(true))
    expect(state().phase).toBe('missing')
  })

  it('counts unreadable lines once per line number, even when a reconnect replays them', () => {
    render(<Probe dir="d" runId="r1" />)
    const es = FakeES.instances[0]
    act(() => { es.emit('message', { span: 'live_status', status: 'unreadable_line', line: 2 }); es.emit('message', { span: 'live_status', status: 'unreadable_line', line: 2 }); es.emit('message', { span: 'live_status', status: 'unreadable_line', line: 9 }) })
    expect(state().un).toBe(2)
  })

  it('opens nothing when disabled, and reopens for a new run id', () => {
    const { rerender } = render(<Probe dir="d" runId="r1" enabled={false} />)
    expect(FakeES.instances).toHaveLength(0)
    rerender(<Probe dir="d" runId="r1" />)
    expect(FakeES.instances).toHaveLength(1)
    act(() => FakeES.instances[0].emit('message', span(0)))
    rerender(<Probe dir="d" runId="r2" />)
    expect(FakeES.instances).toHaveLength(2)
    expect(FakeES.instances[0].closed).toBe(true)
    expect(state()).toMatchObject({ phase: 'connecting', n: 0 })
  })
})

describe('sentinel sessions use the live-sessions contract', () => {
  const initial = { id: 'ls1234567890abcdef', status: 'active', events: [{ seq: 1, kind: 'turn', summary: 'hello' }] }
  const response = data => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => data })

  it('flushes the final batch on the named end frame and reads only the tail for terminal metadata', async () => {
    const fetch = vi.fn(async () => response({ ...initial, status: 'errored', error: 'stopped', ended_at: 42, events: [] }))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useSession(initial))
    const es = FakeES.instances[0]
    expect(es.url).toBe('/api/live-sessions/' + initial.id + '/stream')
    await act(async () => {
      es.open()
      es.emit('message', initial.events[0])
      es.emit('message', 'bad json')
      es.emit('message', { seq: 2, kind: 'tool_result', summary: 'output' })
      es.emit('end', { status: 'errored', error: 'stopped' })
    })
    expect(es.closed).toBe(true)
    expect(result.current.connection).toBe('Ended')
    expect(result.current.data.items).toHaveLength(2)
    expect(result.current.data.row).toMatchObject({ status: 'errored', error: 'stopped', ended_at: 42 })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/live-sessions/' + initial.id + '?since=2'])
  })

  it('falls back to tail polling after a permanent SSE failure and accepts a revived heartbeat', async () => {
    const idle = { ...initial, events: [], status: 'errored', error: 'no heartbeat' }
    const fetch = vi.fn().mockResolvedValueOnce(response(idle)).mockResolvedValueOnce(response({ ...initial, events: [], error: null }))
    vi.stubGlobal('fetch', fetch)
    const { result, rerender } = renderHook(listed => useSession(initial, listed))
    await act(async () => FakeES.instances[0].fail(true))
    expect(result.current.data.row.error).toBe('no heartbeat')
    expect(result.current.connection).toBe('Ended')
    await act(async () => rerender({ status: 'active', event_count: 1 }))
    expect(FakeES.instances).toHaveLength(2)
    act(() => FakeES.instances[1].open())
    expect(result.current.connection).toBe('Live')
    expect(result.current.data.row.error).toBeNull()
  })

  const usage = (seq, n) => ({ seq, kind: 'usage', detail: { input_tokens: n, cache_read_tokens: n } })
  const advance = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('repairs a gap across native reconnect and discards replayed frames without reopening the source', async () => {
    vi.useFakeTimers()
    const tail = Promise.withResolvers()
    const fetch = vi.fn(() => tail.promise)
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useSession(initial))
    const es = FakeES.instances[0]
    act(() => {
      es.open()
      es.emit('message', usage(3, 30))
      es.fail(false)
    })
    expect(result.current.connection).toBe('Reconnecting')
    expect(result.current.data.last).toBe(1)
    expect(fetch.mock.calls[0][0]).toMatch(/\?since=1$/)
    act(() => {
      es.open()
      es.emit('message', usage(3, 30))
      es.emit('message', usage(4, 40))
    })
    await advance(100)
    await act(async () => tail.resolve(response({ ...initial, input_tokens: 50, events: [usage(3, 30), usage(2, 20)] })))
    expect(result.current.data.items.map(i => i.event.seq)).toEqual([1, 2, 3, 4])
    expect(result.current.data.row.input_tokens).toBe(90)
    expect(result.current.data.cached).toBe(90)
    expect(result.current.data.last).toBe(4)
    expect(FakeES.instances).toHaveLength(1)
    expect(es.closed).toBe(false)
    expect(result.current.connection).toBe('Live')
  })

  it('reads from the last accepted frame on invalid JSON, mismatched IDs and oversized frames', async () => {
    const fetch = vi.fn(async () => response({ ...initial, events: [usage(2, 5)] }))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useSession(initial))
    const es = FakeES.instances[0]
    await act(async () => {
      es.onmessage({ lastEventId: '2', data: '{' })
      es.emit('message', { seq: 2, kind: null })
      es.onmessage({ lastEventId: '3', data: JSON.stringify(usage(99, 999)) })
      es.emit('message', { seq: 4, summary: 'a'.repeat(70000) })
    })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/live-sessions/' + initial.id + '?since=1'])
    expect(result.current.data.last).toBe(2)
    expect(result.current.data.cached).toBe(5)
  })

  it('retries a failed final read even without list updates and ignores late callbacks', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response({ ...initial, status: 'completed', events: [usage(2, 12)], ended_at: 12 }))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useSession(initial))
    const es = FakeES.instances[0]
    const late = es.onmessage
    await act(async () => es.emit('end', 'broken'))
    expect(es.closed).toBe(true)
    expect(result.current.failed).toBe(true)
    act(() => late({ data: JSON.stringify(usage(2, 99)) }))
    await advance(2000)
    expect(result.current.failed).toBe(false)
    expect(result.current.connection).toBe('Ended')
    expect(result.current.data.cached).toBe(12)
    expect(result.current.data.row.ended_at).toBe(12)
    await advance(6000)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps a slow tail read through heartbeat churn, then aborts the next poll on unmount', async () => {
    vi.useFakeTimers()
    const pending = Promise.withResolvers()
    const fetch = vi.fn().mockReturnValueOnce(pending.promise).mockReturnValue(new Promise(() => {}))
    vi.stubGlobal('fetch', fetch)
    const { result, rerender, unmount } = renderHook(row => useSession(initial, row))
    const es = FakeES.instances[0]
    const lateOpen = es.onopen
    act(() => es.fail(true))
    expect(es.closed).toBe(true)
    act(() => lateOpen())
    expect(result.current.connection).toBe('Polling')
    rerender({ status: 'active', event_count: 2 })
    await advance(5000)
    rerender({ status: 'active', event_count: 2, updated_at: 27 })
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve(response({ ...initial, events: [usage(2, 7)] })))
    expect(result.current.data.last).toBe(2)
    await advance(2000)
    expect(fetch.mock.calls[1][0]).toMatch(/\?since=2$/)
    unmount()
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('discards a stale active response after a terminal frame and cancels the batch timer', async () => {
    vi.useFakeTimers()
    const slow = Promise.withResolvers()
    const fetch = vi.fn().mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(response({ ...initial, status: 'completed', ended_at: 9, events: [] }))
    vi.stubGlobal('fetch', fetch)
    const { result, unmount } = renderHook(() => useSession(initial))
    const es = FakeES.instances[0]
    act(() => es.fail(false))
    await act(async () => {
      es.emit('message', usage(2, 7))
      es.emit('end', { status: 'completed' })
    })
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
    await act(async () => slow.resolve(response(initial)))
    expect(result.current.data.row.status).toBe('completed')
    expect(result.current.data.last).toBe(2)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('polls if EventSource is unavailable and reports invalid tail responses', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('EventSource', undefined)
    const fetch = vi.fn().mockResolvedValueOnce(response({ ...initial, id: 'wrong' }))
      .mockResolvedValueOnce(response({ ...initial, events: [usage(2, 15)] }))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useSession(initial))
    await advance(0)
    expect(result.current.connection).toBe('Polling')
    expect(result.current.failed).toBe(true)
    await advance(2000)
    expect(result.current.data.cached).toBe(15)
    expect(result.current.failed).toBe(false)
  })

  it('checks idle expiry and revival outside the limited list and stops polling after completion', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ ...initial, status: 'errored', error: 'no heartbeat', ended_at: 12, events: [] }))
      .mockResolvedValueOnce(response({ ...initial, error: null, ended_at: null, events: [] }))
      .mockResolvedValueOnce(response({ ...initial, status: 'completed', ended_at: 43, events: [] }))
    vi.stubGlobal('fetch', fetch)
    const { result, rerender } = renderHook(listed => useSession(initial, listed), { initialProps: null })
    await advance(0)
    expect(result.current.data.row.error).toBe('no heartbeat')
    expect(FakeES.instances[0].closed).toBe(true)
    await advance(2000)
    expect(result.current.data.row.status).toBe('active')
    expect(FakeES.instances).toHaveLength(2)
    await advance(2000)
    expect(result.current.data.row.status).toBe('completed')
    rerender({ status: 'active' })
    await advance(5000)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(FakeES.instances[1].closed).toBe(true)
  })

  it('retries incomplete terminal metadata and keeps the display paused through stream close', async () => {
    vi.useFakeTimers()
    const completed = { ...initial, status: 'completed', events: [] }
    const fetch = vi.fn().mockResolvedValueOnce(response(initial))
      .mockResolvedValueOnce(response(completed))
      .mockResolvedValueOnce(response({ ...completed, ended_at: 19 }))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useSession(initial))
    act(() => result.current.toggle())
    const es = FakeES.instances[0]
    await act(async () => {
      es.emit('message', usage(2, 10))
      es.emit('end', { status: 'completed' })
    })
    expect(result.current.failed).toBe(true)
    await advance(2000)
    expect(result.current.failed).toBe(true)
    await advance(2000)
    expect(result.current.connection).toBe('Paused')
    expect(result.current.data.last).toBe(1)
    act(() => result.current.toggle())
    expect(result.current.connection).toBe('Ended')
    expect(result.current.data.row.ended_at).toBe(19)
    expect(result.current.data.last).toBe(2)
  })
})
