import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* Settings › Appearance on a phone: the theme choices are wider than the row, and a segmented control scrolls sideways
   with its scrollbar hidden, so "High contrast · light" sat off screen with nothing saying so. In a settings row the
   choices wrap instead. */
const css = readFileSync(join(__dirname, 'workspace.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

describe('a settings row', () => {
  it('wraps its segmented choices instead of hiding some of them off to the side', () => {
    const rule = (css.match(/\.rg-ws-prow \.rg-seg\{([^}]*)\}/) || [])[1] || ''
    expect(rule).toMatch(/flex-wrap:wrap/)
    expect(rule).toMatch(/overflow-x:visible/)
  })
})
