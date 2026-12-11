import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MODEL_TONES, HARNESS_TONES, entityKey, hashSlot, buildEntityTones, toneOf, toneVar } from './entityColor'
import { ratio, hsl, de00, sim, DEU, PRO } from '../../test/color-math'

// invented library: names and counts are made up for the test
const LIB = [
  { name: 'zeta_set', models: ['acme/alpha-1', 'acme/beta-2'], harnesses: ['plain', 'plain+guard', 'lean', 'wide', 'slow', 'fast', 'brief', 'loud', 'quiet'] },
  { name: 'eta_set', models: ['acme/alpha-1', 'other/gamma-3', 'other/delta-4', 'acme/beta-2'], harnesses: ['plain', 'lean', 'odd', 'even'] },
  { name: 'theta_set', models: ['gamma-3'], harnesses: ['plain'] },
]

describe('entity colours: one tone per model and one per harness', () => {
  it('a name always hashes to the same slot, inside the palette', () => {
    for (const n of ['plain', 'acme/alpha-1', '', 'x'.repeat(200)]) {
      const a = hashSlot(n, HARNESS_TONES)
      expect(a).toBe(hashSlot(n, HARNESS_TONES))
      expect(a).toBeGreaterThanOrEqual(1)
      expect(a).toBeLessThanOrEqual(HARNESS_TONES)
    }
    expect(MODEL_TONES).toBe(12)
    expect(HARNESS_TONES).toBe(9)
  })
  it('a model is the same model with or without its provider, whatever its case', () => {
    expect(entityKey('model', 'acme/alpha-1')).toBe(entityKey('model', 'alpha-1'))
    expect(entityKey('model', 'ACME/Alpha-1')).toBe(entityKey('model', 'alpha-1'))
    // a harness is its whole name: the +guard twin is another harness
    expect(entityKey('harness', 'plain+guard')).not.toBe(entityKey('harness', 'plain'))
  })
  it('no two models, and no two harnesses, of one dataset share a tone', () => {
    const tones = buildEntityTones(LIB)
    for (const row of LIB) {
      const m = row.models.map((x) => toneOf(tones, 'model', x))
      const h = row.harnesses.map((x) => toneOf(tones, 'harness', x))
      expect(new Set(m).size, row.name).toBe(m.length)
      expect(new Set(h).size, row.name).toBe(h.length)
    }
  })
  it('is deterministic: the order of the library does not change a tone', () => {
    const a = buildEntityTones(LIB)
    const b = buildEntityTones([...LIB].reverse().map((r) => ({ ...r, models: [...r.models].reverse(), harnesses: [...r.harnesses].reverse() })))
    for (const row of LIB) {
      for (const x of row.models) expect(toneOf(b, 'model', x)).toBe(toneOf(a, 'model', x))
      for (const x of row.harnesses) expect(toneOf(b, 'harness', x)).toBe(toneOf(a, 'harness', x))
    }
  })
  it('the same model name in two datasets gets one tone; the provider prefix does not split it', () => {
    const t = buildEntityTones(LIB)
    expect(toneOf(t, 'model', 'other/gamma-3')).toBe(toneOf(t, 'model', 'gamma-3'))
  })
  it('a name the library does not hold still gets its own fixed tone (its hash slot)', () => {
    const t = buildEntityTones(LIB)
    expect(toneOf(t, 'harness', 'not-in-library')).toBe(hashSlot(entityKey('harness', 'not-in-library'), HARNESS_TONES))
    expect(toneOf(null, 'model', 'acme/alpha-1')).toBe(hashSlot(entityKey('model', 'alpha-1'), MODEL_TONES))
  })
  it('names a token, never a colour', () => {
    expect(toneVar('model', 3)).toBe('var(--rig-em-3)')
    expect(toneVar('harness', 9)).toBe('var(--rig-eh-9)')
  })
  it('every tone is defined once in rig.css from an existing chart token, so each theme draws its own', () => {
    const css = readFileSync(fileURLToPath(new URL('./rig.css', import.meta.url)), 'utf8')
    for (const [p, n] of [['em', MODEL_TONES], ['eh', HARNESS_TONES]]) {
      for (let i = 1; i <= n; i++) {
        const m = css.match(new RegExp(`--rig-${p}-${i}:var\\((--rig-[a-z0-9-]+)\\)`))
        expect(m, `--rig-${p}-${i}`).toBeTruthy()
        // the token it reads is one the four themes all define
        for (const theme of ['l', 'd', 'hc', 'hcl']) {
          const idx = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')
          expect(idx.includes(`${m[1]}-${theme}:`), `${m[1]}-${theme}`).toBe(true)
        }
      }
    }
  })
})

/* The model palette (index.css --rig-m1..m12, one per entityColor slot): blue, teal, magenta, ochre and violet first,
   then seven more. */
describe('the model palette', () => {
  const idx = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')
  const tok = (name) => (idx.match(new RegExp(`--rig-${name}:\\s*(#[0-9a-fA-F]{6})`)) || [])[1]
  const tones = (t) => Array.from({ length: MODEL_TONES }, (_, i) => tok(`m${i + 1}-${t}`))
  it('holds ten or more tones, in every theme, and each em slot draws one', () => {
    expect(MODEL_TONES).toBeGreaterThanOrEqual(10)
    for (const t of ['l', 'd', 'hc', 'hcl']) for (const [i, h] of tones(t).entries()) expect(h, `m${i + 1}-${t}`).toMatch(/^#[0-9a-fA-F]{6}$/)
    const css = readFileSync(fileURLToPath(new URL('./rig.css', import.meta.url)), 'utf8')
    for (let i = 1; i <= MODEL_TONES; i++) expect(css).toContain(`--rig-em-${i}:var(--rig-m${i});`)
  })
  it('every tone is a visible mark (3:1) on the paper and the board of its theme, and none is green, the colour of passed', () => {
    for (const t of ['l', 'd', 'hc', 'hcl']) for (const [i, h] of tones(t).entries()) {
      for (const g of ['panel', 'bg']) expect(ratio(h, tok(`${g}-${t}`)), `m${i + 1} on ${g} (${t})`).toBeGreaterThanOrEqual(3)
      const c = hsl(h)
      expect(c.s > 0.15 && c.h >= 75 && c.h <= 165, `m${i + 1}-${t} ${h} is green`).toBe(false)
    }
  })
  it('on Paper and Graphite every pair is 12 ΔE00 apart, and 5.5 under deuteranopia and protanopia', () => {
    for (const t of ['l', 'd']) {
      const p = tones(t)
      for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) {
        expect(de00(p[i], p[j]), `m${i + 1}/m${j + 1} (${t})`).toBeGreaterThanOrEqual(12)
        for (const [n, M] of [['deuteranopia', DEU], ['protanopia', PRO]]) expect(de00(sim(p[i], M), sim(p[j], M)), `m${i + 1}/m${j + 1} under ${n} (${t})`).toBeGreaterThanOrEqual(5.5)
      }
    }
  })
  it('no model tone and no phase colour is purple, violet or indigo, in any theme', () => {
    const purple = (h) => { const c = hsl(h); return c.s > 0.12 && c.h >= 226 && c.h <= 322 }
    for (const t of ['l', 'd', 'hc', 'hcl']) {
      for (const [i, h] of tones(t).entries()) expect(purple(h), `m${i + 1}-${t} ${h}`).toBe(false)
      for (const n of ['explore', 'reproduce', 'edit', 'test', 'lookup', 'env', 'submit', 'other']) expect(purple(tok(`ph-${n}-${t}`)), `ph-${n}-${t}`).toBe(false)
    }
  })
  it('no tone reads as a verdict: each is 18 ΔE00 from fail and 12 from pass', () => {
    for (const t of ['l', 'd']) for (const [i, h] of tones(t).entries()) {
      expect(de00(h, tok(`red-${t}`)), `m${i + 1} vs fail (${t})`).toBeGreaterThanOrEqual(18)
      expect(de00(h, tok(`sky-${t}`)), `m${i + 1} vs pass (${t})`).toBeGreaterThanOrEqual(12)
    }
  })
  it('starts with the deep blue, teal, magenta and ochre of the Pinboard palette', () => {
    expect(tones('l').slice(0, 4)).toEqual(['#2463d1', '#0b7c88', '#b4307f', '#9a5b00'])
  })
})

/* A harness is a shape (entity.css), so two harnesses in one legend differ by mark as well as tone; a model is a
   filled dot ringed in its own tone. */
describe('the entity marks', () => {
  const css = readFileSync(fileURLToPath(new URL('./entity.css', import.meta.url)), 'utf8')
  it('each harness slot has a shape of its own, painted in its tone through a mask', () => {
    const shapes = []
    for (let i = 1; i <= HARNESS_TONES; i++) {
      const m = css.match(new RegExp(`\\.rig \\.rg-ent\\.h\\[data-tone="eh-${i}"\\]\\{--rig-hshape:(url\\("data:image/svg\\+xml,[^"]+"\\))\\}`))
      expect(m, `eh-${i}`).toBeTruthy()
      shapes.push(m[1])
    }
    expect(new Set(shapes).size).toBe(HARNESS_TONES)
    const h = (css.match(/\.rig \.rg-ent\.h\{([^}]*)\}/) || [])[1] || ''
    expect(h).toContain('background:var(--rig-ent)')
    expect(h).toMatch(/(^|;)mask:var\(--rig-hshape\) center\/contain no-repeat/)
    expect(h).toMatch(/-webkit-mask:var\(--rig-hshape\) center\/contain no-repeat/)
  })
  it('a model is a filled dot with a paper gap and a ring in its tone', () => {
    const m = (css.match(/\.rig \.rg-ent\{([^}]*)\}/) || [])[1] || ''
    expect(m).toContain('background:var(--rig-ent)')
    expect(m).toContain('box-shadow:0 0 0 1.5px var(--rig-panel),0 0 0 2.5px var(--rig-ent)')
  })
})

