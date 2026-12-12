import { useEffect, useEffectEvent, useState } from 'react'
import { api } from '../../../api'
import { peek, sameAnswer } from '../../data'
import { append, metadata, snapshot, statuses, validId, validSeq } from './events'

const POLL_MS = 2000
const pathFor = id => '/live-sessions/' + encodeURIComponent(id)

function checkDetail(raw, id) {
  if (raw?.id !== id || typeof raw.status !== 'string' || !Object.hasOwn(statuses, raw.status) || !Array.isArray(raw.events)) {
    throw new Error('Invalid live session response.')
  }
  return raw
}

function read(raw, id) {
  if (id) return snapshot(checkDetail(raw, id))
  if (!Array.isArray(raw?.sessions)) throw new Error('Invalid live session list.')
  const rows = new Map()
  for (const row of raw.sessions) {
    if (validId(row?.id)) rows.set(row.id, { status: 'unknown', ...metadata(row) })
  }
  if (raw.sessions.length && !rows.size) throw new Error('Invalid live session list.')
  return [...rows.values()]
}

// Scope large histories to their keyed view. Consume a preloaded value if there
// is one, but never add histories to the workbench's persistent path cache.
export function useLiveRead(id = '') {
  const path = id ? pathFor(id) : '/live-sessions'
  const [result, setResult] = useState(() => {
    const cached = peek(path)
    if (cached === undefined) return {}
    try { return { data: read(cached, id) } } catch (error) { return { error } }
  })
  const [attempt, retry] = useState(0)
  const needsRead = !result.data && !result.error
  useEffect(() => {
    const controller = new AbortController()
    let timer
    async function load() {
      try {
        const raw = await api(path, { signal: controller.signal })
        if (controller.signal.aborted) return
        const data = read(raw, id)
        setResult(prev => !id && !prev.error && sameAnswer(prev.data, data) ? prev : { data })
      } catch (error) {
        if (!controller.signal.aborted) setResult(prev => ({ data: prev.data, error }))
      }
      if (!id && !controller.signal.aborted) timer = setTimeout(load, POLL_MS)
    }
    if (needsRead || attempt) load()
    else if (!id) timer = setTimeout(load, POLL_MS)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [id, path, attempt])
  return { ...result, loading: needsRead, reload: () => retry(n => n + 1) }
}

// Each keyed Session owns one stream. Keep it across transient disconnects so
// the browser sends Last-Event-ID. A fresh connection replays the initial GET.
export function useSession(initial, listed) {
  const [data, setData] = useState(() => initial.items ? initial : snapshot(initial))
  const [phase, setPhase] = useState('Connecting')
  const [paused, setPaused] = useState(null)
  const [repair, setRepair] = useState(false)
  const [failed, setFailed] = useState(false)
  const { id, status } = data.row
  const path = pathFor(id)
  const cursor = useEffectEvent(() => data.last)

  useEffect(() => {
    if (status !== 'active') return
    setPhase('Connecting')
    let source
    try {
      source = new EventSource('/api' + path + '/stream')
    } catch {
      setPhase('Polling')
      return
    }
    const pending = new Map()
    let timer
    let closed = false
    function flush() {
      clearTimeout(timer)
      timer = undefined
      if (!pending.size) return
      const batch = [...pending.values()]
      pending.clear()
      setData(prev => append(prev, batch))
    }
    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      pending.clear()
      source.removeEventListener?.('end', end)
      source.onopen = source.onerror = source.onmessage = null
      source.close()
    }
    function end(message) {
      if (closed) return
      flush()
      close()
      let body
      try { if (message.data.length <= 65536) body = JSON.parse(message.data) } catch { /* read the terminal state below */ }
      if (body?.status === 'completed' || body?.status === 'errored') {
        const terminal = metadata({ status: body.status, error: body.error })
        setData(prev => ({ ...prev, row: { ...prev.row, ...terminal } }))
      }
      setPhase('Finishing')
    }
    source.onopen = () => { if (!closed) setPhase('Live') }
    source.onmessage = message => {
      if (closed) return
      // Store sends short, flat events. Bound input even for a broken stream.
      let event
      try {
        if (message.data.length <= 65536) event = JSON.parse(message.data)
      } catch { /* an unreadable frame may still advance Last-Event-ID */ }
      if (!validSeq(event?.seq) || typeof event.kind !== 'string' || !event.kind || (message.lastEventId && message.lastEventId !== String(event.seq))) {
        setRepair(true)
        return
      }
      if (event.seq <= cursor() || pending.has(event.seq)) return
      pending.set(event.seq, event)
      if (pending.size >= 200) flush()
      else timer ??= setTimeout(flush, 80)
    }
    source.onerror = () => {
      if (closed) return
      flush()
      if (source.readyState === 2) {
        close()
        setPhase('Polling')
      } else setPhase('Reconnecting')
    }
    source.addEventListener?.('end', end)
    return close
  }, [path, status])

  // Depend on the need for repair, not list object identity. Repeated heartbeats
  // must not cancel a slow GET. A terminal frame supersedes any older read.
  const finishing = phase === 'Finishing'
  const closedCleanly = status === 'completed'
  const fallback = status === 'active' && (phase === 'Polling' || phase === 'Reconnecting')
  // undefined means the list is still loading. null means the selected row is
  // outside the server's limited list, so it cannot signal idle expiry or revival.
  const unlisted = listed === null && (status === 'active' || data.row.error === 'no heartbeat')
  const changed = !closedCleanly && listed && (listed.event_count > data.items.length ||
    ['status', 'model', 'cwd', 'title', 'error', 'ended_at'].some(key => listed[key] !== undefined && listed[key] !== data.row[key]))
  const needed = !!(finishing || fallback || unlisted || changed || repair || data.last < data.items.length || data.row.event_count > data.items.length)
  useEffect(() => {
    if (!needed) { setFailed(false); return }
    const controller = new AbortController()
    let timer
    async function sync() {
      const since = cursor()
      try {
        const raw = await api(path + '?since=' + since, { signal: controller.signal })
        if (controller.signal.aborted) return
        const { events, ...meta } = checkDetail(raw, id)
        if (closedCleanly && meta.status !== 'completed') throw new Error('Stale session status.')
        if (finishing && meta.status !== 'active' && !Number.isFinite(meta.ended_at)) {
          throw new Error('Missing terminal timestamp.')
        }
        let high = since
        for (const event of events) {
          if (!validSeq(event?.seq)) throw new Error('Invalid event sequence.')
          high = Math.max(high, event.seq)
        }
        setData(prev => {
          // The stream may already have advanced past this response. Merge
          // missing events, but never replace newer aggregates with stale ones.
          const stale = prev.items.at(-1)?.event.seq > high
          return append(prev, events, stale ? undefined : meta)
        })
        setFailed(false)
        setRepair(false)
        if (finishing) setPhase(meta.status === 'active' ? 'Polling' : 'Ended')
      } catch {
        if (controller.signal.aborted) return
        setFailed(true)
      }
      timer = setTimeout(sync, POLL_MS)
    }
    sync()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, id, needed, finishing, closedCleanly])

  return {
    data: paused || data,
    failed,
    connection: paused ? 'Paused' : status !== 'active' ? 'Ended' : phase,
    toggle: () => setPaused(paused ? null : data),
  }
}
