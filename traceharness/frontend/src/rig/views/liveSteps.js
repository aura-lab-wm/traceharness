/* Rig · views/liveSteps.js — a live session's events as STEPS, the way a recorded run is read.

   A step is one model call: what it was given (the ask), what the model said, the tools it called,
   and the tokens and time of that call. A tool's result arrives with the next call, so it is moved
   up to sit under the call that made it.

   Where a step ends depends on what the source records: a source that times each model call sends a
   `timing` event per call; a session read from a file has a `usage` event per reply; one with neither (Cursor) starts
   a step at each assistant turn. Pure: no React, no DOM. */

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const CALLS = ['shell', 'file_change', 'tool_call']
const isSystem = (e) => e.kind === 'note' && String(e.summary || '').startsWith('System prompt')

function blank(n) {
  return { n, asked: [], says: [], calls: [], notes: [], error: null, in: null, out: null, cacheRead: null, cacheWrite: null, ms: null, firstMs: null, model: null, ts: null, done: false }
}
const empty = (s) => !s.asked.length && !s.says.length && !s.calls.length && !s.notes.length && !s.error && s.out == null && s.ms == null

/** { system: [the system prompt notes], steps: [{ n, asked, says, calls: [{ ev, result }], notes, error,
 *    in, out, cacheRead, cacheWrite, ms, firstMs, model, ts, done }] } in event order. */
export function liveSteps(events) {
  const list = (Array.isArray(events) ? events : []).filter(isObj).map((e) => ({ ...e, detail: isObj(e.detail) ? e.detail : {} }))
  const closer = list.some((e) => e.kind === 'timing') ? 'timing' : list.some((e) => e.kind === 'usage') ? 'usage' : null
  const system = []
  const steps = []
  let cur = blank(1)
  const close = () => { cur.done = true; steps.push(cur); cur = blank(steps.length + 1) }
  for (const e of list) {
    if (isSystem(e)) { system.push(e); continue }
    const d = e.detail
    if (!closer && e.kind === 'turn' && d.role === 'assistant' && (cur.says.length || cur.calls.length)) close()
    cur.ts = cur.ts || e.ts || e.at || null
    if (e.kind === 'turn') (d.role === 'assistant' ? cur.says : cur.asked).push(e)
    else if (e.kind === 'tool_result') cur.asked.push(e)
    else if (CALLS.includes(e.kind)) cur.calls.push({ ev: e, result: null })
    else if (e.kind === 'status' && num(d.http_status) != null) cur.error = e
    else if (e.kind === 'usage') {
      cur.in = num(d.input_tokens); cur.out = num(d.output_tokens)
      cur.cacheRead = num(d.cache_read_tokens); cur.cacheWrite = num(d.cache_write_tokens)
      cur.model = typeof d.model === 'string' ? d.model : cur.model
    } else if (e.kind === 'timing') {
      cur.ms = num(d.ms); cur.firstMs = num(d.first_byte_ms)
      cur.model = cur.model || (typeof d.model === 'string' ? d.model : null)
    } else cur.notes.push(e)
    if (closer && e.kind === closer) close()
  }
  if (!empty(cur)) steps.push(cur)
  // a result is said with the next call: put it under the call it answers
  for (let i = 1; i < steps.length; i += 1) {
    const waiting = steps[i - 1].calls.filter((c) => !c.result)
    const kept = []
    for (const e of steps[i].asked) {
      if (e.kind === 'tool_result' && waiting.length) waiting.shift().result = e
      else kept.push(e)
    }
    steps[i].asked = kept
  }
  return { system, steps }
}

/** What the steps measured, added up; null where no step measured it. */
export function sessionFacts(steps) {
  const sum = (key) => {
    const vals = steps.map((s) => s[key]).filter((v) => v != null)
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null
  }
  return { steps: steps.length, ms: sum('ms'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite') }
}

/** A session's title without the instructions an agent puts ahead of the first prompt (whole blocks, or a block cut
 *  short by the title's length); empty where nothing else was kept. */
export function sessionTitle(title) {
  const t = String(title || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/<system-reminder>[\s\S]*$/, '')
  return t.trim()
}

