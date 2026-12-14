/* Text size (Settings › Appearance): every font, line height and control height the page uses, times the reader's
   choice; 100% leaves the page's own values. */
import { describe, expect, it } from 'vitest'
import { TEXT_SIZES, scaledTokens } from './textSize'

const BASE = { '--rig-fs-sm': '15px', '--rig-fs-2xs': '13px', '--rig-lead-md': '20px', '--rig-h-ctl': '32px', '--rig-h-row': ' 40px ', '--rig-fs-title': '' }
const read = (name) => BASE[name] ?? ''

describe('text size', () => {
  it('offers 90% to 150%', () => {
    expect(TEXT_SIZES).toEqual([90, 100, 110, 125, 150])
  })
  it('scales every size the page uses and leaves out what it does not set', () => {
    const out = scaledTokens(read, 125)
    expect(out['--rig-fs-sm']).toBe('18.75px')
    expect(out['--rig-fs-2xs']).toBe('16.25px')
    expect(out['--rig-lead-md']).toBe('25px')
    expect(out['--rig-h-ctl']).toBe('40px')
    expect(out['--rig-h-row']).toBe('50px')
    expect('--rig-fs-title' in out).toBe(false)
  })
  it('100% changes nothing, and a smaller size never takes text under the 11 px floor', () => {
    expect(scaledTokens(read, 100)).toEqual({})
    expect(scaledTokens((n) => (n === '--rig-fs-2xs' ? '12px' : ''), 90)['--rig-fs-2xs']).toBe('11px')
  })
})
