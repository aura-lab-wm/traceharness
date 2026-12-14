import { describe, expect, it } from 'vitest'
import { byMaker, familyOf, groupLines, groupPicks, lineOf, makerOf, sizeOf } from './families'

const pick = (name, o = {}) => ({ name, params: '7.6B', quant: 'Q8_0', need_gb: 10, tps: 50, now: true, original: true, ...o })

describe('familyOf', () => {
  it('drops the size and the build words, wherever the size sits in the name', () => {
    const cases = [
      ['Qwen/Qwen2.5-Coder-14B-Instruct', 'Qwen2.5-Coder'],
      ['Qwen/Qwen2.5-Coder-7B', 'Qwen2.5-Coder'],
      ['Qwen/Qwen3-Coder-30B-A3B-Instruct', 'Qwen3-Coder'],
      ['Qwen/Qwen3-Coder-480B-A35B-Instruct', 'Qwen3-Coder'],
      ['meta-llama/Llama-3.2-11B-Vision-Instruct', 'Llama-3.2-Vision'],
      ['google/gemma-3-27b-it', 'gemma-3'],
      ['google/gemma-3n-E4B-it', 'gemma-3n'],
      ['Qwen/Qwen2.5-14B-Instruct-1M', 'Qwen2.5'],
      ['Qwen/Qwen3.8-27B', 'Qwen3.8'],
      ['Qwen/Qwen2.5-VL-72B-Instruct-AWQ', 'Qwen2.5-VL'],
      ['unsloth/Qwen3.8-27B-GGUF', 'Qwen3.8'],
      ['mistralai/Mistral-Small-3.1-24B-Instruct-2503', 'Mistral-Small-3.1'],
      ['mistralai/Mistral-Small-24B-Instruct-2501', 'Mistral-Small'],
      ['mistralai/Ministral-8B-Instruct-2410', 'Ministral'],
      ['mistralai/Mistral-Nemo-Instruct-2407', 'Mistral-Nemo'],
      ['mistralai/Mistral-7B-Instruct-v0.3', 'Mistral-v0.3'],
      ['meta-llama/Meta-Llama-3-8B-Instruct', 'Meta-Llama-3'],
    ]
    for (const [name, family] of cases) expect(familyOf(name).label, name).toBe(family)
  })

  it('keeps what changes how a model behaves: a thinking build, a next version, a coder', () => {
    expect(familyOf('Qwen/Qwen3-VL-8B-Thinking').label).toBe('Qwen3-VL-Thinking')
    expect(familyOf('Qwen/Qwen3-Coder-Next').label).toBe('Qwen3-Coder-Next')
    expect(familyOf('Qwen/Qwen2.5-7B-Instruct').key).not.toBe(familyOf('Qwen/Qwen2.5-Coder-7B-Instruct').key)
  })

  it('one maker\'s model is not grouped with another maker\'s model of the same name', () => {
    expect(familyOf('Qwen/Qwen3-8B').key).not.toBe(familyOf('someone/Qwen3-8B').key)
    expect(familyOf('Qwen/Qwen3-8B').key).toBe(familyOf('qwen/qwen3-14b').key)
  })
})

describe('sizeOf', () => {
  it('names a size as the model does, else from its parameter count', () => {
    expect(sizeOf(pick('Qwen/Qwen2.5-Coder-14B-Instruct', { params: '14.8B' }))).toEqual({ label: '14B', billions: 14.8 })
    expect(sizeOf(pick('Qwen/Qwen3-Coder-30B-A3B-Instruct', { params: '30.5B' }))).toEqual({ label: '30B', billions: 30.5 })
    expect(sizeOf(pick('google/gemma-3n-E4B-it', { params: '6.0B' }))).toEqual({ label: 'E4B', billions: 6 })
    expect(sizeOf(pick('Qwen/Qwen3-Coder-Next', { params: '79.7B' }))).toEqual({ label: '79.7B', billions: 79.7 })
    expect(sizeOf(pick('google/gemma-3-1b-it', { params: '1000M' }))).toEqual({ label: '1B', billions: 1 })
  })
})

describe('groupPicks', () => {
  const list = [
    pick('Qwen/Qwen2.5-Coder-14B-Instruct', { params: '14.8B', need_gb: 22 }),
    pick('google/gemma-3-27b-it', { params: '27.4B', need_gb: 38 }),
    pick('Qwen/Qwen2.5-Coder-32B-Instruct', { params: '32.8B', need_gb: 45, now: false }),
    pick('Qwen/Qwen2.5-Coder-7B', { params: '7.6B', need_gb: 10 }),
    pick('Qwen/Qwen2.5-Coder-7B-Instruct', { params: '7.6B', need_gb: 10 }),
    pick('google/gemma-3-12b-it', { params: '12.2B', need_gb: 25 }),
  ]

  it('is one row per family in the order llmfit ranked them, sizes smallest first, one choice per size', () => {
    const rows = groupPicks(list)
    expect(rows.map((r) => r.label)).toEqual(['Qwen2.5-Coder', 'gemma-3'])
    expect(rows[0].sizes.map((s) => s.label)).toEqual(['7B', '14B', '32B'])
    // the 7B comes twice, as a base and an Instruct build: an agent needs the Instruct one
    expect(rows[0].sizes[0].pick.name).toBe('Qwen/Qwen2.5-Coder-7B-Instruct')
    expect(rows[1].sizes.map((s) => s.label)).toEqual(['12B', '27B'])
  })

  it('picks the size llmfit ranked highest of those that fit now, else the smallest', () => {
    const rows = groupPicks(list)
    expect(rows[0].chosen).toBe('Qwen/Qwen2.5-Coder-14B-Instruct')
    expect(rows[1].chosen).toBe('google/gemma-3-27b-it')
    // a giant squeezed onto the GPU is not the first choice just for being the largest
    const giant = groupPicks([pick('Qwen/Qwen3-Coder-30B-A3B-Instruct', { params: '30.5B' }), pick('Qwen/Qwen3-Coder-480B-A35B-Instruct', { params: '480.2B' })])
    expect(giant[0].chosen).toBe('Qwen/Qwen3-Coder-30B-A3B-Instruct')
    const none = groupPicks([pick('a/big-70B', { params: '70B', now: false, need_gb: 80 }), pick('a/big-34B', { params: '34B', now: false, need_gb: 40 })])
    expect(none[0].chosen).toBe('a/big-34B')
  })

  it('odd input gives no rows, and a pick with no size is still a row', () => {
    expect(groupPicks(null)).toEqual([])
    const rows = groupPicks([pick('acme/mystery', { params: null })])
    expect(rows.map((r) => [r.label, r.sizes.map((s) => s.label)])).toEqual([['mystery', ['?']]])
  })
})

describe('makerOf', () => {
  it('is who publishes the model, read from its account first, then from its name', () => {
    const of = (n) => { const m = makerOf(n); return [m.label, m.brand] }
    expect(of('Qwen/Qwen2.5-Coder-14B-Instruct')).toEqual(['Qwen', 'qwen'])
    expect(of('codellama/CodeLlama-34b-Instruct-hf')).toEqual(['Meta Llama', 'meta'])
    expect(of('meta-llama/Llama-3.2-11B-Vision-Instruct')).toEqual(['Meta Llama', 'meta'])
    expect(of('google/medgemma-4b-it')).toEqual(['Google', 'google'])
    // a DeepSeek model distilled into Qwen3 is DeepSeek's, whatever its name says
    expect(of('deepseek-ai/DeepSeek-R1-0528-Qwen3-8B')).toEqual(['DeepSeek', 'deepseek'])
    expect(of('nvidia/Llama-3.1-Nemotron-70B-Instruct-HF')).toEqual(['NVIDIA', 'nvidia'])
    expect(of('someone/Qwen3.8-27B-heretic')).toEqual(['Qwen', 'qwen'])        // a remix goes with what it remixes
    expect(of('someone/mystery-7b')).toEqual(['someone', null])
    expect(of('HuggingFaceTB/SmolLM3-3B')).toEqual(['Hugging Face', 'huggingface'])
  })
})

describe('byMaker', () => {
  it('puts each maker\'s models together, makers in the order of their best model', () => {
    const rows = groupPicks([
      pick('Qwen/Qwen2.5-Coder-14B-Instruct'), pick('codellama/CodeLlama-34b-Instruct-hf'), pick('Qwen/Qwen3-Coder-30B-A3B-Instruct'),
      pick('google/gemma-3-12b-it'), pick('Qwen/Qwen3-8B'), pick('meta-llama/Llama-3.1-8B-Instruct'),
    ])
    const groups = byMaker(rows)
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.label)])).toEqual([
      ['Qwen', ['Qwen2.5-Coder', 'Qwen3-Coder', 'Qwen3']],
      ['Meta Llama', ['CodeLlama', 'Llama-3.1']],
      ['Google', ['gemma-3']],
    ])
  })
})

describe('lineOf', () => {
  it('splits a family into its line and its version: a number, with Next, Flash or Thinking going with it', () => {
    const cases = [
      ['Qwen2.5-Coder', 'Qwen Coder', '2.5'], ['Qwen3-Coder', 'Qwen Coder', '3'], ['Qwen3-Coder-Next', 'Qwen Coder', '3 Next'],
      ['Qwen3.5', 'Qwen', '3.5'], ['Qwen3.8-Flash-Next', 'Qwen', '3.8 Flash Next'], ['Qwen3-VL-Thinking', 'Qwen VL', '3 Thinking'],
      ['Qwen2.5-VL', 'Qwen VL', '2.5'], ['Llama-3.2-Vision', 'Llama Vision', '3.2'], ['Llama-3.1', 'Llama', '3.1'],
      ['Meta-Llama-3', 'Llama', '3'], ['gemma-3n', 'gemma', '3n'], ['gemma-4', 'gemma', '4'], ['Mistral-v0.3', 'Mistral', 'v0.3'],
      ['Mistral-Small-3.1', 'Mistral Small', '3.1'], ['Mistral-Small', 'Mistral Small', ''], ['CodeLlama', 'CodeLlama', ''],
    ]
    for (const [label, line, version] of cases) expect(lineOf(label), label).toEqual({ line, version })
  })
})

describe('groupLines', () => {
  const fam = (name, o = {}) => groupPicks([pick(name, o)])[0]

  it('puts the versions of one line in one row, oldest first; a name it cannot split keeps its own row', () => {
    const lines = groupLines([
      fam('Qwen/Qwen2.5-Coder-14B-Instruct'), fam('Qwen/Qwen3-Coder-30B-A3B-Instruct', { now: false }), fam('Qwen/Qwen3-Coder-Next'),
      fam('deepseek-ai/DeepSeek-R1-0528-Qwen3-8B'), fam('Qwen/Qwen3-8B'),
    ])
    expect(lines.map((l) => [l.label, l.versions.map((v) => v.label)])).toEqual([
      ['Qwen Coder', ['2.5', '3', '3 Next']],
      ['DeepSeek-R1-0528-Qwen3', ['']],
      ['Qwen3', ['']],
    ])
  })

  it('a family with no number in its name keeps its own row: it has no version to show on a button', () => {
    const lines = groupLines([fam('mistralai/Mistral-Small-24B-Instruct-2501'), fam('mistralai/Mistral-Small-3.1-24B-Instruct-2503')])
    expect(lines.map((l) => [l.label, l.versions.length])).toEqual([['Mistral-Small', 1], ['Mistral-Small-3.1', 1]])
  })

  it('chooses the version llmfit ranked highest that has a size fitting now', () => {
    const lines = groupLines([fam('Qwen/Qwen3-Coder-30B-A3B-Instruct', { now: false }), fam('Qwen/Qwen2.5-Coder-14B-Instruct'), fam('Qwen/Qwen3-Coder-Next')])
    expect(lines[0].chosen).toBe('2.5')
    const none = groupLines([fam('Qwen/Qwen3-Coder-30B-A3B-Instruct', { now: false }), fam('Qwen/Qwen2.5-Coder-14B-Instruct', { now: false })])
    expect(none[0].chosen).toBe('3')
  })
})
