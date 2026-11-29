/* Rig · views/new/ImportDoor.jsx — "Import a dataset", three tabs:
     Hugging Face   search the Hub (GET /api/hf/search) or type owner/name; Suggested (the catalog's recorded-run
                    datasets, what Public sample listed), copies already on this computer and the ready SWE-agent
                    sample; the preview and its Download / Load into workspace (HfPreview)
     A file or folder   the import of session files from another agent harness, with adapter detection
     Which benchmark?   the benchmark recommender (what Which benchmark? showed); a pick's Preview opens it on the
                    Hugging Face tab. It asks the server only while its tab is open.
   A finished import goes to step 2 with its dataset. A read-only export lists the catalog and says why it cannot import. */
import { useEffect, useId, useRef, useState } from 'react'
import { useTabState } from '../../context'
import { useApi, useDatasets, fmt } from '../../data'
import { can } from '../../../environment'
import { Tabs, Loading, Tag, About, SearchBox, Icon } from '../../ui'
import { Unavailable } from '../../unavailable'
import { isDatasetId, trajectoryDatasets, licenseText } from '../../../hf-api'
import { ImportTrace, SweAgentImport } from '../workspace'
import { RecommendBody } from '../recommend'
import { BrandName } from '../../brand/BrandMark'
import { FLOW, bytesText } from './flow'
import { HfPreview } from './HfPreview'

const TABS = [['hf', <BrandName key="hf" kind="source" name="Hugging Face" />], ['file', 'A file or folder'], ['benchmark', 'Which benchmark?']]
const errText = (e) => String((e && e.message) || e || 'unknown error')

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** One dataset of a list; without onPick (a read-only export) it is shown, not offered. */
function Pick({ id, on, onPick, children, disabled, why, el = 'hf-pick' }) {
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
      <h5>Results for “{q}”</h5>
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
  const typed = q.trim()
  const asId = isDatasetId(typed)
  const search = useDebounced(asId ? '' : typed, 400)
  const entry = trajectoryDatasets(catalog.data).find((d) => d.id === pick) || null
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
        {!asId && !typed && <p className="rg-small rg-dim">Type owner/name, or words to search the Hub. Nothing is saved until you choose Download or Load.</p>}
        <SearchResults q={search} pick={pick} onPick={onPick} />
        <OnThisComputer pick={pick} onPick={onPick} />
        <Suggested pick={pick} onPick={onPick} catalog={catalog} />
        <Formats />
      </div>
      <div className="rg-new-main" ref={main}>
        {pick ? <HfPreview key={pick} id={pick} catalogEntry={entry} onLoaded={onLoaded} />
          : <div className="rg-new-none" data-el="hf-pick-one"><Icon name="down" size={22} /><p>Pick a dataset on the left to see its rows, licence, size and format before anything is saved.</p></div>}
      </div>
      <div className="rg-new-more2">
        <About summary="A ready sample: public SWE-agent runs" el="hf-swe-sample">
          <SweAgentImport spec={FLOW} datasets={datasets} onUse={onUse} />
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

export function ImportDoor({ tab, onTab, onUse }) {
  const ds = useDatasets()
  const idBase = useId()
  const all = ds.data || []
  const [, setQ] = useTabState(FLOW, 'hf.q', '')
  const [, setPick] = useTabState(FLOW, 'hf.pick', '')
  const preview = (id) => { setPick(id); setQ(id); onTab('hf') }
  return (
    <section className="rg-new-importd" aria-labelledby="rg-new-import-h">
      <div className="rg-new-head"><h3 className="sr-only" id="rg-new-import-h">Import a dataset</h3>
        <p className="rg-small rg-dim">Imported data is badged Imported, with its source and licence written beside it.</p></div>
      <Tabs tabs={TABS} value={tab} onChange={onTab} label="Import from" idBase={idBase} el="new-import-tabs" />
      <div role="tabpanel" aria-labelledby={`${idBase}-${tab}`} className="rg-new-tabp" data-el={`new-import-${tab}`}>
        {tab === 'benchmark' ? <Benchmark onPreview={preview} />
          : tab === 'file' ? (can('data.import') ? <ImportTrace spec={FLOW} datasets={all} onUse={onUse} /> : <Unavailable capability="data.import" what="Importing" />)
            : can('data.import') ? <HuggingFace onUse={onUse} datasets={all} /> : <HuggingFaceReadOnly />}
      </div>
    </section>
  )
}
