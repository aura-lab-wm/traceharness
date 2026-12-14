// @vitest-environment jsdom
// Laptop and tablet widths: the top bar keeps the words of its places (only search, Tour and Settings become icons
// under 1280 and 1024 px, with their names kept), and nothing in it is cut short with an ellipsis.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { renderRig, resetRig } from '../../test/rig-testing'

const css = readFileSync(join(__dirname, 'topbar.css'), 'utf8')
afterEach(() => resetRig())

describe('the top bar names every place', () => {
  it('never hides the words of a place, and never cuts them', () => {
    expect(css).not.toMatch(/\.rg-top-it[^{]*\{[^}]*display:none/)
    expect(css).toMatch(/\.rig \.rg-top-it\{[^}]*white-space:nowrap/)
    expect(css).not.toMatch(/\.rg-top[^{]*\{[^}]*text-overflow:ellipsis/)
  })
  it('below 1440 px the search field is its magnifier alone, so the places never run into the machine picker', () => {
    const block = (css.match(/@media \(max-width:1439px\)\{([\s\S]*?)\n\}/) || [])[1] || ''
    expect(block).toMatch(/\.rig \.rg-top \.rg-cmd\{width:var\(--rig-h-ctl\)/)
    expect(block).toMatch(/\.rig \.rg-top \.rg-cmd-ph,\.rig \.rg-top \.rg-cmd-k\{display:none\}/)
  })
  it('an icon that stands for a word keeps the word as its name', () => {
    renderRig('#/rig/ds:mini')
    const set = document.querySelector('.rg-top-set')
    expect(set.getAttribute('aria-label')).toBe('Settings')
    expect(set.querySelector('.rg-top-lbl').textContent).toBe('Settings')
    expect(document.querySelector('.rg-top [data-el="tour-this-page"]').getAttribute('aria-label')).toBe('Tour this page')
    expect(document.querySelector('.rg-top [data-tour="palette"]').getAttribute('aria-label')).toBe('Open command palette')
  })
  it('draws the places with their words (jsdom is 1024 px wide)', () => {
    renderRig('#/rig/ds:mini')
    const words = [...document.querySelectorAll('.rg-top-nav .rg-nav-it')].map((e) => e.textContent)
    expect(words).toEqual(['My Workspaces', 'New workspace', 'Harnesses', 'Machines', 'My sessions', 'Learn'])
  })
})
