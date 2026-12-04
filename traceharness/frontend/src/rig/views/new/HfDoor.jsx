/* Rig · views/new/HfDoor.jsx — the Hugging Face door, two tabs:
     The Hub            Latest on the Hub (every trajectory dataset the Hub lists, newest first: HfLatest), a name
                        or words to narrow it, the whole Hub's matches for those words (GET /api/hf/search), copies
                        already on this computer, Suggested (the catalog's recorded-run datasets) and the ready
                        SWE-agent sample; the preview and its Download / Load into workspace (HfPreview). Before a
                        pick, the datasets here that came from Hugging Face (HfHere), or the first suggested one
     Which benchmark?   the benchmark recommender; a pick's Preview opens it on The Hub. It asks the server only
                        while its tab is open.
   A finished load goes to step 2 with its dataset. A read-only export lists the catalog and says why it cannot import.
   Session files on this computer are the Import files door (FilesDoor). */
import { useEffect, useId, useRef, useState } from 'react'
import { useTabState } from '../../context'
import { useApi, useDatasets, fmt } from '../../data'
import { can } from '../../../environment'
import { Tabs, Loading, Tag, About, SearchBox } from '../../ui'
import { Unavailable } from '../../unavailable'
import { isDatasetId, trajectoryDatasets, licenseText } from '../../../hf-api'
import { SweAgentImport } from '../workspace'
import { RecommendBody } from '../recommend'
import { BrandName } from '../../brand/BrandMark'
import { FLOW, bytesText, fromHub } from './flow'
import { HfPreview } from './HfPreview'
import { HfLatest } from './HfLatest'
import { HfHere } from './HfHere'

const TABS = [['hub', <BrandName key="hf" kind="source" name="Hugging Face">The Hub</BrandName>], ['benchmark', 'Which benchmark?']]
const errText = (e) => String((e && e.message) || e || 'unknown error')

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** One dataset of a list; without onPick (a read-only export) it is shown, not offered. */
export function Pick({ id, on, onPick, children, disabled, why, el = 'hf-pick' }) {
  const body = <><span className="rg-mono rg-new-pick-id"><BrandName kind="dataset" name={id} /></span>{children}</>
  if (!onPick) return <li className="rg-new-pick" data-el={el} data-id={id}>{body}</li>
  return (
    <li><button type="button" className="rg-new-pick" aria-current={on || undefined} data-el={el} data-id={id} disabled={disabled || undefined} data-hint={why || undefined}
      onClick={() => onPick(id)}>{body}</button></li>
  )
}

function SearchResults({ q, pick, onPick }) {
  const r = useApi(q ? `/hf/search?q=${encodeURIComponent(q)}&limit=20` : null)
  if (!q) return null
  const busy = r.error && r.error.status === 429
  return (
    <section className="rg-new-sidesec" aria-label={`Results for ${q}`} data-el="hf-results">
      <h5>The whole Hub for “{q}”</h5>
      {r.error && !busy ? <p className="rg-small rg-new-warn">{errText(r.error)} <button type="button" className="rg-tlink" onClick={r.reload}>Search again</button></p>
        : !r.data ? <Loading label="Searching the Hub…" />
          : !r.data.datasets.length ? <p className="rg-small rg-dim">No public dataset matches.</p>
            : <ul className="rg-new-picks">{r.data.datasets.map((x) => (
              <Pick key={x.id} id={x.id} on={pick === x.id} onPick={onPick} disabled={x.gated} why={x.gated ? 'Gated: it needs an accepted agreement and a token, which this console does not use' : null}>
                <span className="rg-small rg-dim">{x.downloads != null ? `${fmt.int(x.downloads)} downloads` : ''}{x.size ? ` · ${x.size}` : ''} · {licenseText(x.license)}{x.gated ? ' · gated' : ''}</span>
              </Pick>))}</ul>}
    </section>
  )
}

function Suggested({ pick, onPick, catalog }) {
  const rows = trajectoryDatasets(catalog.data)
  return (
    <section className="rg-new-sidesec" aria-label="Suggested" data-el="hf-suggested">
      <h5>Suggested</h5>
      {catalog.error ? <p className="rg-small rg-dim">The catalog is not part of this page: {errText(catalog.error)}</p>
        : !catalog.data ? <Loading label="Reading the catalog…" />
          : <>
            <p className="rg-small rg-dim">Recorded agent runs on Hugging Face, from the catalog refreshed {catalog.data.refreshed}.</p>
            <ul className="rg-new-picks">{rows.map((d) => (
              <Pick key={d.id} id={d.id} on={pick === d.id} onPick={onPick} el="hf-suggested-pick" disabled={d.gated} why={d.gated ? 'Gated: it needs an accepted agreement and a token, which this console does not use' : null}>
                <span className="rg-small rg-dim">{d.rows == null ? 'rows not reported' : `${fmt.int(d.rows)} rows`} · {licenseText(d.license)} · {d.gated ? 'gated' : 'open'}{d.hf_adapter ? <> · <Tag tone="acc" el="hf-importable">importable</Tag></> : null}</span>
                {d.summary && <span className="rg-small rg-new-pick-d">{d.summary}</span>}
              </Pick>))}</ul>
          </>}
    </section>
  )
}

function OnThisComputer({ pick, onPick }) {
  const r = useApi('/hf/downloads')
  const list = (r.data && r.data.downloads) || []
  if (!list.length) return null
  return (
    <section className="rg-new-sidesec" aria-label="Downloaded to this computer" data-el="hf-downloads">
      <h5>Downloaded to this computer</h5>
      <ul className="rg-new-picks">{list.map((x) => (
        <Pick key={x.folder} id={x.dataset} on={pick === x.dataset} onPick={onPick} el="hf-download-pick">
          <span className="rg-small rg-dim">{bytesText(x.total_bytes)} · {fmt.plural(x.n_files || 0, 'file')} · {licenseText(x.license)}{x.complete ? '' : ' · not finished'}</span>
        </Pick>))}</ul>
    </section>
  )
}

function Formats() {
  const r = useApi('/hf/adapters')
  return (
    <About summary="Formats TraceHarness reads from Hugging Face" el="hf-formats">
      {!r.data ? <p className="rg-small rg-dim">{r.error ? errText(r.error) : 'Reading…'}</p>
        : <ul className="rg-new-ul">{(r.data.adapters || []).map((a) => <li key={a.adapter}><b>{a.title}</b> <span className="rg-mono rg-small">({a.adapter} · {a.cluster} · {a.kind})</span>: loses {a.lost.length ? a.lost.join('; ') : 'nothing'}.</li>)}</ul>}
    </About>
  )
}

function HuggingFace({ onUse, datasets }) {
  const [q, setQ] = useTabState(FLOW, 'hf.q', '')
  const [pick, setPick] = useTabState(FLOW, 'hf.pick', '')
  const [, setLoaded] = useTabState(FLOW, 'loaded', null)
  const catalog = useApi('/hf/catalog')
  const sources = useApi('/import/sources')
  const typed = q.trim()
  const asId = isDatasetId(typed)
  const search = useDebounced(asId ? '' : typed, 400)
  const here = fromHub(datasets, sources.data && sources.data.sources)
  const ready = !!datasets && !!(sources.data || sources.error) && !!(catalog.data || catalog.error)
  // nothing here came from the Hub: show the first suggested dataset rather than an empty pane
  const first = trajectoryDatasets(catalog.data).find((d) => !d.gated)
  const shown = pick || (ready && !here.length && first ? first.id : '')
  const entry = trajectoryDatasets(catalog.data).find((d) => d.id === shown) || null
  const main = useRef(null)
  // on a phone the preview sits under the whole list: bring it up when a dataset is picked
  const onPick = (id) => {
    setPick(id)
    const m = main.current
    if (m && m.getBoundingClientRect().top > window.innerHeight && m.scrollIntoView) requestAnimationFrame(() => m.scrollIntoView({ block: 'start' }))
  }
  const onLoaded = (r) => { setLoaded(r); onUse(r.results_dir) }
  return (
    <div className="rg-new-import" data-el="hf-import-door">
      <div className="rg-new-side">
        <div className="rg-new-q2"><b className="rg-small">Dataset name or search words</b>
          <SearchBox value={q} onChange={setQ} placeholder="owner/name, or search words" el="hf-search" onEnter={asId ? () => onPick(typed) : undefined} />
        </div>
        {asId && <p><button type="button" className="rg-btn rg-new-wrapb" data-el="hf-preview-typed" onClick={() => onPick(typed)}>Preview {typed}</button></p>}
        {!asId && !typed && <p className="rg-small rg-dim">Pick one below, type owner/name, or words to narrow the list. Nothing is saved until you choose Download or Load.</p>}
        <HfLatest q={search} pick={shown} onPick={onPick} Pick={Pick} />
        <SearchResults q={search} pick={shown} onPick={onPick} />
        <OnThisComputer pick={shown} onPick={onPick} />
        <Suggested pick={shown} onPick={onPick} catalog={catalog} />
        <Formats />
      </div>
      <div className="rg-new-main" ref={main} data-el="hf-main">
        {shown ? <>
          {!pick && <p className="rg-small rg-dim" data-el="hf-first-shown">No dataset on this computer came from Hugging Face yet, so this is the first suggested one. Pick another in the list.</p>}
          <HfPreview key={shown} id={shown} catalogEntry={entry} onLoaded={onLoaded} />
        </> : ready ? <HfHere here={here} onUse={onUse} /> : <Loading label="Reading the datasets on this computer…" />}
      </div>
      <div className="rg-new-more2">
        <About summary="A ready sample: public SWE-agent runs" el="hf-swe-sample">
          <SweAgentImport spec={FLOW} datasets={datasets || []} onUse={onUse} />
        </About>
      </div>
    </div>
  )
}

/** The Hugging Face tab of a read-only export: the catalog as it was when the export was written, and why nothing
 *  here can be previewed or imported (no request leaves the page). */
function HuggingFaceReadOnly() {
  const catalog = useApi('/hf/catalog')
  return (
    <div className="rg-new-import rg-new-import-ro" data-el="hf-import-door">
      <div className="rg-new-side"><Suggested catalog={catalog} /></div>
      <div className="rg-new-main">
        <Unavailable capability="data.import" what="Importing from Hugging Face" />
      </div>
    </div>
  )
}

/** Which benchmark?: one pick, a runner-up and one to avoid from a visible rule table; Preview shows a pick on the
 *  Hugging Face tab. */
function Benchmark({ onPreview }) {
  return (
    <div className="rg-rec rg-new-rec" data-el="hf-recommend">
      <p className="rg-small rg-dim">One pick, one runner-up and one to avoid, chosen by a visible rule table from the Hugging Face catalog and this lab's own recorded runs.</p>
      <RecommendBody onPick={can('data.import') ? onPreview : undefined} />
    </div>
  )
}

export function HfDoor({ tab, onTab, onUse }) {
  const ds = useDatasets()
  const idBase = useId()
  const [, setQ] = useTabState(FLOW, 'hf.q', '')
  const [, setPick] = useTabState(FLOW, 'hf.pick', '')
  const preview = (id) => { setPick(id); setQ(id); onTab('hub') }
  return (
    <section className="rg-new-importd" aria-labelledby="rg-new-hf-h">
      <div className="rg-new-head"><h3 className="sr-only" id="rg-new-hf-h">Hugging Face</h3>
        <p className="rg-small rg-dim">Imported data is badged Imported, with its source and licence written beside it.</p></div>
      <Tabs tabs={TABS} value={tab} onChange={onTab} label="Hugging Face" idBase={idBase} el="new-hf-tabs" />
      <div role="tabpanel" aria-labelledby={`${idBase}-${tab}`} className="rg-new-tabp" data-el={tab === 'benchmark' ? 'new-import-benchmark' : 'new-import-hf'}>
        {tab === 'benchmark' ? <Benchmark onPreview={preview} />
          : can('data.import') ? <HuggingFace onUse={onUse} datasets={ds.data} /> : <HuggingFaceReadOnly />}
      </div>
    </section>
  )
}
