// @vitest-environment jsdom
/* Machines keeps its name (it covers this computer and any machine reached by SSH) and My sessions, once Live, is named
   for what it holds; a hover line on each says what it is for. */
import { afterEach, describe, expect, it } from 'vitest'
import { renderRig, resetRig } from '../../test/rig-testing'

afterEach(resetRig)
const hint = (el) => document.querySelector(`[data-el="topbar"] [data-el~="${el}"]`).getAttribute('data-hint')

describe('the top bar\'s hover lines', () => {
  it('Machines says you run open models there, on this computer or a machine reached by SSH', () => {
    renderRig('#/rig/workspaces')
    expect(hint('nav-machines')).toBe('Run open models on this computer, or on a machine you reach by SSH')
  })
  it('My sessions says it is your coding-agent sessions, recorded as you work', () => {
    renderRig('#/rig/workspaces')
    expect(hint('nav-live')).toBe('Your coding-agent sessions (Claude Code, Codex and others), recorded as you work')
  })
  it('on its own page a place still says you are there', () => {
    renderRig('#/rig/live')
    expect(hint('nav-live')).toBe('My sessions · you are here')
  })
})
