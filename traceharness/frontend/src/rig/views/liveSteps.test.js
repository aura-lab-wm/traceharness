import { describe, expect, it } from 'vitest'
import { liveSteps, sessionFacts, sessionTitle } from './liveSteps'

let seq = 0
const ev = (kind, summary, detail = {}) => ({ seq: ++seq, kind, summary, detail, ts: '2026-09-10T10:00:00Z' })

/** Two model calls, each with its timing: a shell call, then the answer. */
function proxied() {
  seq = 0
  return [
    ev('note', 'System prompt (1,200 characters, 12 tools): You are a coding agent.', { chars: 1200, tools: 12 }),
    ev('turn', 'Count the lines in words.txt', { role: 'user' }),
    ev('turn', 'I will count them.', { role: 'assistant', model: 'model-a' }),
    ev('shell', 'Bash wc -l words.txt', { tool: 'Bash', command: 'wc -l words.txt' }),
    ev('usage', '2 in · 138 out', { input_tokens: 2, output_tokens: 138, cache_read_tokens: 0, cache_write_tokens: 900, model: 'model-a' }),
    ev('timing', 'Model call 1: model-a, 2.2 s', { ms: 2200, first_byte_ms: 1000, http_status: 200, streamed: true }),
    ev('tool_result', '3 words.txt', { tool_use_id: 't1' }),
    ev('turn', 'words.txt has 3 lines.', { role: 'assistant', model: 'model-a' }),
    ev('usage', '2 in · 27 out', { input_tokens: 2, output_tokens: 27, cache_read_tokens: 900, model: 'model-a' }),
    ev('timing', 'Model call 2: model-a, 0.7 s', { ms: 700, first_byte_ms: 600, http_status: 200, streamed: true }),
  ]
}

describe('liveSteps', () => {
  it('a session that times its model calls is one step per call, and a tool result sits under the call that made it', () => {
    const { system, steps } = liveSteps(proxied())
    expect(system.map((e) => e.detail.chars)).toEqual([1200])
    expect(steps.map((s) => s.n)).toEqual([1, 2])
    const [a, b] = steps
    expect(a.asked.map((e) => e.summary)).toEqual(['Count the lines in words.txt'])
    expect(a.says.map((e) => e.summary)).toEqual(['I will count them.'])
    expect(a.calls).toHaveLength(1)
    expect(a.calls[0].ev.detail.command).toBe('wc -l words.txt')
    expect(a.calls[0].result.summary).toBe('3 words.txt')
    expect([a.out, a.ms, a.firstMs, a.done]).toEqual([138, 2200, 1000, true])
    expect(b.asked).toEqual([])          // the result moved up to the call it answers
    expect(b.says.map((e) => e.summary)).toEqual(['words.txt has 3 lines.'])
    expect([b.calls.length, b.out, b.ms]).toEqual([0, 27, 700])
  })

  it('a call still waiting for its result has none, and the step being written is not done', () => {
    const { steps } = liveSteps(proxied().slice(0, 6).concat([ev('turn', 'Next I will', { role: 'assistant' })]))
    expect(steps[0].calls[0].result).toBeNull()
    expect(steps.map((s) => s.done)).toEqual([true, false])
  })

  it('a session read from a file has no timing: a step ends at its token count', () => {
    seq = 0
    const { steps } = liveSteps([
      ev('turn', 'Fix the slug', { role: 'user' }),
      ev('turn', 'Reading the file.', { role: 'assistant' }),
      ev('tool_call', 'Read src/slug.py', { tool: 'Read', path: 'src/slug.py' }),
      ev('usage', '10 in · 20 out', { input_tokens: 10, output_tokens: 20 }),
      ev('tool_result', 'def slugify', {}),
      ev('file_change', 'Edit src/slug.py', { tool: 'Edit', path: 'src/slug.py' }),
      ev('usage', '12 in · 30 out', { input_tokens: 12, output_tokens: 30 }),
    ])
    expect(steps.map((s) => [s.calls.map((c) => c.ev.kind).join(), s.out, s.ms])).toEqual([['tool_call', 20, null], ['file_change', 30, null]])
    expect(steps[0].calls[0].result.summary).toBe('def slugify')
  })

  it('with neither timing nor token counts, each assistant turn starts a step', () => {
    seq = 0
    const { steps } = liveSteps([
      ev('turn', 'Rename the flag', { role: 'user' }),
      ev('turn', 'Looking.', { role: 'assistant' }),
      ev('shell', 'Shell rg flag', { command: 'rg flag' }),
      ev('turn', 'Renamed.', { role: 'assistant' }),
    ])
    expect(steps.map((s) => s.says[0].summary)).toEqual(['Looking.', 'Renamed.'])
    expect(steps[0].asked[0].summary).toBe('Rename the flag')
    expect(steps[0].calls).toHaveLength(1)
  })

  it('a refused call is a step with its error, and more results than calls stay with the step that got them', () => {
    seq = 0
    const { steps } = liveSteps([
      ev('turn', 'Go', { role: 'user' }),
      ev('status', 'HTTP 429: rate_limit_error: slow down', { http_status: 429 }),
      ev('timing', 'Model call 1: model-a, 0.1 s', { ms: 100, http_status: 429 }),
      ev('tool_result', 'left over', {}),
      ev('turn', 'Done.', { role: 'assistant' }),
      ev('timing', 'Model call 2: model-a, 0.5 s', { ms: 500, http_status: 200 }),
    ])
    expect(steps[0].error.summary).toContain('429')
    expect(steps[1].asked.map((e) => e.summary)).toEqual(['left over'])
  })

  it('odd input gives no steps', () => {
    expect(liveSteps(null)).toEqual({ system: [], steps: [] })
    expect(liveSteps([null, 3, { kind: 'turn' }]).steps).toHaveLength(1)
  })
})

describe('sessionFacts', () => {
  it('adds up what the steps measured and leaves out what nothing measured', () => {
    const facts = sessionFacts(liveSteps(proxied()).steps)
    expect(facts).toEqual({ steps: 2, ms: 2900, cacheRead: 900, cacheWrite: 900 })
    seq = 0
    expect(sessionFacts(liveSteps([ev('turn', 'Hi', { role: 'assistant' })]).steps)).toEqual({ steps: 1, ms: null, cacheRead: null, cacheWrite: null })
  })
})

describe('sessionTitle', () => {
  it('drops the instructions an agent puts ahead of the first prompt', () => {
    expect(sessionTitle('<system-reminder>\nFollow the rules.\n</system-reminder>\n  Fix the slugify bug')).toBe('Fix the slugify bug')
    expect(sessionTitle('Fix the slugify bug')).toBe('Fix the slugify bug')
  })
  it('is empty where only instructions were kept, cut or whole', () => {
    expect(sessionTitle('<system-reminder> Codebase and user instructions are shown below. Be sure to…')).toBe('')
    expect(sessionTitle('<system-reminder>a</system-reminder>')).toBe('')
    expect(sessionTitle(null)).toBe('')
  })
})

