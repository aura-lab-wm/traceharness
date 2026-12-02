/* Rig · views/new/HfLatest.jsx — "Latest on the Hub": every trajectory dataset the Hub lists, newest first
   (GET /api/hf/latest): the ones the Hub tags as agent traces and the ones whose name says traj or agent-trace.
   Sort and narrow it here, so finding one needs no visit to huggingface.co. Pages of 50, "Show more" adds one. */
import { useTabState } from '../../context'
import { useApi, fmt } from '../../data'
import { Loading, Tag, Seg } from '../../ui'
import { licenseText } from '../../../hf-api'
import { FLOW } from './flow'

export const PAGE = 50
const SORTS = [['modified', 'Newest'], ['downloads', 'Most downloaded'], ['likes', 'Most liked']]
const MATCHES = [['all', 'All'], ['tag', 'Tagged agent traces'], ['name', 'Name says traj']]
const errText = (e) => String((e && e.message) || e || 'unknown error')
const day = (s) => (s ? String(s).slice(0, 10) : 'date not stated')

/** The address of one page of the list. */
export function latestPath({ sort = 'modified', match = 'all', q = '', offset = 0, limit = PAGE } = {}) {
  const p = new URLSearchParams({ sort, match, offset: String(offset), limit: String(limit) })
  if (q) p.set('q', q)
  return '/hf/latest?' + p.toString()
}

function Page({ sort, match, q, offset, pick, onPick, Pick, last, onMore }) {
  const r = useApi(latestPath({ sort, match, q, offset }))
  if (r.error) return <p className="rg-small rg-new-warn" data-el="hf-latest-error">{r.error.status === 429 ? 'The Hub is busy for a moment.' : errText(r.error)} <button type="button" className="rg-tlink" onClick={r.reload}>Try again</button></p>
  if (!r.data) return <Loading label={offset ? 'Reading more…' : 'Reading the Hub’s list…'} />
  // an answer of another shape (an older server) lists nothing rather than breaking the door
  const list = Array.isArray(r.data.datasets) ? r.data.datasets.filter((x) => x && typeof x.id === 'string') : []
  const total = Number.isFinite(r.data.total) ? r.data.total : list.length
  const matched = r.data.matched || {}
  const more = last && offset + list.length < total
  return (
    <>
      {offset === 0 && <p className="rg-small rg-dim" data-el="hf-latest-count">{fmt.plural(total, 'dataset')}{q ? ` with “${q}” in the name` : ''}{matched.tag != null ? `: ${fmt.int(matched.tag)} tagged agent traces by the Hub, ${fmt.int(matched.name || 0)} named traj or agent-trace` : ''}{r.data.refreshed_at ? `. Read at ${String(r.data.refreshed_at).slice(11, 16)}` : ''}.</p>}
      {offset === 0 && !list.length && <p className="rg-small rg-dim">None match.</p>}
      <ul className="rg-new-picks" data-el="hf-latest-list">{list.map((x) => (
        <Pick key={x.id} id={x.id} on={pick === x.id} onPick={onPick} el="hf-latest-pick" disabled={x.gated} why={x.gated ? 'Gated: it needs an accepted agreement and a token, which this console does not use' : null}>
          <span className="rg-small rg-dim">updated {day(x.modified)}{x.downloads != null ? ` · ${fmt.int(x.downloads)} downloads` : ''}{x.size ? ` · ${x.size}` : ''} · {licenseText(x.license)}{x.gated ? ' · gated' : ''}{x.tagged ? <> · <Tag tone="acc" el="hf-tagged" tip="The Hub reads its files as agent traces">agent traces</Tag></> : null}</span>
        </Pick>))}</ul>
      {more && <p><button type="button" className="rg-btn" data-el="hf-latest-more" onClick={onMore}>Show {fmt.int(Math.min(PAGE, total - offset - list.length))} more of {fmt.int(total - offset - list.length)}</button></p>}
    </>
  )
}

export function HfLatest({ q, pick, onPick, Pick }) {
  const [sort, setSort] = useTabState(FLOW, 'hf.sort', 'modified')
  const [match, setMatch] = useTabState(FLOW, 'hf.match', 'all')
  const [pages, setPages] = useTabState(FLOW, `hf.pages:${sort}:${match}:${q}`, 1)
  return (
    <section className="rg-new-sidesec" aria-label="Latest on the Hub" data-el="hf-latest">
      <h5>Latest on the Hub</h5>
      <div className="rg-new-latest-ctl">
        <label className="rg-small">Sort <select className="rg-selc" data-el="hf-latest-sort" value={sort} onChange={(e) => setSort(e.target.value)}>
          {SORTS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
        <Seg options={MATCHES} value={match} onChange={setMatch} label="Which datasets" el="hf-latest-match" />
      </div>
      {Array.from({ length: pages }, (_, i) => (
        <Page key={i} sort={sort} match={match} q={q} offset={i * PAGE} pick={pick} onPick={onPick} Pick={Pick}
          last={i === pages - 1} onMore={() => setPages(pages + 1)} />))}
    </section>
  )
}
