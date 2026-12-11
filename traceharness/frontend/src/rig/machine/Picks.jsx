/* Rig · machine/Picks.jsx — the models that fit the chosen GPUs (their room added up) for one field, from llmfit run on that machine:
   models from their makers first, fine-tunes and remixes folded below. Serve starts the pick there (Ollama on a machine
   over ssh, llama.cpp on this computer); "Another model…" takes a name of your own. */
import { useEffect, useState } from 'react'
import { fmt } from '../data'
import { BrandMark } from '../brand/BrandMark'
import { HERE, gpuWords, machinePicks, roomOf } from './machineApi'

const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')

function why(p, host, engines) {
  if (host === HERE && !p.gguf) return 'Needs a GGUF file for llama.cpp; this one has only an Ollama name.'
  if (host === HERE ? !engines.llama_server : !engines.ollama) return null      // said once, above the list
  if (!p.now) return 'Stop your job on this GPU first to make room.'
  return null
}

function Pick({ p, host, engines, onServe, busy, blocked, free, scale }) {
  const off = blocked || why(p, host, engines)
  const engineMissing = host === HERE ? !engines.llama_server : !engines.ollama
  const [maker, ...rest] = p.name.split('/')
  return (
    <li className={p.now ? 'rg-mh-pick' : 'rg-mh-pick wait'} data-el="mh-pick" data-name={p.name}>
      <span className="rg-mh-pname"><BrandMark kind="model" name={p.name} /><b>{rest.join('/') || maker}</b></span>
      <span className="rg-small rg-dim rg-mh-maker">{rest.length ? maker : ''}{p.installed ? ' · downloaded' : ''}<span className="sr-only"> {p.name}</span></span>
      <span className={p.now ? 'rg-mh-tag ok' : 'rg-mh-tag wait'}>{p.now ? 'fits now' : 'fits if you stop your job'}</span>
      <span className="rg-mh-fit" aria-hidden="true"><i style={{ width: `${Math.min(100, (100 * p.need_gb) / scale)}%` }} /><u style={{ left: `${Math.min(100, (100 * free) / scale)}%` }} /></span>
      <span className="rg-small rg-dim rg-mh-facts"><span>needs {Number(p.need_gb).toFixed(1)} GB</span><span>{p.params} · {p.quant}</span><span>≈ {fmt.int(Math.round(p.tps || 0))} tok/s (estimate)</span></span>
      <button type="button" className="rg-btn" disabled={busy || !!off || engineMissing} data-hint={off || undefined} onClick={() => onServe(p)}>Serve</button>
    </li>
  )
}

function Another({ host, onServe, busy }) {
  const [name, setName] = useState('')
  const here = host === HERE
  return (
    <form className="rg-row rg-wrap rg-mh-another" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onServe({ typed: name.trim() }) }}>
      <label className="rg-fld">Another model…
        <input className="rg-inp" value={name} onChange={(e) => setName(e.target.value)} aria-label="Another model"
          placeholder={here ? 'a GGUF repository and quantization, e.g. unsloth/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M' : 'an Ollama name, e.g. qwen2.5-coder:7b, or hf.co/<repo>:<quant>'} />
      </label>
      <button type="submit" className="rg-btn" disabled={busy || !name.trim()}>Serve</button>
    </form>
  )
}

export function Picks({ host, status, gpus, field, onServe, busy, blocked = '', inUse = null }) {
  const name = host === HERE ? 'this computer' : host
  const cards = (status.gpus || []).filter((x) => gpus.includes(x.index))
  const g = cards[0]
  const r = roomOf(cards)
  const nothing = !g || r.free + r.mine < 1
  const key = `${host}|${field}|${gpus.join(',')}|${r.free}|${r.mine}`
  const [got, setGot] = useState({ key: null, picks: null, error: null })
  useEffect(() => {
    if (nothing) return undefined
    let live = true
    setGot({ key, picks: null, error: null })
    machinePicks(host, field, r.free, r.mine).then(
      (d) => { if (live) setGot({ key, picks: d.picks || [], error: d.error || null }) },
      (e) => { if (live) setGot({ key, picks: null, error: errText(e) }) })
    return () => { live = false }
  }, [key])   // eslint-disable-line react-hooks/exhaustive-deps

  const engines = status.engines || {}
  const missing = host === HERE ? !engines.llama_server : !engines.ollama
  let body
  if (status.kind === 'cpu') body = <p className="rg-small">{name} has no GPU to serve a model on.</p>
  else if (nothing) body = <p data-el="mh-nothing">Nothing fits on {name} right now: {g ? `${status.kind === 'apple' ? 'its memory' : gpuWords(gpus)} ${cards.length > 1 ? 'have' : 'has'} ${r.free} GB free` : 'no GPU has room'}. Use a model a job of yours already serves, or stop one of your jobs to make room.</p>
  else if (got.key !== key || (!got.picks && !got.error)) body = <p className="rg-small rg-dim" role="status">Asking llmfit on {name} which models fit {r.free} GB{r.mine ? ` (or ${Math.round((r.free + r.mine) * 10) / 10} GB with your jobs stopped)` : ''}…</p>
  else if (got.error) body = <p className="rg-new-warn" role="alert">{got.error}</p>
  else {
    const makers = got.picks.filter((p) => p.original)
    const others = got.picks.filter((p) => !p.original)
    const scale = Math.max(1, cards.reduce((a, x) => a + x.total_mib, 0) / 1024)
    const row = (p) => <Pick key={p.name} p={p} host={host} engines={engines} onServe={onServe} busy={busy} blocked={blocked} free={r.free} scale={scale} />
    body = <>
      {got.picks.length === 0 && <p className="rg-small">llmfit found no model for this field that fits and can be served here.</p>}
      {got.picks.length > 0 && <p className="rg-small rg-dim rg-mh-scale">Each bar is the memory a model needs out of {cards.length > 1 ? `the ${cards.length} GPUs' ` : "the GPU's "}{Math.round(scale)} GB; the mark is the {r.free.toFixed(1)} GB free now.{cards.length > 1 ? ' A model larger than one card is split across them.' : ''}</p>}
      {makers.length > 0 && <ul className="rg-mh-picklist">{makers.map(row)}</ul>}
      {others.length > 0 && <details className="rg-mh-others"><summary>Fine-tunes and remixes by others ({fmt.int(others.length)})</summary><ul className="rg-mh-picklist">{others.map(row)}</ul></details>}
    </>
  }
  return (
    <section className="rg-mh-sec" data-el="mh-picks" aria-label="Models that fit">
      {missing && status.kind !== 'cpu' && <p className="rg-new-warn">{host === HERE ? 'Install llama.cpp (brew install llama.cpp) to serve a model on this computer.' : `Install Ollama on ${host} to serve a model there.`} Use it still works for a model a job of yours serves.</p>}
      {inUse && <div className="rg-mh-pick rg-mh-now" data-el="mh-in-use">
        <span className="rg-mh-pname"><BrandMark kind="model" name={inUse.name} /><b className="rg-mono">{inUse.id}</b></span>
        <span className="rg-mh-tag ok">in use · ready for runs</span>
        <span className="rg-small rg-dim">{inUse.where}. Start on the right runs with it.</span>
        <button type="button" className="rg-btn" disabled={busy} onClick={inUse.onStop}>Stop using</button>
      </div>}
      {blocked && <p className="rg-small rg-dim" data-el="mh-blocked">{blocked}</p>}
      {body}
      {!missing && !nothing && status.kind !== 'cpu' && <Another host={host} onServe={onServe} busy={busy || !!blocked} />}
    </section>
  )
}
