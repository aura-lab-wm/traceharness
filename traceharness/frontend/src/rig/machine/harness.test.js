// @vitest-environment jsdom
/* The machine page's harness list: the catalog's loops (presets that compile to the same loop shown once) and the
   copies you edited or imported, kept in this browser. */
import { afterEach, describe, expect, it } from 'vitest'
import { COPIES_KEY, COPIES_MAX, loadCopies, loops, saveCopy } from './harness'

afterEach(() => localStorage.clear())
const B = [{ type: 'prompt', text: 'x' }]

describe('copies', () => {
  it('keeps the newest twelve, newest first, and a name saved again replaces the old one', () => {
    for (let i = 0; i < COPIES_MAX + 1; i++) saveCopy(`copy ${i}`, B, 'codex')
    let c = loadCopies()
    expect(c).toHaveLength(COPIES_MAX)
    expect(c[0].name).toBe('copy 12')
    expect(c.map((x) => x.name)).not.toContain('copy 0')
    saveCopy('copy 5', [...B, { type: 'stop', max_steps: 9 }], 'aider')
    c = loadCopies()
    expect(c[0]).toMatchObject({ name: 'copy 5', preset_id: 'aider' })
    expect(c.filter((x) => x.name === 'copy 5')).toHaveLength(1)
  })

  it('reads nothing it cannot use', () => {
    localStorage.setItem(COPIES_KEY, JSON.stringify([{ name: 'ok', blocks: B }, { name: 3 }, 'x', null]))
    expect(loadCopies().map((c) => c.name)).toEqual(['ok'])
    localStorage.setItem(COPIES_KEY, '{not json')
    expect(loadCopies()).toEqual([])
  })
})

describe('loops', () => {
  it('shows presets with the same loop once, named together, in catalog order', () => {
    const cat = [['claude_code', 'Claude Code', 'h1'], ['codex', 'Codex', 'h2'], ['agy', 'agy', 'h2'], ['openhands', 'OpenHands', 'h3'], ['cline', 'Cline', 'h2']]
      .map(([id, name, hash]) => ({ id, name, hash, blocks: B, summary: `${name} summary` }))
    const l = loops(cat)
    expect(l.map((x) => x.label)).toEqual(['Claude Code', 'Codex · agy · Cline', 'OpenHands'])
    expect(l[1]).toMatchObject({ preset_id: 'codex', key: 'h2' })
  })
})
