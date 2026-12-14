// @vitest-environment jsdom
/* A served model's live load, as its server reports it, in plain words; the idea is awtop's, and the page says so.
   Every value here is invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { prime, resetCache } from '../data'
import { ServerLoad } from './ServerLoad'

afterEach(() => { cleanup(); resetCache() })
const line = () => document.querySelector('[data-el="mh-load"]')
const show = (body) => { prime({ '/remote/load?id=s1': body }); render(<ServerLoad id="s1" />) }
const empty = { engine: null, running: null, waiting: null, slots: null, busy: null, cache: null, writing: null, reading: null, loaded: [], error: null }

describe('a served model\'s load', () => {
  it('vLLM: requests answering and waiting, speeds and cache, in words', () => {
    show({ ...empty, engine: 'vllm', running: 3, waiting: 2, cache: 0.37, writing: 812.4, reading: 3100 })
    expect(line().textContent).toBe('vLLM · 3 answering · 2 waiting · writing 812 tok/s · reading 3,100 tok/s · cache 37% used')
  })
  it('llama.cpp: slots answering out of all of them', () => {
    show({ ...empty, engine: 'llama.cpp', slots: 4, busy: 1, waiting: 0 })
    expect(line().textContent).toBe('llama.cpp · 1 of 4 slots answering · 0 waiting')
  })
  it('Ollama: what it holds and how much of it is on the GPU, and that it reports no queue', () => {
    show({ ...empty, engine: 'ollama', loaded: [{ name: 'coder:7b', gb: 4.7, on_gpu: 1, context: 8192, until: null }] })
    expect(line().textContent).toContain('Ollama holds coder:7b: 4.7 GB, all on the GPU, 8,192-token context')
    expect(line().textContent).toContain('Ollama does not report requests in flight')
  })
  it('credits awtop for the idea, with a link', () => {
    show({ ...empty, engine: 'vllm', running: 0, waiting: 0 })
    const a = document.querySelector('[data-el="mh-load-credit"] a')
    expect(a.getAttribute('href')).toBe('https://github.com/aishwaryawambule/awtop')
    expect(document.querySelector('[data-el="mh-load-credit"]').textContent).toContain('Aishwarya Wambule')
  })
  it('a server that reports nothing says so', () => {
    show({ ...empty, error: 'This server reports no load: it is not Ollama, llama.cpp or vLLM, or its metrics page is off.' })
    expect(line().textContent).toContain('reports no load')
  })
})
