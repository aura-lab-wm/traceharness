/* Rig · machine/Picks.jsx — the models that fit the chosen GPUs (their room added up) for one field, from llmfit run on that machine:
   models from their makers first, fine-tunes and remixes folded below, with a find box when the list is long. On top,
   the models this machine's page remembers: the ones served from it and the ones picked from a Hugging Face search.
   Serve starts a model there (Ollama on a machine over ssh, llama.cpp on this computer); "Or type a name…" takes a
   name of your own. */
import { useEffect, useRef, useState } from 'react'
import { fmt } from '../data'
import { BrandMark } from '../brand/BrandMark'
import { HERE, forgetModel, gpuWords, hubFiles, hubSearch, keepModel, keptModels, machinePicks, roomOf } from './machineApi'

const FIND_FROM = 9         // a list this long gets a find box
const SEARCH_WAIT_MS = 350  // typing pauses this long before Hugging Face is asked

const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')

function why(p, host, engines) {
  if (host === HERE && !p.gguf) return 'Needs a GGUF file for llama.cpp; this one has only an Ollama name.'
  if (host === HERE ? !engines.llama_server : !engines.ollama) return null      // said once, above the list
  if (!p.now && !p.kept) return 'Stop your job on this GPU first to make room.'   // a kept model's size is your call
  return null
}

function Pick({ p, host, engines, onServe, busy, blocked, free, scale, field, onForget }) {
  const off = blocked || why(p, host, engines)
  const engineMissing = host === HERE ? !engines.llama_server : !engines.ollama
  const [maker, ...rest] = p.name.split('/')
  // a kept model is known by its file, not by llmfit: what is said about it is the file's size against the free memory
  const tag = p.kept
    ? (p.need_gb == null ? ['kept', 'ok'] : p.now ? ['file fits the free memory', 'ok'] : ['file is larger than the free memory', 'wait'])
    : (p.now ? ['fits now', 'ok'] : ['fits if you stop your job', 'wait'])
  return (
    <li className={p.now ? 'rg-mh-pick' : 'rg-mh-pick wait'} data-el="mh-pick" data-name={p.name}>
      <span className="rg-mh-pname"><BrandMark kind="model" name={p.name} /><b>{rest.join('/') || maker}</b></span>
      <span className="rg-small rg-dim rg-mh-maker">{rest.length ? maker : ''}{p.installed ? ' · downloaded' : ''}<span className="sr-only"> {p.name}</span></span>
      <span className={`rg-mh-tag ${tag[1]}`}>{tag[0]}</span>
      {p.need_gb != null && <span className="rg-mh-fit" aria-hidden="true"><i style={{ width: `${Math.min(100, (100 * p.need_gb) / scale)}%` }} /><u style={{ left: `${Math.min(100, (100 * free) / scale)}%` }} /></span>}
      {p.kept
        ? <span className="rg-small rg-dim rg-mh-facts">{p.need_gb != null && <span>file {Number(p.need_gb).toFixed(1)} GB, and it needs somewhat more than that to run</span>}{p.quant && <span>{p.quant}</span>}<span>{p.pictures ? 'reads pictures' : 'text only'}</span></span>
        : <span className="rg-small rg-dim rg-mh-facts"><span>needs {Number(p.need_gb).toFixed(1)} GB</span><span>{p.params} · {p.quant}</span><span>≈ {fmt.int(Math.round(p.tps || 0))} tok/s (estimate)</span></span>}
      {p.kept && field !== 'coding' && !p.pictures && <span className="rg-small rg-mh-nopic">It is not listed as reading pictures, and this tab's agents send screenshots.</span>}
      <span className="rg-row rg-mh-pick-acts">
        {onForget && <button type="button" className="rg-btn ghost" disabled={busy} aria-label={`Forget ${p.name}`} onClick={() => onForget(p)}>Forget</button>}
        <button type="button" className="rg-btn" disabled={busy || !!off || engineMissing} data-hint={off || undefined} onClick={() => onServe(p)}>Serve</button>
      </span>
    </li>
  )
}

/** Search Hugging Face for a GGUF repository, open one to its sizes, and keep a size: it becomes a card above. */
function Hub({ host, room, busy, onKept }) {
  const [text, setText] = useState('')
  const [found, setFound] = useState(null)        // { models, error } for the text last asked
  const [repo, setRepo] = useState(null)          // the repository opened, { repo, quants, pictures, error }
  const [err, setErr] = useState('')
  const asked = text.trim()
  const latest = useRef(0)          // only the repository opened last may show its sizes: answers can come back out of order
  useEffect(() => {
    latest.current += 1
    setRepo(null); setErr('')
    if (asked.length < 2) { setFound(null); return undefined }
    let live = true
    const t = setTimeout(() => hubSearch(asked).then(
      (d) => { if (live) setFound(d) }, (e) => { if (live) setFound({ models: [], error: errText(e) }) }), SEARCH_WAIT_MS)
    return () => { live = false; clearTimeout(t) }
  }, [asked])
  const open = (r) => {
    const mine = ++latest.current
    hubFiles(r).then((d) => { if (mine === latest.current) setRepo(d) }, (e) => { if (mine === latest.current) setErr(errText(e)) })
  }
  const keep = async (q) => {
    try {
      await keepModel(host, { name: repo.repo, gguf: repo.repo, quant: q.quant, gb: q.gb, pictures: repo.pictures })
      setText(''); setFound(null); setRepo(null)
      onKept()
    } catch (e) { setErr(errText(e)) }
  }
  return (
    <div className="rg-mh-hub" data-el="mh-hub">
      <label className="rg-fld">Search Hugging Face
        <input type="search" className="rg-inp" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search Hugging Face for a model"
          placeholder="a model's name, e.g. Qwen3.8-27B" />
      </label>
      <p className="rg-small rg-dim">Models with GGUF files, most downloaded first. What you type is sent to huggingface.co.</p>
      {found && found.error && <p className="rg-new-warn" role="alert">{found.error}</p>}
      {found && !found.error && found.models.length === 0 && <p className="rg-small">Hugging Face has no GGUF model named like “{asked}”.</p>}
      {found && found.models.length > 0 && !repo && (
        <ul className="rg-mh-hublist" data-el="mh-hub-results" aria-label="Models on Hugging Face">{found.models.map((m) => (
          <li key={m.repo}>
            <button type="button" className="rg-mh-hubrow" onClick={() => open(m.repo)}>
              <span className="rg-mh-pname"><BrandMark kind="model" name={m.repo} /><b>{m.repo}</b></span>
              <span className="rg-small rg-dim">{m.downloads != null ? `${fmt.int(m.downloads)} downloads` : ''}{m.pictures ? ' · reads pictures' : ''}</span>
            </button>
          </li>))}</ul>
      )}
      {repo && (
        <div className="rg-mh-quants" data-el="mh-hub-quants">
          <p className="rg-small"><b>{repo.repo}</b>{repo.pictures ? ' reads pictures.' : ' is text only.'} Pick a size: smaller files run faster and answer a little worse.
            {' '}<button type="button" className="rg-btn ghost rg-mh-back" onClick={() => setRepo(null)}>Back to the results</button></p>
          {repo.error && <p className="rg-new-warn" role="alert">{repo.error}</p>}
          <div className="rg-row rg-wrap">{(repo.quants || []).map((q) => (
            <button key={q.quant} type="button" className={q.gb > room ? 'rg-btn rg-mh-big' : 'rg-btn'} disabled={busy} onClick={() => keep(q)}>
              {q.quant} · {q.gb} GB{q.gb > room ? ' · larger than the free memory' : ''}</button>))}</div>
        </div>
      )}
      {err && <p className="rg-new-warn" role="alert">{err}</p>}
    </div>
  )
}

function Another({ host, onServe, busy }) {
  const [name, setName] = useState('')
  const here = host === HERE
  return (
    <form className="rg-row rg-wrap rg-mh-another" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onServe({ typed: name.trim() }) }}>
      <label className="rg-fld">Or type a name…
        <input className="rg-inp" value={name} onChange={(e) => setName(e.target.value)} aria-label="Another model"
          placeholder={here ? 'a GGUF repository and quantization, e.g. unsloth/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M' : 'an Ollama name, e.g. qwen2.5-coder:7b, or hf.co/<repo>:<quant>'} />
      </label>
      <button type="submit" className="rg-btn" disabled={busy || !name.trim()}>Serve</button>
    </form>
  )
}

export function Picks({ host, status, gpus, field, onServe, busy, blocked = '', inUse = null, keptTick = 0 }) {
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

  // the models this machine's page remembers, whatever the tab or the GPUs
  const [kept, setKept] = useState([])
  const [mineTick, setMineTick] = useState(0)
  const [keptErr, setKeptErr] = useState('')
  useEffect(() => {
    let live = true
    // a list that could not be read leaves the one already shown: the models are still kept
    keptModels(host).then((d) => { if (live) setKept(d.models || []) }, () => {})
    return () => { live = false }
  }, [host, keptTick, mineTick])
  const onForget = (p) => {
    setKeptErr('')
    forgetModel(host, p).then(() => setMineTick((t) => t + 1), (e) => setKeptErr(`${p.name} could not be forgotten: ${errText(e)}`))
  }
  const [find, setFind] = useState('')

  const engines = status.engines || {}
  const missing = host === HERE ? !engines.llama_server : !engines.ollama
  const scale = Math.max(1, cards.reduce((a, x) => a + x.total_mib, 0) / 1024)
  let body
  if (status.kind === 'cpu') body = <p className="rg-small">{name} has no GPU to serve a model on.</p>
  else if (nothing) body = <p data-el="mh-nothing">Nothing fits on {name} right now: {g ? `${status.kind === 'apple' ? 'its memory' : gpuWords(gpus)} ${cards.length > 1 ? 'have' : 'has'} ${r.free} GB free` : 'no GPU has room'}. Use a model a job of yours already serves, or stop one of your jobs to make room.</p>
  else if (got.key !== key || (!got.picks && !got.error)) body = <p className="rg-small rg-dim" role="status">Asking llmfit on {name} which models fit {r.free} GB{r.mine ? ` (or ${Math.round((r.free + r.mine) * 10) / 10} GB with your jobs stopped)` : ''}…</p>
  else if (got.error) body = <p className="rg-new-warn" role="alert">{got.error}</p>
  else {
    const want = find.trim().toLowerCase()
    const shown = want ? got.picks.filter((p) => p.name.toLowerCase().includes(want)) : got.picks
    const makers = shown.filter((p) => p.original)
    const others = shown.filter((p) => !p.original)
    const row = (p) => <Pick key={p.name} p={p} host={host} engines={engines} onServe={onServe} busy={busy} blocked={blocked} free={r.free} scale={scale} />
    body = <>
      {got.picks.length === 0 && <p className="rg-small">llmfit found no model for this field that fits and can be served here.</p>}
      {got.picks.length >= FIND_FROM && (
        <label className="rg-fld rg-mh-find">{fmt.plural(got.picks.length, 'model')} fit
          <input type="search" className="rg-inp" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a model in this list" placeholder="Find a model in this list" />
        </label>)}
      {want && shown.length === 0 && <p className="rg-small" role="status">No model in this list has “{find.trim()}” in its name. Search Hugging Face below for any other.</p>}
      {got.picks.length > 0 && <p className="rg-small rg-dim rg-mh-scale">Each bar is the memory a model needs out of {cards.length > 1 ? `the ${cards.length} GPUs' ` : "the GPU's "}{Math.round(scale)} GB; the mark is the {r.free.toFixed(1)} GB free now.{cards.length > 1 ? ' A model larger than one card is split across them.' : ''}</p>}
      {makers.length > 0 && <ul className="rg-mh-picklist">{makers.map(row)}</ul>}
      {others.length > 0 && <details className="rg-mh-others" open={want ? true : undefined}><summary>Fine-tunes and remixes by others ({fmt.int(others.length)})</summary><ul className="rg-mh-picklist">{others.map(row)}</ul></details>}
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
      {kept.length > 0 && status.kind !== 'cpu' && (
        <div className="rg-mh-kept" data-el="mh-kept">
          <h3 className="rg-lbl">Your models on {name}</h3>
          {keptErr && <p className="rg-new-warn" role="alert">{keptErr}</p>}
          <ul className="rg-mh-picklist">{kept.map((m) => (
            <Pick key={`${m.name}:${m.quant}`} host={host} engines={engines} onServe={onServe} busy={busy} blocked={blocked} free={r.free} scale={scale} field={field} onForget={onForget}
              p={{ ...m, need_gb: m.gb, kept: true, now: m.gb == null || m.gb <= r.free }} />))}</ul>
        </div>)}
      {body}
      {status.kind !== 'cpu' && <Hub host={host} room={r.free + r.mine} busy={busy} onKept={() => setMineTick((t) => t + 1)} />}
      {!missing && !nothing && status.kind !== 'cpu' && <Another host={host} onServe={onServe} busy={busy || !!blocked} />}
    </section>
  )
}
