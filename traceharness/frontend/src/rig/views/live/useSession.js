import { useEffect, useState } from 'react'
import { api } from '../../../api'
import { append, snapshot } from './events'

// Each mounted session owns one snapshot and one stream. Native EventSource resumes
// with Last-Event-ID, and the first connection also replays the initial GET.
export function useSession(initial, listed) {
  const [data, setData] = useState(() => snapshot(initial))
  const [phase, setPhase] = useState('Connecting')
  const [paused, setPaused] = useState(null)
  const { id, status } = data.row
  const path = '/live-sessions/' + encodeURIComponent(id)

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
    let pending = []
    let timer
    let closed = false
    function flush() {
      clearTimeout(timer)
      timer = undefined
      const batch = pending
      pending = []
      if (batch.length) setData(prev => append(prev, batch))
    }
    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      source.close()
    }
    source.onopen = () => { if (!closed) setPhase('Live') }
    source.onmessage = message => {
      if (closed) return
      try { pending.push(JSON.parse(message.data)) } catch { return }
      timer ??= setTimeout(flush, 80)
    }
    source.onerror = () => {
      if (closed) return
      flush()
      setPhase(source.readyState === 2 ? 'Polling' : 'Reconnecting')
    }
    source.addEventListener?.('end', message => {
      if (closed) return
      flush()
      close()
      let end
      try { end = JSON.parse(message.data) } catch { /* reconcile with the server below */ }
      if (end?.status) setData(prev => ({ ...prev, row: { ...prev.row, status: end.status, error: end.error } }))
      setPhase('Ended')
    })
    return close
  }, [path, status])

  // The list sees heartbeats and idle expiry (including revival) even when SSE
  // sends nothing. Reconcile gaps and terminal timestamps using only the tail.
  useEffect(() => {
    let disposed = false
    let busy = false
    let cursor = data.last
    async function sync() {
      if (busy) return
      busy = true
      try {
        const { events = [], ...meta } = await api(path + '?since=' + cursor)
        if (disposed || meta.id !== id) return
        cursor = events.at(-1)?.seq ?? cursor
        setData(prev => prev.last > cursor ? prev : append(prev, events, meta))
      } catch { /* the next list refresh or fallback poll retries */ }
      finally { busy = false }
    }
    const fallback = status === 'active' && (phase === 'Polling' || phase === 'Reconnecting')
    const changed = listed && (listed.status !== status || listed.event_count > data.items.length ||
      listed.model !== data.row.model || listed.cwd !== data.row.cwd || listed.title !== data.row.title)
    if (changed || (phase === 'Ended' && !data.row.ended_at) || fallback) sync()
    const timer = fallback ? setInterval(sync, 2000) : null
    return () => { disposed = true; clearInterval(timer) }
  }, [path, id, listed, phase, status]) // snapshot the cursor per reconciliation, never per frame

  return {
    data: paused || data,
    connection: paused ? 'Paused' : status !== 'active' ? 'Ended' : phase,
    toggle: () => setPaused(paused ? null : data),
  }
}
