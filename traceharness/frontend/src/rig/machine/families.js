/* Rig · machine/families.js — llmfit's picks as one row per model family, its sizes the choices in that row.

   A family is a maker's model with its size and its build words taken off the name: Qwen/Qwen2.5-Coder-7B-Instruct
   and Qwen/Qwen2.5-Coder-14B are Qwen2.5-Coder. What changes how a model behaves stays in the name (Thinking,
   Coder, Next, Vision). One size can come twice (a base and an Instruct build): an agent needs the Instruct one.
   byMaker puts each maker's families together: the maker is read from the account that publishes the model first
   (codellama is Meta's; DeepSeek-R1-Qwen3 is DeepSeek's), then from its name (a remix goes with what it remixes).
   Pure: no React, no DOM. */
import { BRANDS, brandOf } from '../brand/brands'

// a size is a token of its own: 7B, 14b, 1M, E4B, and the active part of a mixture (30B-A3B) goes with it
const SIZE = /(^|[-_.])(e?\d+(?:\.\d+)?[bm])(?:-a\d+(?:\.\d+)?b)?(?=$|[-_.])/i
const SIZES = new RegExp(SIZE.source, 'gi')
// build words at the end of a name: they say how the file was made, not what the model is; a release date (2503)
// at the end goes with them. Instruct, it and chat go wherever they sit (Mistral-7B-Instruct-v0.3)
const BUILD = /[-_.](instruct|it|chat|base|hf|gguf|awq|gptq|fp8|int4|int8|bnb-4bit|\d{4})$/i
const TUNED_WORD = /[-_.](instruct|it|chat)(?=$|[-_.])/gi
const TUNED = /instruct|(^|[-_.])it($|[-_.])|chat/i

export function familyOf(name) {
  const [maker, ...rest] = String(name || '').split('/')
  let label = rest.length ? rest.join('/') : maker
  label = label.replace(SIZES, '').replace(TUNED_WORD, '')
  for (let i = 0; i < 4 && BUILD.test(label); i++) label = label.replace(BUILD, '')
  label = label.replace(/^[-_.]+|[-_.]+$/g, '') || (rest.length ? rest.join('/') : maker)
  return { key: `${(rest.length ? maker : '').toLowerCase()}/${label.toLowerCase()}`, label, maker: rest.length ? maker : '' }
}

function billions(params) {
  const m = /^(\d+(?:\.\d+)?)\s*([bm])$/i.exec(String(params || '').trim())
  if (!m) return null
  return m[2].toLowerCase() === 'm' ? Number(m[1]) / 1000 : Number(m[1])
}

/** { label, billions }: the size as the name says it, else from the parameter count. */
export function sizeOf(p) {
  const b = billions(p.params)
  const m = SIZE.exec(String(p.name || '').split('/').slice(1).join('/') || p.name || '')
  if (m) {
    const token = m[2]
    const label = /m$/i.test(token) ? `${Number(token.slice(0, -1)) / 1000}B`.replace(/^0\./, '0.') : token.toUpperCase()
    return { label, billions: b ?? billions(token) }
  }
  return { label: b == null ? '?' : `${b}B`, billions: b }
}

/** [{ key, label, maker, sizes: [{ label, billions, pick }] smallest first, chosen: the name picked by default }]
 *  in the order llmfit ranked each family's first model. */
export function groupPicks(picks) {
  const rows = new Map()
  const list = Array.isArray(picks) ? picks : []
  list.forEach((p, rank) => {
    if (!p || typeof p.name !== 'string') return
    const f = familyOf(p.name)
    if (!rows.has(f.key)) rows.set(f.key, { ...f, bySize: new Map() })
    const s = sizeOf(p)
    const was = rows.get(f.key).bySize.get(s.label)
    // the first one llmfit ranked, unless a later one of the same size is the build an agent needs
    if (!was || (!TUNED.test(was.pick.name.split('/').pop()) && TUNED.test(p.name.split('/').pop()))) rows.get(f.key).bySize.set(s.label, { ...s, pick: p, rank })
  })
  return [...rows.values()].map(({ bySize, ...f }) => {
    const sizes = [...bySize.values()].sort((a, b) => (a.billions ?? Infinity) - (b.billions ?? Infinity))
    // llmfit's ranking weighs quality, speed and fit: its best that fits now, not the largest (a 480B squeezed
    // onto one GPU fits, and is a poor first choice)
    const fits = sizes.filter((s) => s.pick.now).sort((a, b) => a.rank - b.rank)
    const chosen = (fits.length ? fits[0] : sizes[0]).pick.name
    return { ...f, sizes: sizes.map(({ rank: _rank, ...x }) => x), chosen }
  })
}

// accounts on Hugging Face whose models are a brand's, whatever their names say
const ORG_BRAND = {
  qwen: 'qwen', 'meta-llama': 'meta', codellama: 'meta', facebook: 'meta', 'deepseek-ai': 'deepseek', mistralai: 'mistral',
  google: 'google', huggingfacetb: 'huggingface', moonshotai: 'kimi', minimaxai: 'minimax', openai: 'openai', 'xai-org': 'grok',
}
// makers with no logo here, by the name they go by
const ORG_NAME = {
  nvidia: 'NVIDIA', microsoft: 'Microsoft', 'ibm-granite': 'IBM Granite', allenai: 'Ai2',
  'zai-org': 'Z.ai', bigcode: 'BigCode', tiiuae: 'TII', '01-ai': '01.AI', baidu: 'Baidu', tencent: 'Tencent',
  internlm: 'InternLM', openbmb: 'OpenBMB', 'stepfun-ai': 'StepFun', xiaomimimo: 'Xiaomi MiMo', ai21labs: 'AI21',
  cohereforai: 'Cohere',
}

/** { key, label, brand }: who makes a model, for grouping and the group's logo. */
export function makerOf(name) {
  const text = String(name || '')
  const org = text.includes('/') ? text.split('/')[0] : ''
  const low = org.toLowerCase()
  // a known account decides (NVIDIA's Llama-3.1-Nemotron is NVIDIA's); only an unknown one goes by the name
  const brand = ORG_BRAND[low] || (ORG_NAME[low] ? null : brandOf('model', text))
  if (brand && BRANDS[brand]) return { key: `b:${brand}`, label: BRANDS[brand].label, brand }
  return { key: `o:${low}`, label: ORG_NAME[low] || org || text, brand: null }
}

/** [{ key, label, brand, rows }]: each maker's rows together, makers in the order of their first (best) row. */
export function byMaker(rows) {
  const groups = new Map()
  for (const r of Array.isArray(rows) ? rows : []) {
    const m = makerOf(r.sizes && r.sizes[0] ? r.sizes[0].pick.name : `${r.maker}/${r.label}`)
    if (!groups.has(m.key)) groups.set(m.key, { ...m, rows: [] })
    groups.get(m.key).rows.push(r)
  }
  return [...groups.values()]
}
