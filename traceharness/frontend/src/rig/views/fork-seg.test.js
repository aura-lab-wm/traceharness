import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* Fork › Change: four long options. Two by two when the strip is narrow, but the width asked was the fork panel's,
   not the strip's: beside the step list at 1024 the strip was 448 px for 486 px of options, and "inject a new step"
   scrolled out of sight with no scrollbar. The strip is its own container, and wraps before it would scroll. */
const css = readFileSync(join(__dirname, 'trajectory.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

describe('the fork change strip', () => {
  it('measures itself for the two-by-two layout', () => {
    const rule = (css.match(/\.rg-traj-forkseg\{([^}]*)\}/) || [])[1] || ''
    expect(rule).toMatch(/container-type:inline-size/)
  })
  it('wraps instead of hiding options off to the side', () => {
    const rule = (css.match(/\.rg-traj-forkseg>\.rg-seg\{flex-wrap:wrap;overflow-x:visible\}/) || [])[0]
    expect(rule).toBeTruthy()
  })
})
