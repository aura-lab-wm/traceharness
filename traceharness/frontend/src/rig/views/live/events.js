import { fmt } from '../../data'

export const statuses = { active: 'Active', errored: 'Errored', completed: 'Completed' }
// Match Store's session cap and flat public payload. Keep the entire valid session searchable.
export const MAX_EVENTS = 20_000
export const validSeq = seq => Number.isSafeInteger(seq) && seq > 0 && seq <= MAX_EVENTS
export const validId = id => typeof id === 'string' && /^ls[0-9a-f]{16}$/.test(id)
const text = value => typeof value === 'string' ? value.slice(0, 1024) : ''
const amount = value => Number.isFinite(value) && value >= 0 ? value : null
const sensitive = /^key$|password|passwd|secret|token|api[_-]?key|authorization|credential|private[_-]?key/i
const marker = /^\[redacted(?::[\w-]+)?\]$/i

// Defense in depth for older stores and unexpected payloads. Apply before search, preview or copy.
function cleanText(value) {
  return text(value)
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|authorization|credential|private[_-]?key)["']?\s*[:=]\s*)(?!\[redacted)(?:"[^"]*"?|'[^']*'?|[^\s,;]+)/gi, '$1[redacted]')
}

export function metadata(raw) {
  const row = {}
  for (const key of ['id', 'source', 'agent', 'title', 'cwd', 'model', 'host', 'started', 'updated', 'ended', 'error']) {
    if (raw?.[key] !== undefined) row[key] = raw[key] == null ? null : cleanText(raw[key])
  }
  for (const key of ['started_at', 'updated_at', 'ended_at', 'event_count', 'input_tokens', 'output_tokens', 'cost_usd', 'tool_calls']) {
    if (raw?.[key] !== undefined) row[key] = amount(raw[key])
  }
  if (raw?.status !== undefined) row.status = typeof raw.status === 'string' && Object.hasOwn(statuses, raw.status) ? raw.status : 'unknown'
  // the harness the session ran under: short strings only, by the names the server keeps
  if (raw?.harness && typeof raw.harness === 'object' && !Array.isArray(raw.harness)) {
    row.harness = {}
    for (const key of HARNESS_KEYS) if (typeof raw.harness[key] === 'string' && raw.harness[key]) row.harness[key] = cleanText(raw.harness[key]).slice(0, 64)
  }
  return row
}
const HARNESS_KEYS = ['harness_version', 'git_branch', 'entrypoint', 'session_kind', 'permission_mode', 'approval_policy', 'sandbox', 'reasoning_effort']

function detailOf(raw) {
  const detail = Object.create(null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return detail
  let count = 0
  for (const key in raw) {
    if (!Object.hasOwn(raw, key) || ++count > 12) break
    const value = raw[key]
    if (key.length > 80) continue
    if (key.endsWith('_tokens') || key === 'cost_usd') detail[key] = amount(value)
    else if (sensitive.test(key) && !marker.test(text(value))) detail[key] = '[redacted]'
    else if (typeof value === 'string') detail[key] = cleanText(value)
    else if (value == null || Number.isFinite(value) || typeof value === 'boolean') detail[key] = value
  }
  return detail
}

function publicEvent(raw) {
  const event = {}
  for (const key of Object.keys(raw)) {
    if (key === 'seq') event.seq = raw.seq
    else if (key === 'kind') event.kind = text(raw.kind)
    else if (key === 'detail') event.detail = detailOf(raw.detail)
    else if (['summary', 'ts', 'at'].includes(key)) event[key] = raw[key] == null ? null : cleanText(raw[key])
  }
  event.kind ||= 'note'
  return event
}

export const types = {
  turn: ['Turns', 'chat', 'm1'],
  tool_call: ['Tools', 'wrench', 'm3'],
  tool_result: ['Results', 'chevrons', 'm2'],
  shell: ['Shell', 'agent', 'm4'],
  file_change: ['Files', 'file', 'ph-edit'],
  reasoning: ['Reasoning', 'buddy', 'm8'],
  usage: ['Usage', 'chart', 'ser2'],
  other: ['Other', 'info', 'ser5'],
  error: ['Errors', 'alert', 'red'],
  warning: ['Warnings', 'alert', 'amb'],
}
export const tone = type => ({ '--rig-live-tone': 'var(--rig-' + types[type][2] + ')' })
export function money(n) {
  if (!Number.isFinite(n)) return '—'
  return fmt.usd(n, n !== +n.toFixed(4) ? 6 : n !== +n.toFixed(2) ? 4 : 2)
}
export const agent = row => (row.agent || row.source || '').replaceAll('_', ' ')
export const sessionTitle = row => row.title || row.source || row.id

export function elapsed(row, now) {
  const end = row.status === 'active' ? now : row.ended_at
  if (!Number.isFinite(end) || !Number.isFinite(row.started_at) || end < row.started_at) return '—'
  const seconds = Math.floor(end - row.started_at)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
}

const labels = { turn: 'Turn', shell: 'Shell', tool_call: 'Tool call', tool_result: 'Tool result', file_change: 'File change', usage: 'Usage', status: 'Status', timing: 'Timing', note: 'Note', reasoning: 'Reasoning' }

function usagePreview(d) {
  return [
    d.input_tokens != null && fmt.int(d.input_tokens) + ' in',
    d.output_tokens != null && fmt.int(d.output_tokens) + ' out',
    Number.isFinite(d.cache_read_tokens) && fmt.int(d.cache_read_tokens) + ' cached',
    d.cost_usd != null && money(d.cost_usd),
  ].filter(Boolean).join(' · ')
}

function describe(event, source) {
  const { kind, summary = '', detail: d = {} } = event
  // Codex agent_reasoning is forwarded as a note. Other sources' notes are generic.
  const note = kind === 'note' || kind === 'status'
  const reasoning = kind === 'note' && (source === 'codex' || /^(thinking|reasoning):/i.test(summary))
  const key = reasoning ? 'reasoning' : kind
  const status = String(d.status || '')
  const error = d.is_error === true || d.error || /^(error|errored|failed|failure)$/i.test(status) || (note && /^error:/i.test(summary))
  const warning = /^(warn|warning)$/i.test(status) || (note && /^warn(ing)?:/i.test(summary))
  const type = error ? 'error' : warning ? 'warning' : Object.hasOwn(types, key) ? key : 'other'
  const role = kind === 'turn' && typeof d.role === 'string' && d.role
  const name = role ? role[0].toUpperCase() + role.slice(1) : Object.hasOwn(labels, key) ? labels[key] : 'Event'
  const label = d.tool ? name + ' · ' + d.tool : name
  const raw = JSON.stringify(event)
  const usage = kind === 'usage' && usagePreview(d)
  return {
    event, label, type, status: error ? 'Error' : warning ? 'Warning' : status,
    search: (label + ' ' + raw).toLowerCase(),
    redacted: /\[redacted(?::[\w-]+)?\]/i.test(raw),
    preview: usage || d.command || d.args || d.diff || d.output || d.error || summary || d.path,
  }
}

// Retain out-of-order events but resume from the contiguous prefix. Only a late
// insertion requires rebuilding cumulative samples after that point.
export function append(state, batch, meta) {
  const previous = state?.items || []
  let last = state?.last || 0
  const fresh = new Map()
  for (const raw of Array.isArray(batch) ? batch : []) {
    if (!validSeq(raw?.seq) || raw.seq <= last || fresh.has(raw.seq)) continue
    fresh.set(raw.seq, raw)
  }
  const high = previous.at(-1)?.event.seq || 0
  if (high > last) {
    for (let i = last; i < previous.length; i++) fresh.delete(previous[i].event.seq)
  }
  if (!fresh.size && !meta) return state
  const row = { ...state?.row, ...metadata(meta) }
  const counts = { ...state?.counts }
  let cached = state?.cached ?? null
  const items = fresh.size ? previous.slice() : previous
  let from = previous.length
  for (const raw of fresh.values()) {
    const event = publicEvent(raw)
    const item = describe(event, row.source)
    const d = event.detail || {}
    if (event.kind === 'usage') {
      if (Number.isFinite(d.cache_read_tokens)) cached = (cached ?? 0) + d.cache_read_tokens
      for (const field of ['input_tokens', 'output_tokens', 'cost_usd']) {
        if (meta?.[field] === undefined && Number.isFinite(d[field])) row[field] = (row[field] ?? 0) + d[field]
      }
      if (row.cost_usd != null) row.cost_usd = +row.cost_usd.toFixed(6)
    }
    if (meta?.tool_calls === undefined && (event.kind === 'shell' || event.kind === 'tool_call')) row.tool_calls = (row.tool_calls ?? 0) + 1
    counts[item.type] = (counts[item.type] || 0) + 1
    if (event.seq <= high) from = last
    items.push(item)
  }
  if (fresh.size) {
    const suffix = items.slice(from).sort((a, b) => a.event.seq - b.event.seq)
    let tokens = items[from - 1]?.tokens ?? null
    let cost = items[from - 1]?.cost ?? null
    for (const item of suffix) {
      const { kind, detail: d } = item.event
      if (kind === 'usage' && d) {
        if (d.input_tokens != null || d.output_tokens != null) tokens = (tokens ?? 0) + (d.input_tokens ?? 0) + (d.output_tokens ?? 0)
        if (d.cost_usd != null) cost = (cost ?? 0) + d.cost_usd
      }
      items[from++] = { ...item, tokens, cost }
    }
    while (items[last]?.event.seq === last + 1) last++
    row.event_count = Math.max(row.event_count ?? 0, items.length)
  }
  return { row, items, last, counts, cached }
}

export function snapshot(initial) {
  return append(null, initial?.events, initial || {})
}

// Sample cumulative measurements directly so each update costs at most 80 points.
export function series(items, metric) {
  const total = items.at(-1)?.[metric]
  if (!Number.isFinite(total)) return null
  const step = Math.max(1, Math.ceil(items.length / 80))
  let path = 'M0 26'
  for (let i = 0; i < items.length;) {
    i = Math.min(i + step, items.length)
    const value = items[i - 1][metric] ?? 0
    path += 'H' + (i / items.length * 100) + 'V' + (26 - (total ? value / total * 24 : 0))
  }
  return path
}
