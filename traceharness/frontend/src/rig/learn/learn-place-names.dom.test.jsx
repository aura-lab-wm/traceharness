// @vitest-environment jsdom
/* Learn's links to the places where data comes in say those places by the names the console shows now: New workspace
   and its doors, not the Add data tabs they replaced. The links themselves keep opening the right door. */
import { afterEach, describe, expect, it } from 'vitest'
import { renderRig, resetRig } from '../../../test/rig-testing'
import { linkLabel } from './routes'
import { buildGlossary } from './glossary'
import { ARTICLES } from './articles'

afterEach(() => resetRig())
const OLD = /Add data|Public sample|Results on disk|Import files|Session capture/
// a glossary word (the term Session capture) is a word, not a place: only links that open a page count
const links = () => [...document.querySelectorAll('#rig-doc-main a, #rig-doc-main button')].filter((b) => !b.closest('[data-el~="term"], .rg-term, [data-el="learn-terms"]'))

describe('Learn says where data comes in by its current names', () => {
  it('the Learn home sends a missing dataset to New workspace › Import a dataset', () => {
    renderRig('#/rig/guide:learn')
    const link = links().find((b) => /Import a dataset/.test(b.textContent))
    expect(link.textContent).toBe('New workspace › Import a dataset')
    expect(links().filter((b) => OLD.test(b.textContent)).map((b) => b.textContent)).toEqual([])
  })
  it('an article on a dataset that is not here says the same, and its See also names the doors', () => {
    renderRig('#/rig/guide:where-runs-come-from')
    const note = document.querySelector('[data-el="learn-missing"]')
    expect(note.textContent).toContain('New workspace › Import a dataset')
    expect(note.textContent).not.toMatch(OLD)
    const also = document.querySelector('[data-el="learn-see-also"]')
    expect(also.textContent).not.toMatch(OLD)
    expect(links().filter((b) => OLD.test(b.textContent)).map((b) => b.textContent)).toEqual([])
  })
  it('a step that opens an old Add data address is labelled with the door it opens now', () => {
    expect(linkLabel('sources')).toBe('Open Import a file or folder')
    expect(linkLabel('sources:import')).toBe('Open Import a file or folder')
    expect(linkLabel('sources:sample')).toBe('Open Import from Hugging Face')
    expect(linkLabel('sources:capture')).toBe('Open Record a new session')
    expect(linkLabel('capture')).toBe('Open Record a new session')
    expect(linkLabel('sources:disk')).toBe('Open Load existing data')
  })
  it('the glossary says where Session capture is now', () => {
    const e = buildGlossary(ARTICLES).find((x) => x.term === 'Session capture')
    expect(e.meaning).toContain('New workspace › Record a new session')
    expect(e.meaning).not.toContain('Add data')
  })
})
