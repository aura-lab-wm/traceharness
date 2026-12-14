/* Rig · machine/ServerLoad.jsx — a served model's live load, as its own server reports it (remote/load.py): what
   Ollama holds, or how many requests llama.cpp and vLLM are answering and holding, their speed and cache. The idea of
   showing it beside the GPU comes from awtop by Aishwarya Wambule; the page says so. */
import { useApi, fmt } from '../data'

const POLL_MS = 3000
const ENGINE = { vllm: 'vLLM', 'llama.cpp': 'llama.cpp', ollama: 'Ollama' }
const AWTOP = 'https://github.com/aishwaryawambule/awtop'

const pct = (x) => `${Math.round(x * 100)}%`
const gpuShare = (x) => (x == null ? null : x >= 0.995 ? 'all on the GPU' : x <= 0.005 ? 'all on the processor' : `${pct(x)} on the GPU`)
const clock = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }

function held(m) {
  const bits = [m.gb != null && `${m.gb} GB`, gpuShare(m.on_gpu), m.context != null && `${fmt.int(m.context)}-token context`,
    m.until && clock(m.until) && `unloads at ${clock(m.until)}`].filter(Boolean)
  return `${m.name}${bits.length ? `: ${bits.join(', ')}` : ''}`
}

/** One line of what the server says, in words; an engine that says nothing about a figure leaves it out. */
export function loadWords(d) {
  if (!d) return null
  if (!d.engine) return d.error || null
  const name = ENGINE[d.engine] || d.engine
  if (d.engine === 'ollama') {
    const holds = d.loaded.length ? `Ollama holds ${d.loaded.map(held).join('; ')}` : 'Ollama holds no model in memory now: the first request loads it'
    return `${holds}. Ollama does not report requests in flight.`
  }
  const parts = [name,
    d.slots != null ? `${fmt.int(d.busy)} of ${fmt.int(d.slots)} slots answering` : d.running != null && `${fmt.int(d.running)} answering`,
    d.waiting != null && `${fmt.int(d.waiting)} waiting`,
    d.writing != null && `writing ${fmt.int(d.writing)} tok/s`,
    d.reading != null && `reading ${fmt.int(d.reading)} tok/s`,
    d.cache != null && `cache ${pct(d.cache)} used`]
  return parts.filter(Boolean).join(' · ')
}

export function ServerLoad({ id }) {
  const load = useApi(`/remote/load?id=${encodeURIComponent(id)}`, { poll: POLL_MS })
  const words = loadWords(load.data)
  if (!words) return null
  return (
    <div className="rg-mh-load">
      <p className="rg-small" data-el="mh-load" role="status">{words}</p>
      <p className="rg-small rg-mute" data-el="mh-load-credit">Load as the server itself reports it. The idea comes
        from <a className="rg-tlink" href={AWTOP} target="_blank" rel="noreferrer">awtop</a> by Aishwarya Wambule.</p>
    </div>
  )
}
