/* Rig · ModelTable.jsx — one harness, every model of the dataset that ran under it, as a table on Analysis › Model × harness and on the
   Overview: success under the oracle, known · unknown, mean tokens with how many runs recorded them, tasks. A model's
   name puts it in focus on the page it is drawn on. */
import { makeSpec } from './route'
import { short, fmt, tally, tokStats, conditionRuns } from './data'
import { Go, OutcomeBar, TableScroll, EntityName, Tag } from './ui'
import { Term } from './Term'
import { tokenCoverage, tokenCoverageHint } from './provenance'

const { int, frac, rate } = fmt

/** The rows: one per model of `row` that ran under harness `h` (a model never run under it has no row). */
export function modelRows(runs, row, h, oracle) {
  return row.models.map((m) => {
    const l = conditionRuns(runs, m, h)
    return { m, l, o: tally(l, oracle), tk: tokStats(l), tasks: new Set(l.map((r) => r.task)).size }
  }).filter((x) => x.l.length > 0)
}

/** `nameSpec(model)` is where a model's name goes (this page with that model in focus by default); `more` sits at the
 *  right of the heading. */
export function ModelTable({ dir, runs, row, c, oracle, nameSpec, more, className }) {
  const rows = modelRows(runs, row, c.harness, oracle)
  const to = nameSpec || ((m) => makeSpec('an', dir, 'family', short(m), c.harness))
  return (
    <section className={className ? `rg-an-mtab ${className}` : 'rg-an-mtab'} aria-label="Model performance · one harness, different models" data-el="model-performance-table">
      <div className="rg-an-sech"><h2>Model performance · one harness, different models <Tag>{c.harness}</Tag></h2>{more && <span className="rg-an-secha">{more}</span>}</div>
      {/* the table fits its box at any width: two columns step out on a phone, as they did on the old Overview */}
      <TableScroll label="Model performance under one harness" stickyCol={false}>
        <table className="rg-tbl rg-an-tbl rg-an-mtbl">
          <thead><tr><th>model</th><th className="rg-num">success</th><th className="rg-num rg-cq-hide-sm"><Term slug="known-unknown">known · unknown</Term></th>
            <th className="rg-num">mean tokens</th><th className="rg-num rg-cq-hide-sm">tasks</th></tr></thead>
          <tbody>{rows.map((x) => (
            <tr key={x.m} className={x.m === c.model ? 'sel' : undefined}>
              <td className="rg-an-mtn">
                <Go spec={to(x.m)} replace className="rg-tlink" hereTip={`${short(x.m)} · in focus`}><EntityName kind="model" id={x.m} name={short(x.m)} /></Go>
                <div className="rg-an-msub">{fmt.plural(x.l.length, 'run')}{x.m === c.model && <> · <b>in focus</b></>}</div>
              </td>
              <td className="rg-num"><b>{x.o.rate == null ? '—' : rate(x.o.rate)}</b>{x.l.length > 0 && <div className="rg-an-mbar"><OutcomeBar p={x.o.p} f={x.o.f} u={x.o.u} /></div>}</td>
              <td className="rg-num rg-cq-hide-sm">{frac(x.o.p, x.o.known)} · {int(x.o.u)}</td>
              <td className="rg-num">{x.tk.mean == null ? '—' : int(x.tk.mean)}<div className="rg-an-msub" data-hint={tokenCoverageHint(x.tk)}>{tokenCoverage(x.tk)}</div></td>
              <td className="rg-num rg-cq-hide-sm">{fmt.plural(x.tasks, 'task')}</td>
            </tr>
          ))}</tbody>
        </table>
      </TableScroll>
    </section>
  )
}
