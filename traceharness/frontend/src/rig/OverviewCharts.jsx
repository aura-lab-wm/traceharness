/* ====================================================================================
   Rig · OverviewCharts.jsx — the Overview's pictures of one condition:
     · TaskGrid: every task as a column of its runs (pass, fail, ungraded), grouped by the app in its name
     · GroupRates: the pass rate of each group, hardest first
     · TokenHist: tokens per run on a log scale, failed runs on top
     · WidestGaps: the tasks whose runs differ most in tokens
   Shapes come from overviewShape.js; a task opens its own page.
   ==================================================================================== */
import { useMemo } from 'react'
import { makeSpec } from './route'
import { fmt, short, verdict } from './data'
import { Go } from './ui'
import { BrandMark } from './brand/BrandMark'
import { taskGroups, tokenBins, widestGaps, groupRates } from './overviewShape'
import './OverviewCharts.css'

const { int } = fmt
/** 1.5M, 682k, 950: a token count short enough for an axis. */
export const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)))
const mark = (v) => (v === true ? 'p' : v === false ? 'f' : 'u')
const word = (v) => (v === true ? 'pass' : v === false ? 'fail' : 'ungraded')
const share = (n, of) => `${of ? (100 * n) / of : 0}%`

const Key = () => (
  <p className="rg-ov-key" data-el="grid-key"><span><i className="p" /> pass</span><span><i className="f" /> fail</span><span><i className="u" /> ungraded</span>
    <span>one column is one task, top to bottom its runs</span></p>
)

export function TaskGrid({ dir, c, t, oracle }) {
  const groups = useMemo(() => taskGroups(t.rows.map((x) => x.t)), [t])
  const byTask = useMemo(() => new Map(t.rows.map((x) => [x.t, x])), [t])
  const cs = [dir, short(c.model), c.harness]
  return (
    <div className="rg-ov-grid" data-el="task-grid">
      <Key />
      <div className="rg-ov-groups">{groups.map((g) => {
        const rows = g.tasks.map((id) => byTask.get(id))
        const clean = rows.filter((x) => x.o.p > 0 && !x.o.f && !x.o.u).length
        return (
          <div key={g.name} className="rg-ov-group" data-el="task-group">
            {g.name && <div className="rg-ov-gname"><b><BrandMark kind="app" name={g.name} />{g.name}</b><span>{fmt.of(clean, rows.length)} always pass</span></div>}
            <div className="rg-ov-cells">{rows.map((x) => (
              <Go key={x.t} link spec={makeSpec('task', ...cs, x.t)} className="rg-ov-task"
                tip={`${x.t}: ${int(x.o.p)} pass, ${int(x.o.f)} fail${x.o.u ? `, ${int(x.o.u)} ungraded` : ''}`}>
                {x.l.map((r, i) => <i key={i} className={mark(verdict(r, oracle))} />)}
                <span className="sr-only">{x.t}</span>
              </Go>
            ))}</div>
          </div>
        )
      })}</div>
    </div>
  )
}

/** The pass rate of each group of tasks, hardest first; nothing when the task names carry no groups. */
export function GroupRates({ t }) {
  const rows = useMemo(() => { const g = taskGroups(t.rows.map((x) => x.t)); return g.length > 1 ? groupRates(g, t.rows) : [] }, [t])
  if (!rows.length) return null
  return (
    <section className="rg-ds-card rg-ov-rates rg-cq" aria-label="Pass rate by app" data-el="group-rates">
      <h2 className="rg-ds-h">Pass rate by app</h2>
      <p className="rg-ds-tcount">Hardest first, over graded runs.</p>
      <ul className="rg-ov-ratel">{rows.map((r) => (
        <li key={r.name} data-hint={`${r.name}: ${fmt.frac(r.p, r.known)} graded runs pass · ${fmt.of(r.clean, r.tasks)} tasks pass every run`}>
          <span className="n"><BrandMark kind="app" name={r.name} />{r.name}</span>
          <span className="rg-ov-bar"><i style={{ width: share(r.rate || 0, 1) }} /></span>
          <span className="v rg-mono">{fmt.rate(r.rate)}</span>
        </li>
      ))}</ul>
    </section>
  )
}

/** Tokens per run in log bins, passes at the bottom and failures on top; nothing under two recorded runs. */
export function TokenHist({ list, oracle }) {
  const h = useMemo(() => tokenBins(list, oracle, 10), [list, oracle])
  if (!h) return null
  const fails = h.bins.reduce((a, b) => a + b.f, 0)
  return (
    <section className="rg-ds-card rg-ov-hist rg-cq" aria-label="Tokens per run" data-el="token-histogram">
      <h2 className="rg-ds-h">Tokens per run</h2>
      <p className="rg-ds-tcount">{fmt.plural(h.n, 'run')} with token counts, on a log scale{fails ? `; ${fmt.plural(fails, 'failed run')} on top` : ''}.</p>
      <div className="rg-ov-cols" role="img" aria-label={`Tokens per run, from ${compact(h.bins[0].lo)} to ${compact(h.bins[h.bins.length - 1].hi)}`}>
        {h.bins.map((b, i) => (
          <div key={i} className="rg-ov-col" data-hint={`${compact(b.lo)} to ${compact(b.hi)} tokens: ${int(b.p)} pass, ${int(b.f)} fail${b.u ? `, ${int(b.u)} ungraded` : ''}`}>
            <i className="f" style={{ height: share(b.f, h.max) }} /><i className="u" style={{ height: share(b.u, h.max) }} /><i className="p" style={{ height: share(b.p, h.max) }} />
          </div>
        ))}
      </div>
      <div className="rg-ov-axis rg-mono" aria-hidden="true">{h.bins.map((b, i) => <span key={i}>{i % 2 === 0 ? compact(b.lo) : ''}</span>)}</div>
    </section>
  )
}

/** The tasks whose runs differ most in tokens: each run a bar, the costliest ÷ cheapest beside them. */
export function WidestGaps({ dir, c, t, oracle }) {
  const gaps = useMemo(() => widestGaps(t.rows, oracle, 6), [t, oracle])
  if (!gaps.length) return null
  const cs = [dir, short(c.model), c.harness]
  return (
    <section className="rg-ds-card rg-ov-gaps rg-cq" aria-label="Widest gaps between runs of one task" data-el="widest-gaps">
      <h2 className="rg-ds-h">Widest gaps between runs of one task</h2>
      <p className="rg-ds-tcount">Tokens of each run. Same task, model and harness each time.</p>
      <ul className="rg-ov-gapl">{gaps.map((g) => {
        const max = Math.max(...g.runs.map((r) => r.tok))
        return (
          <li key={g.t} className="rg-ov-gap">
            <Go link spec={makeSpec('task', ...cs, g.t)} className="rg-elink n" tip={`Open ${g.t}`}>{g.t}</Go>
            <span className="runs">{g.runs.map((r, i) => (
              <span key={i} data-hint={`run ${r.rep ?? i + 1}: ${int(r.tok)} tokens, ${word(r.v)}`}><span className="rg-ov-bar"><i className={mark(r.v)} style={{ width: share(r.tok, max) }} /></span><span className="rg-mono k">{compact(r.tok)}</span></span>
            ))}</span>
            <b className="x rg-mono">{g.ratio >= 10 ? g.ratio.toFixed(0) : g.ratio.toFixed(1)}×</b>
          </li>
        )
      })}</ul>
    </section>
  )
}
