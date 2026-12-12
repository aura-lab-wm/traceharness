import { tokensOf } from '../../../api'
import { fmt } from '../../data'

export const statuses = { active: 'Active', errored: 'Errored', completed: 'Completed' }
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
  const name = role ? role[0].toUpperCase() + role.slice(1) : labels[key] || 'Event'
  const label = d.tool ? name + ' · ' + d.tool : name
  const raw = JSON.stringify(event)
  const usage = kind === 'usage' && usagePreview(d)
  return {
    event, label, type, status: error ? 'Error' : warning ? 'Warning' : status,
    search: (label + ' ' + raw).toLowerCase(),
    redacted: /\[redacted(?::[^\]]+)?\]/i.test(raw),
    preview: usage || d.command || d.args || d.diff || d.output || d.error || summary || d.path,
  }
}

// Index only the new records. Session metadata already counts everything in the initial GET.
export function append(state, batch, meta) {
  const row = { ...state?.row, ...meta }
  const counts = { ...state?.counts }
  const items = []
  let cached = state?.cached ?? null
  let last = state?.last || 0
  for (const event of batch) {
    if (!Number.isInteger(event?.seq) || event.seq <= last) continue
    last = event.seq
    const item = describe(event, row.source)
    const d = event.detail || {}
    if (event.kind === 'usage') {
      if (Number.isFinite(d.cache_read_tokens)) cached = (cached ?? 0) + d.cache_read_tokens
      if (!meta) {
        for (const field of ['input_tokens', 'output_tokens', 'cost_usd']) {
          if (Number.isFinite(d[field])) row[field] = (row[field] ?? 0) + d[field]
        }
        if (row.cost_usd != null) row.cost_usd = +row.cost_usd.toFixed(6)
      }
    }
    if (!meta && (event.kind === 'shell' || event.kind === 'tool_call')) row.tool_calls = (row.tool_calls ?? 0) + 1
    counts[item.type] = (counts[item.type] || 0) + 1
    items.push(item)
  }
  if (!items.length && !meta) return state
  const all = !state ? items : items.length ? state.items.concat(items) : state.items
  return { row, items: all, last, counts, cached }
}

export function snapshot({ events = [], ...meta }) {
  return append(null, events, meta)
}

// A bounded step plot over event order. A missing measurement leaves the plot blank.
export function series(items, metric) {
  const step = Math.max(1, Math.ceil(items.length / 80))
  const points = [0]
  let total = null
  for (let i = 0; i < items.length; i++) {
    const { kind, detail } = items[i].event
    if (kind === 'usage') {
      const value = metric === 'tokens' ? tokensOf(detail) : detail?.cost_usd
      if (Number.isFinite(value)) total = (total ?? 0) + value
    }
    if ((i + 1) % step === 0 || i === items.length - 1) points.push(total ?? 0)
  }
  if (total == null) return null
  return points.map((value, i) => {
    const x = Math.min(i * step, items.length) / items.length * 100
    const y = 26 - (total ? value / total * 24 : 0)
    return i ? 'H' + x + 'V' + y : 'M0 ' + y
  }).join('')
}
