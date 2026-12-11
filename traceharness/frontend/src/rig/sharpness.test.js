// contrast floors that keep surfaces apart, edges visible, text dark and greys cool, in Paper (light) and
// Graphite (dark): ink on paper cards pinned to a grey-blue board
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const css = readFileSync(join(__dirname, '..', 'index.css'), 'utf8')
const tok = (name) => (css.match(new RegExp(`--rig-${name}:(#[0-9a-fA-F]{6})`)) || [])[1]
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const lum = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const x = lum(tok(a)), y = lum(tok(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const cast = (hex) => { const v = rgb(hex); return (Math.max(...v) - Math.min(...v)) / 255 }
/** hue in degrees, or null for a grey */
const hue = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => v / 255), mx = Math.max(r, g, b), d = mx - Math.min(r, g, b)
  if (!d) return null
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}
const GREYS = ['bg', 'panel', 'panel2', 'line', 'line2', 'text', 'dim', 'mute']

describe('Paper is crisp', () => {
  it('sets the cards apart from the board', () => expect(ratio('panel-l', 'bg-l')).toBeGreaterThanOrEqual(1.12))
  it('draws borders you can see', () => {
    expect(ratio('line-l', 'panel-l')).toBeGreaterThanOrEqual(1.5)
    expect(ratio('line2-l', 'panel-l')).toBeGreaterThanOrEqual(2.3)
  })
  it('keeps ink dark and secondary text readable', () => {
    expect(ratio('text-l', 'panel-l')).toBeGreaterThanOrEqual(15)
    expect(ratio('dim-l', 'panel-l')).toBeGreaterThanOrEqual(7)
    expect(ratio('mute-l', 'panel-l')).toBeGreaterThanOrEqual(5.5)
  })
})

describe('Graphite is crisp', () => {
  it('sets the cards apart from the board', () => expect(ratio('panel-d', 'bg-d')).toBeGreaterThanOrEqual(1.15))
  it('keeps text light and secondary text readable', () => {
    expect(ratio('text-d', 'panel-d')).toBeGreaterThanOrEqual(13)
    expect(ratio('mute-d', 'panel-d')).toBeGreaterThanOrEqual(5.5)
  })
})

describe('the greys are the board\'s cool blue-grey, never warm or olive', () => {
  for (const t of ['l', 'd']) {
    it(`${t === 'l' ? 'Paper' : 'Graphite'}`, () => {
      for (const n of GREYS) {
        const h = tok(`${n}-${t}`), c = cast(h), deg = hue(h)
        expect(c, `${n}-${t} is a grey`).toBeLessThanOrEqual(0.2)
        if (c > 0.01) expect(deg >= 190 && deg <= 235, `${n}-${t} hue ${deg}`).toBe(true)
      }
    })
  }
})

describe('one ink accent, one marker', () => {
  it('the accent (focus, switch, text selection) is the ink of each theme', () => {
    for (const t of ['l', 'd']) {
      expect(tok(`sel-${t}`)).toBe(tok(`text-${t}`))
      expect(ratio(`sel-t-${t}`, `panel-${t}`)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(`sel-${t}`, `sel-ink-${t}`)).toBeGreaterThanOrEqual(4.5)
    }
  })
  it('the marker is a blue of the Signal look on Paper and Graphite and the yellow #ffd23f in High contrast, ink on it at 7:1 or more', () => {
    expect(tok('mark-l')).toBe('#dfe9f9')
    expect(tok('mark-d')).toBe('#8fb4f2')
    for (const t of ['hc', 'hcl']) expect(tok(`mark-${t}`)).toBe('#ffd23f')
    for (const t of ['l', 'd', 'hc', 'hcl']) expect(ratio(`mark-ink-${t}`, `mark-${t}`), t).toBeGreaterThanOrEqual(7)
  })
  it('the primary action is the cobalt accent on Paper, white on it at 4.5:1 or more', () => {
    expect(tok('ser1-l')).toBe('#0b4fa8')
    expect(ratio('on-accent-l', 'ser1-l')).toBeGreaterThanOrEqual(4.5)
    const rig = readFileSync(join(__dirname, 'rig.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(rig).toContain('--rig-accent:var(--rig-ser1);')
    const pri = [...rig.matchAll(/(?:^|\n)\.rg-btn\.pri\{([^}]*)\}/g)].map((m) => m[1])
    expect(pri[pri.length - 1]).toContain('background:var(--rig-accent)')
    expect(pri[pri.length - 1]).toContain('color:var(--rig-on-accent)')
  })
})

/* WCAG 1.4.11: a field's edge is how you find it, so it reads at 3:1 against the paper and the board; it is a firm
   1.5 px line, ink when the pointer is on it */
describe('fields have edges you can find', () => {
  const rig = readFileSync(join(__dirname, 'rig.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  // the last rule for the selector that sets the property: what the field draws
  const last = (sel, prop) => { const all = [...rig.matchAll(new RegExp('(?:^|[}\\s])' + sel.replace(/[.,:()]/g, '\\$&') + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).filter((b) => new RegExp('(^|;)' + prop + ':').test(b)); return all.length ? all[all.length - 1] : '' }
  it('the field rule draws a 1.5 px edge in line3, and hover darkens it to ink', () => {
    expect(last('.rg-inp,.rg-selc', 'border')).toMatch(/border:1\.5px solid var\(--rig-line3\)/)
    expect(last('.rg-inp:hover,.rg-selc:hover', 'border-color')).toContain('border-color:var(--rig-text)')
  })
  it('line3 reaches 3:1 on the paper and the board, in Paper and Graphite', () => {
    for (const t of ['l', 'd']) for (const g of ['panel', 'bg', 'panel2']) expect(ratio(`line3-${t}`, `${g}-${t}`), `line3 on ${g} (${t})`).toBeGreaterThanOrEqual(3)
  })
})

describe('the app ground is the board', () => {
  const rig = readFileSync(join(__dirname, 'rig.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  it('the board colour with its dot grid behind the left list and the sheet; a plain ground in High contrast', () => {
    const shell = (rig.match(/\n\.rig\{--rig-card-shadow[\s\S]*?\n\}|\n\.rig\{[^}]*position:fixed;inset:0;[^}]*\}/) || [])[0] || ''
    expect(shell).toContain('background-color:var(--rig-board);background-image:radial-gradient(circle at 1px 1px,var(--rig-board-dot) 1px,transparent 1.6px);background-size:22px 22px')
    expect(rig).toContain('.rig:is([data-rig-theme="contrast"],[data-rig-theme="contrast-light"]){background-image:none}')
  })
  it('the sheet is paper pinned on it: a hairline and the card lift', () => {
    expect((rig.match(/\.rg-work\{([^}]*)\}/) || [])[1]).toMatch(/background:var\(--rig-panel\);border:1px solid var\(--rig-line\);border-radius:var\(--rig-r-panel\);box-shadow:var\(--rig-card-shadow\)/)
  })
})

