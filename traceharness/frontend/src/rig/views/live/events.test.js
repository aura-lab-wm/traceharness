import { describe, expect, it } from 'vitest'
import { append, MAX_EVENTS, series, snapshot } from './events'

describe('live event index', () => {
  it('orders late arrivals and duplicates without mutating a paused snapshot or counting metadata twice', () => {
    const first = { seq: 1, kind: 'usage', detail: { input_tokens: 12 } }
    const next = { seq: 2, kind: 'shell' }
    const third = { seq: 3, kind: 'usage', detail: { output_tokens: 4 } }
    const before = snapshot({ events: [third, first, first], input_tokens: 12, output_tokens: 4 })
    expect(before.last).toBe(1)
    const after = append(before, [third, next, next])
    expect(after.row).toMatchObject({ input_tokens: 12, output_tokens: 4, tool_calls: 1, event_count: 3 })
    expect(after.items.map(i => i.tokens)).toEqual([12, 12, 16])
    expect(after.items.map(i => i.event.seq)).toEqual([1, 2, 3])
    expect(before.items.map(i => i.event.seq)).toEqual([1, 3])
    expect(after.last).toBe(3)
    expect(append(after, [first, third])).toBe(after)
    expect(series(after.items, 'tokens')).toContain('V8')
    expect(series(after.items, 'cost')).toBeNull()
  })

  it('bounds sequence space and plot work while retaining valid history', () => {
    const events = Array.from({ length: MAX_EVENTS + 2 }, (_, seq) => ({ seq, kind: 'usage', detail: { cost_usd: 0.01 } }))
    const { items, last } = snapshot({ events })
    expect(last).toBe(MAX_EVENTS)
    expect(items).toHaveLength(MAX_EVENTS)
    expect(series(items, 'cost').match(/H/g)).toHaveLength(80)
    expect(items[0].event.seq).toBe(1)
  })

  it('normalizes malformed events and counters before rendering, aggregation and search', () => {
    expect(snapshot({ events: null }).items).toEqual([])
    const state = snapshot({ cost_usd: 'bad', events: [null, {}, { seq: -1 }, { seq: 1, kind: '__proto__', detail: null },
      { seq: 2, kind: 'usage', ts: {}, detail: { output_tokens: {}, input_tokens: 'not recorded', path: { value: 2 } } }] })
    expect(state.items.map(i => i.label)).toEqual(['Event', 'Usage'])
    expect(state.items[1].event.ts).toBe('')
    expect(state.items[1].event.detail.path).toBeUndefined()
    expect(append(state, [{ seq: 3, kind: 'usage', detail: { cost_usd: 0.5 } }]).row.cost_usd).toBe(0.5)
  })
})
