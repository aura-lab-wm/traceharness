import { describe, expect, it } from 'vitest'
import { readingMs } from './tourPlay'
import { TOUR_STEPS } from './Tour'

const ctx = { dir: 'mini', run: 'r-1', model: 'acme/alpha-1', harness: 'baseline' }

describe('reading time', () => {
  it('a step stays up 5 s plus 250 ms a word, at most 30 s', () => {
    expect(readingMs('')).toBe(5000)
    expect(readingMs('one two three four')).toBe(6000)
    expect(readingMs(Array(200).fill('w').join(' '))).toBe(30000)
  })
  it('the general tour takes 90 to 150 seconds to read', () => {
    const total = TOUR_STEPS.reduce((ms, s) => ms + readingMs(`${s.title} ${s.body(ctx)}`), 0)
    expect(total).toBeGreaterThanOrEqual(90000)
    expect(total).toBeLessThanOrEqual(150000)
  })
})
