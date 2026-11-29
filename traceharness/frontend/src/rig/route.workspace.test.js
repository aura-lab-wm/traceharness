import { describe, it, expect } from 'vitest'
import { parseHash, toHash, DEFAULT_STATE, WS_ID } from './route'

describe('the workspace in focus (w=)', () => {
  it('is read from and written to the query, after the other arguments', () => {
    const s = parseHash('#/rig/ws:w-0123456789ab+field:study_v04?c=study_v04:m:h&w=w-0123456789ab')
    expect(s.w).toBe('w-0123456789ab')
    expect(s.panes[0].tabs).toEqual(['ws:w-0123456789ab', 'field:study_v04'])
    expect(toHash(s)).toBe('#/rig/ws:w-0123456789ab+field:study_v04?c=study_v04:m:h&w=w-0123456789ab')
  })
  it('round-trips with every other field', () => {
    const s = { ...DEFAULT_STATE, panes: [{ tabs: ['home', 'ds:a'], active: 1 }], dock: 'case', oracle: 'visible', sel: 'cell:m:h', w: 'w-aaaaaaaaaaaa' }
    expect(parseHash(toHash(s))).toEqual(s)
  })
  it('an old hash without w parses and writes exactly as before', () => {
    for (const h of ['#/rig/home', '#/rig/ds:x:m:h?o=visible&c=x:m:h', '#/rig/home+!ds:a|run:abc?f=1&o=visible']) {
      const s = parseHash(h)
      expect(s.w).toBe(null)
      expect(toHash(s)).toBe(h)
    }
  })
  it('a malformed id is dropped, never followed', () => {
    for (const bad of ['w-XYZ', 'w-0123', '../w-0123456789ab', 'w-0123456789ab%2F', 'w-0123456789abc']) {
      expect(parseHash('#/rig/home?w=' + bad).w).toBe(null)
    }
    expect(WS_ID.test('w-0123456789ab')).toBe(true)
  })
})
