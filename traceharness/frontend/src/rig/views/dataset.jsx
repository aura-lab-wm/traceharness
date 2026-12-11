/* ====================================================================================
   Rig · views/dataset.jsx — `ds:<dir>[:<model>:<harness>]`, the dataset's Overview: Data's first page. Summary first,
   the detail one click away:
     · the dataset in chips under the title: runs, tasks, models, harnesses, its pass rate, its kind and date
     · one row of figures for the condition (pass@1 here, pooled and per task, pass@1 of the whole dataset, tasks with
       mixed runs, tokens per run, visible ≠ hidden), each with the Results page that draws it in full
     · the top three findings of the nine questions, problems first, each opening the runs behind it; the rest behind
       "All findings (n)", the unanswerable ones as one counted line, how runs fail as another
     · the runs: this condition in counts and where they came from (runner, a Hugging Face dataset, a file, an agent
       on this computer, with what it names), when they ran, the models and harnesses
     · model performance: one harness, every model
     · the condition's tasks: every task as a column of its runs, grouped by the app in its name, with how many tasks
       have a failure or an ungraded run and how many pass every run; the list with filters is Data › Tasks
     · pass rate by app, tokens per run and the widest gaps between runs of one task (OverviewCharts.jsx)
   An empty condition offers the conditions that do have runs.
   ==================================================================================== */
import { useMemo, useRef } from 'react'
import { makeSpec } from '../route'
import { useDataset, useRuns, useOutcomes, short, fmt, tally, repeatEvidence, tokStats, conditionRuns, resolveCondition, isFailureMode, verdict } from '../data'
import { DemoBanner } from '../DemoBanner'
import { useRig } from '../context'
import { Go, FailureChip, Loading, ErrorState, NotFound, Empty, Icon, failureModeOf,
  PageHeader, PanelState, Skeleton, AskingSentence, waitWords, Wb, NumberChips } from '../ui'
import { useAnswers } from './questions'
import { useTaskRows, taskCounts } from './analysis'
import { TaskGrid, GroupRates, TokenHist, WidestGaps } from '../OverviewCharts'
import { ModelTable } from '../ModelTable'
import { RecordingProvenance } from '../RecordingProvenance'
import { tokenCoverage, tokenCoverageHint } from '../provenance'
import { InfoTip } from '../Inspector'
import { Term } from '../Term'
import { isPinned, togglePin } from '../caseFile'
import { usePinToast, usePinWords } from '../ui'
import { passRates, pooledVsTaskWords } from '../passRates'
import { scopeWords, scopeDiffers } from '../scope'
import { OUTLINE_BY_ID } from '../outline'
import { useLanded, useLandedFlag } from '../landed'
import { sourceKindOf, sourceWords } from '../WorkspaceBadge'
import { KINDS, HOW, howOf, kindNote } from '../datasetInfo'
import './dataset.css'

const { int, share, frac } = fmt
/** "3,240 runs", "1 run": a count with thousands separators and the right plural. */
const count = (n, w, p) => `${int(n)} ${n === 1 ? w : p || w + 's'}`
const thisYear = new Date().getUTCFullYear()
/** "Sep 9" (the year only when it is not this one). */
const shortDate = (iso) => {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getUTCFullYear() !== thisYear && { year: 'numeric' }), timeZone: 'UTC' })
}

/* Findings, problems first: where runs fail, whether the oracles agree, whether runs of a task agree,
   what moves success, leaks and early warning; then the descriptive answers. */
const RANK = ['outcomes', 'grader', 'repeats', 'variable', 'leak', 'sentinel', 'report', 'next', 'run']
const reads0 = (num) => /^[+−-]?0(\.0+)?\s*(pp|%)?$/.test(String(num || '').trim())
export function rankFindings(results) {
  const answered = results.filter((r) => r.state === 'answered')
  const order = (r) => RANK.indexOf(r.q.id) + (reads0(r.answer.num) ? RANK.length : 0)
  return {
    ranked: [...answered].sort((a, b) => order(a) - order(b)),
    open: results.filter((r) => r.state === 'unanswered'),
    loading: results.filter((r) => r.state === 'loading').length,
  }
}
const TOP = 3
/** A counted line while the answers load: the line's own box, so the page under it holds still. Inside the findings
 *  it is a bar under the rows' "Loading findings…"; on its own it says in words what it waits for. */
const MoreWait = ({ words }) => (
  <div className="rg-ds-more-wait" aria-hidden="true"><div className="rg-ds-more"><span className="rg-ds-more-sk">
    {words ? <span className="rg-skel-cap">{words}</span> : <span className="rg-skel" />}
  </span></div></div>
)

export function FindingRow({ dir, r, i }) {
  const { q, answer } = r
  return (
    <li>
      <Go link spec={makeSpec('q', dir, q.id, 'runs')} className="rg-ds-find" el={`question-${q.id}`} tip={`${answer.short ? `${answer.short} · ` : ''}${answer.numLabel} · open the runs behind this answer`}>
        <span className="n">{i + 1}</span>
        <span className="k">{q.short}</span>
        <span className="t">{answer.short}</span>
        {/* every row the same height, so the rows that wait for it can hold its place exactly */}
        <span className="vo"><b className="v rg-mono" data-fact={`finding:${q.id}`}>{answer.num}</b>{answer.numOf ? <span className="o"><span data-el="finding-of">{answer.numOf}</span>{answer.scope && <> · <span className="sc" data-el="finding-scope">{answer.scope}</span></>}</span> : <span className="o">{'​'}</span>}</span>
        <Icon name="right" size={14} />
      </Go>
    </li>
  )
}

/** The three findings that matter most, the rest folded, the unanswerable ones, then `children` (how runs fail). */
function Findings({ dir, c, children }) {
  const A = useAnswers(dir, { model: c.model, harness: c.harness })
  const runs = A.row && typeof A.row.runs === 'number' ? `reading ${count(A.row.runs, 'run')}` : null
  const { ranked, open, loading } = rankFindings(A.results)
  // the rank is final only once every answer is in: until then the rows wait in their places, so a
  // late answer never pushes the others down
  const top = loading > 0 ? [] : ranked.slice(0, TOP), rest = ranked.slice(TOP)
  // the rows that replace the waiting rows fade in once; findings already in hand do not
  const landed = useLandedFlag(loading === 0)
  return (
    <section className="rg-ds-card rg-ds-findings rg-cq" aria-label="Findings" data-el="findings" data-wait={loading > 0 ? '' : undefined}>
      <div className="rg-ds-cardh">
        <h2 className="rg-ds-h">Findings <InfoTip label="How the findings are ranked">
          <p>The nine questions are answered from the runs; nothing is typed in. Problems come first: where runs fail, whether the oracles agree, whether runs of one task agree, what moves success, leaks and early warning. A finding whose number reads zero goes after the rest. Each row opens the runs behind its answer.</p>
        </InfoTip></h2>
        <Go spec={makeSpec('q', dir)} className="rg-tlink rg-ds-cardgo" el="all-questions-line">All nine questions →</Go>
      </div>
      <ol className={landed ? 'rg-ds-finds rg-landed' : 'rg-ds-finds'} data-el="question-stack">
        {top.map((r, i) => <FindingRow key={r.q.id} dir={dir} r={r} i={i} />)}
        {/* while answers land, the top rows keep their places, so nothing under them moves; the first waiting row says
            what it waits for, and each is drawn with a finding row's own cells, so it is as tall as the row it waits for */}
        {loading > 0 && Array.from({ length: TOP }, (_, i) => (
          <li key={'wait' + i} className="rg-ds-find-wait" aria-hidden={i ? 'true' : undefined}>
            <span className="rg-ds-find rg-ds-find-ph">
              <span className="n" />
              <span className="k">{i === 0 ? <span className="rg-skel-cap" role="status">{waitWords('Loading findings', runs)}</span> : <span className="rg-skel rg-q-skel" />}</span>
              <span className="t" />
              <span className="vo"><b className="v rg-mono">{'​'}</b><span className="o">{'​'}</span></span>
              <Icon name="right" size={14} />
            </span>
          </li>))}
      </ol>
      {/* one counted line under the rows, drawn while it waits as the line it stands for */}
      {loading > 0 ? <MoreWait /> : rest.length > 0 ? (
        <details className={landed ? 'rg-ds-more rg-landed' : 'rg-ds-more'} data-el="collapsed-line">
          <summary>All findings ({ranked.length}) · <span className="rg-ds-act">show {rest.length} more</span></summary>
          <ol className="rg-ds-finds" start={TOP + 1}>{rest.map((r, i) => <FindingRow key={r.q.id} dir={dir} r={r} i={TOP + i} />)}</ol>
        </details>
      ) : <p className={landed ? 'rg-ds-more-none rg-landed' : 'rg-ds-more-none'} data-el="collapsed-line-none">{ranked.length ? `All ${fmt.plural(ranked.length, 'finding')} are shown above` : 'None of the nine questions has an answer here'}</p>}
      {loading > 0 ? <MoreWait words="Checking which questions cannot be answered here…" /> : open.length > 0 ? (
        <details className={landed ? 'rg-ds-more rg-landed' : 'rg-ds-more'} data-el="collapsed-line unanswered">
          <summary>{fmt.plural(open.length, 'question')} cannot be answered here · <span className="rg-ds-act">why</span></summary>
          <ul className="rg-ds-why">{open.map((r) => (
            <li key={r.q.id} data-el={`question-${r.q.id}`}><Go spec={makeSpec('q', dir, r.q.id)} className="rg-tlink">{r.q.short}</Go>: {r.reason}</li>
          ))}</ul>
        </details>
      ) : <p className={landed ? 'rg-ds-more-none rg-landed' : 'rg-ds-more-none'} data-el="collapsed-line-none">Every one of the nine questions is answered here</p>}
      {children}
    </section>
  )
}

/** label over a mono value, "—" when missing; the explanation behind the "i"; `to` is the Results page that draws
 *  the figure in full. `show` draws the label with its glossary words (Term) where the plain `label` names the "i". */
function Stat({ label, show, info, el, value, unit, pair, sub, fact, scope, to, toWords }) {
  return (
    <div className="rg-ds-stat" data-el={el}>
      <span className="rg-ds-statk">{show || label}{info && <InfoTip label={`About ${label}`}>{info}</InfoTip>}</span>
      {scope && <span className="rg-scope" data-el={el === 'dataset-pass1' ? 'figure-scope scope-tag' : 'figure-scope'}>{scope}</span>}
      <span className="rg-ds-statv"><span data-fact={fact}>{value == null || value === '' ? '—' : value}</span>{unit && value != null && <small>{unit}</small>}</span>
      {(pair || sub) && <span className="rg-ds-statm">{pair}{pair && sub ? <span aria-hidden="true"> · </span> : null}{sub && <span className="rg-ds-stats-sub">{sub}</span>}</span>}
      {to && <Go spec={to} className="rg-tlink rg-ds-statgo" el="figure-home" tip={`Drawn in full in ${toWords}`}><span className="sr-only">{toWords}</span><span aria-hidden="true">→</span></Go>}
    </div>
  )
}

/** The runs: this condition in counts, then where they came from, from the folder's own record
 *  (backend/dataset_meta.py source_of): the source in words and what it names, when the runs of this condition ran,
 *  the models and harnesses. */
function Runs({ dir, row, c, d, all, oracle }) {
  const kind = sourceKindOf(row, null)
  const o = row.sourceOrigin || {}
  const from = sourceWords(kind, o)
  const whole = d.list.length === all
  const facts = [
    ['source', from ? <>{KINDS[kind] ? KINDS[kind].short : 'Recorded'} · {from}</> : <span className="rg-mute">not recorded</span>],
    o.url && ['address', <span className="rg-mono rg-break">{o.url}</span>],
    o.license && ['licence', o.license],
    o.attribution && ['attribution', o.attribution],
    o.adapter && kind !== 'imported' && ['adapter', <span className="rg-mono">{o.adapter}</span>],
    o.file && ['file', <span className="rg-mono rg-break">{o.file}</span>],
    o.fetched_at && ['fetched', shortDate(o.fetched_at) || o.fetched_at],
    ['ran', d.first ? <>{shortDate(d.first) || d.first}{d.last && shortDate(d.last) !== shortDate(d.first) ? <> – {shortDate(d.last) || d.last}</> : null}</> : <span className="rg-mute">not recorded</span>],
    ['models', <span className="rg-mono">{row.models.map(short).join(', ') || '—'}</span>],
    ['harnesses', <span className="rg-mono">{row.harnesses.join(', ') || '—'}</span>],
    ['folder', <span className="rg-mono">data/runs/{dir}</span>],
  ].filter(Boolean)
  return (
    <section className="rg-ds-card rg-ds-runs rg-cq" aria-label="Where the runs came from" data-el="overview-provenance"><div className="rg-ds-runb">
      <div className="rg-ds-rungrp" data-el="overview-counts">
        <h2 className="rg-ds-h">This condition</h2>
        <div className="rg-ds-counts" role="group" aria-label="This condition in counts">
          <Stat el="overview-runs" label="Runs here" fact="runs-condition" scope={scopeWords({ kind: 'cell', model: c.model, harness: c.harness })} value={int(d.list.length)}
            sub={<span className="rg-mono">{whole ? <>all of <Wb>{dir}</Wb></> : <>of {count(all, 'run')} in <Wb>{dir}</Wb></>}</span>} />
          <Stat el="overview-tasks" label="Tasks" fact="tasks-condition" scope={scopeWords({ kind: 'cell' })} value={int(d.tasks.length)}
            sub={<span className="rg-mono">{d.perMin === d.perMax ? count(d.perMin, 'run') : `${int(d.perMin)}–${int(d.perMax)} runs`} per task</span>} />
          <Stat el="overview-graded" label={`Graded by the ${oracle} oracle`} fact="graded-condition" scope={scopeWords({ kind: 'cell' })} value={int(d.o.known)} unit={`/ ${count(d.list.length, 'run')}`}
            sub={<span className="rg-mono">{count(d.o.u, 'run')} without a grade</span>}
            info={<p>A run with no grade under the {oracle} oracle stays Ungraded, never Fail; Analysis counts rates over the graded runs only.</p>} />
          <Stat el="overview-tokens" label="Token counts" show={<Term slug="usage-recorded">Token counts</Term>} fact="tokens-recorded" scope={scopeWords({ kind: 'cell' })}
            value={int(d.tk.rec)} unit={`/ ${count(d.tk.n, 'run')}`}
            sub={<span className="rg-mono" data-hint={tokenCoverageHint(d.tk)}>{d.tk.estimated ? `${int(d.tk.estimated)} of them estimated, not counted` : tokenCoverage(d.tk).replace(/^token counts for /, 'recorded for ')}</span>} />
        </div>
      </div>
      <div className="rg-ds-rungrp">
        <h2 className="rg-ds-h">Where the runs came from</h2>
        <dl className="rg-ds-prov">{facts.map(([k, v]) => <div key={k} className="rg-ds-provrow"><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </div>
    </div></section>
  )
}

/** How failed runs failed: one counted line that opens this condition and the whole dataset side by side. */
function HowRunsFail({ dir, d, oracle }) {
  const out = useOutcomes(dir)
  const modeRows = Object.entries(d.modes).sort((a, b) => b[1] - a[1])
  // the hidden oracle reads the whole dataset from /api/outcomes; another oracle counts the runs it grades
  const fromRuns = oracle !== 'hidden'
  const dsFailures = fromRuns ? d.dsFailed : out.data ? out.data.failures : null
  const dsModes = fromRuns ? Object.entries(d.dsModes).sort((a, b) => b[1] - a[1])
    : out.data ? Object.entries(out.data.counts || {}).filter(([k, v]) => isFailureMode(k) && v > 0).sort((a, b) => b[1] - a[1]) : []
  return (
    <details className="rg-ds-more rg-ds-fail" data-el="failure-mode-summary">
      <summary>How runs fail{modeRows.length ? `: ${modeRows[0][0].replace(/_/g, ' ')} ×${int(modeRows[0][1])} here` : ''}{dsFailures != null ? ` · ${fmt.plural(dsFailures, 'failure')} in the dataset` : ''} · graded by the {oracle} oracle · <span className="rg-ds-act">show</span></summary>
      <div className="rg-grid rg-g2" data-panes>
        <div className="rg-ds-modes"><div className="rg-lbl">This <Term slug="condition">condition</Term></div>
          {modeRows.length ? <ul className="rg-ds-mlist">{modeRows.map(([m, n]) => <li key={m}><FailureChip mode={m} dir={dir} /><span className="rg-mono rg-small">×{int(n)}</span></li>)}</ul>
            : <p className="rg-small rg-dim">No run in this condition failed the {oracle} oracle.</p>}</div>
        <div className="rg-ds-modes"><div className="rg-lbl">Whole dataset{dsFailures != null ? ` · ${fmt.plural(dsFailures, 'failure')}` : ''}</div>
          {out.error && !fromRuns ? <PanelState kind="error" title="The failure modes did not load" onRetry={out.reload}>{out.error.message}</PanelState>
            : dsFailures == null ? <Skeleton lines={3} label="Reading the failure modes" />
              : dsModes.length ? <ul className="rg-ds-mlist">{dsModes.map(([m, n]) => <li key={m}><FailureChip mode={m} dir={dir} /><span className="rg-mono rg-small">{int(n)} · {share(n / dsFailures)} of failures</span></li>)}</ul>
                : <p className="rg-small rg-dim">No failures recorded.</p>}
          <Go spec={makeSpec('q', dir, 'outcomes')} className="rg-tlink rg-hit rg-ds-more">How do runs fail? →</Go></div>
      </div>
    </details>
  )
}

/** Every task of the condition as a column of its runs, with how many need a look; the list is Data › Tasks. */
function Tasks({ dir, c, t, oracle }) {
  const cs = [dir, short(c.model), c.harness]
  const all = makeSpec('tasks', ...cs)
  const { nClean } = taskCounts(t, oracle)
  const nOpen = t.rows.length - nClean
  return (
    <section className="rg-ds-card rg-ds-tasks rg-cq" aria-label="The tasks of this condition" data-el="where-to-look-next">
      <div className="rg-ds-cardh">
        <h2 className="rg-ds-h">Every task, run by run <InfoTip label="About the task grid"><p>Every task of this condition: one column is one task, and each square in it is one run, top to bottom in the order they ran. A column opens the task with all its runs. Data › Tasks lists them with filters, worst first.</p></InfoTip></h2>
        <Go spec={all} className="rg-tlink rg-ds-cardgo" el="explore-trajectories-cta">Data › Tasks, as a list →</Go>
      </div>
      <p className="rg-ds-tcount" data-el="tasks-count">{nOpen ? `${count(nOpen, 'task')} with a failure or an ungraded run` : <>Every task of this <Term slug="condition">condition</Term> passes every graded run</>}{nClean > 0 && nOpen > 0 ? ` · ${count(nClean, 'task')} ${nClean === 1 ? 'passes' : 'pass'} every run` : ''}</p>
      <TaskGrid dir={dir} c={c} t={t} oracle={oracle} />
    </section>
  )
}

function Overview({ dir, c, row }) {
  const { oracle, openTab } = useRig()
  const R = useRuns(dir)
  const d = useMemo(() => {
    if (!R.data) return null
    const list = conditionRuns(R.data, c.model, c.harness)
    const o = tally(list, oracle)
    const all = tally(R.data, oracle)
    const tasks = [...new Set(list.map((r) => r.task))].sort()
    const per = tasks.map((t) => list.filter((r) => r.task === t).length)
    const mixed = tasks.filter((t) => { const x = tally(list.filter((r) => r.task === t), oracle); return x.p && x.f })
    const both = list.filter((r) => r.vis != null && r.hid != null)
    const dis = both.filter((r) => r.vis !== r.hid)
    const visOnly = dis.filter((r) => r.vis && !r.hid).length
    // failure modes follow the oracle: under strengthened a hidden pass that fails the extra cases is its own mode
    const countModes = (runs) => { const m = {}; for (const r of runs) { const k = failureModeOf(r, oracle); if (k) m[k] = (m[k] || 0) + 1 } return m }
    const when = list.map((r) => r.started).filter(Boolean).sort()
    return { list, o, all, tasks, perMin: per.length ? Math.min(...per) : 0, perMax: per.length ? Math.max(...per) : 0, mixed, repeats: repeatEvidence(list, oracle),
      both, dis, visOnly, tk: tokStats(list), modes: countModes(list), dsModes: countModes(R.data), dsFailed: R.data.filter((r) => verdict(r, oracle) === false).length,
      rates: passRates(list, oracle), first: when[0] || null, last: when[when.length - 1] || null }
  }, [R.data, c.model, c.harness, oracle])
  const t = useTaskRows(R.data, c, oracle)
  if (R.error) return <ErrorState error={R.error} onRetry={R.reload} what={`The run index of ${dir}`} />
  if (!d || !t) return <Loading label={`Reading /api/results/${dir}/runs…`} />
  if (!d.list.length) {
    return (
      <section className="rg-ds-cond rg-ds-none" aria-label="Condition overview">
        <Empty title="No runs in this condition." actions={[{ label: 'New workspace', spec: 'new' }]}>
          {short(c.model)} was not run under {c.harness} in {dir}. Pick a model and harness that were, below.
        </Empty>
        <WhatWasRun dir={dir} runs={R.data} oracle={oracle} open={(m, h) => openTab(makeSpec('ds', dir, short(m), h), { replace: true })} />
      </section>
    )
  }
  const res = (view) => makeSpec('an', dir, view, short(c.model), c.harness)
  // every task with as many graded runs: pooled is per task, one figure
  const same = d.rates.perTask != null && d.rates.known > 0 && d.rates.minRuns === d.rates.maxRuns
  const whole = d.list.length === R.data.length
  // the two pass@1 beside each other: one sentence on why they differ
  const differs = scopeDiffers({ cellRuns: d.list.length, allRuns: R.data.length, models: row.models.length, harnesses: row.harnesses.length })
  const notes = [!whole && differs && <p key="s" className="rg-ds-pooled" data-el="scope-differs">{differs}</p>,
    d.rates.known > 0 && !same && <p key="p" className="rg-ds-pooled" data-el="pooled-vs-task">{pooledVsTaskWords(d.rates)}</p>].filter(Boolean)
  return (<section className="rg-ds-cond" aria-label="Condition overview">
    <div className="rg-ds-figs">
    <div className="rg-ds-stats" data-el="overview-stats" role="group" aria-label="This condition in numbers">
      <Stat el="success-rate" label="pass@1 here" show={<><Term slug="pass-k-pass-k">pass@1</Term> here</>} fact="pass1-condition" scope={scopeWords({ kind: 'cell', model: c.model, harness: c.harness })} value={d.o.rate == null ? null : (d.o.rate * 100).toFixed(1)} unit={d.rates.perTask != null && !same ? <>% <Term slug="pooled">pooled</Term></> : '%'}
        pair={same ? <span className="rg-ds-statp" data-el="pooled-equals-task"><Term slug="pooled">pooled</Term> = per task · {fmt.plural(d.rates.minRuns, 'graded run')} each</span>
          : d.rates.perTask != null && <span className="rg-ds-statp"><b data-fact="pass1-condition-task">{(d.rates.perTask * 100).toFixed(1)}%</b> per task</span>}
        sub={<span className="rg-mono">{frac(d.o.p, d.o.known)} known · {count(d.rates.tasks, 'task')}{whole ? <> · all of {dir}</> : null}</span>}
        to={res('outcomes')} toWords="Analysis › Outcomes"
        info={<>
          <p>{short(c.model)} under {c.harness}, graded by the {oracle} oracle: {int(d.o.p)} Pass, {int(d.o.f)} Fail, {int(d.o.u)} Ungraded. {d.o.u ? `${fmt.plural(d.o.u, 'ungraded run')} excluded from the rate.` : 'No ungraded runs here.'}</p>
          <p>Pooled = passes ÷ graded runs ({int(d.o.p)} ÷ {int(d.o.known)}). Per task = the mean over tasks of each task’s passes ÷ its graded runs, under the {oracle} oracle: the estimator behind the pass@1 of Outcomes and the report card, which always grade by the hidden oracle.</p>
          <p data-el="descriptive-disclaimer">Descriptive comparisons of recorded runs, not causal rankings. Rates are over known grades; the denominator is always shown.</p>
        </>} />
      {!whole && <Stat el="dataset-pass1" label={`pass@1, all of ${dir}`} show={<>pass@1, all of <Wb>{dir}</Wb></>} fact="pass1-dataset" value={d.all.rate == null ? null : (d.all.rate * 100).toFixed(1)} unit="%"
        scope={scopeWords({ kind: 'pooled', models: row.models.length, harnesses: row.harnesses.length })}
        sub={<span className="rg-mono">{frac(d.all.p, d.all.known)} known</span>} to={res('judge')} toWords="Analysis › Judge & integrity"
        info={<p>Every run of {dir}, all {fmt.plural(row.models.length, 'model')} and {fmt.plural(row.harnesses.length, 'harness', 'harnesses')} pooled, graded by the {oracle} oracle. It is not this condition's rate.</p>} />}
      <Stat el="mixed-outcomes-count" label="Tasks with mixed runs" fact="mixed-tasks" scope={scopeWords({ kind: 'cell' })} value={d.repeats.rate == null ? 'Unavailable' : int(d.repeats.mixed)}
        unit={d.repeats.rate == null ? null : <>/ {int(d.repeats.eligible)} <Term slug="eligible">eligible</Term> tasks</>} to={res('outcomes')} toWords="Analysis › Outcomes"
        info={<><p>Same condition, some graded runs pass and others fail.</p><p>{d.repeats.coverage}</p>{d.mixed.length > 0 && <p className="rg-mono">{d.mixed.slice(0, 3).join(' · ')}</p>}</>} />
      <Stat el="mean-tokens" label={`Tokens per run${d.tk.estimated ? ', some estimated' : ''}`} fact="tokens-per-run" scope={scopeWords({ kind: 'cell' })} value={d.tk.mean == null ? null : int(d.tk.mean)}
        to={res('family')} toWords="Analysis › Model × harness"
        info={<><p className="rg-mono" data-hint={tokenCoverageHint(d.tk)}>{tokenCoverage(d.tk)}</p><p>The mean of input and output tokens over the runs that recorded them. Not a savings estimate.</p></>} />
      <Stat el="visible-hidden-disagreements" label="Visible ≠ hidden" fact="vis-hid" scope={scopeWords({ kind: 'cell' })} value={int(d.dis.length)} unit={`/ ${int(d.both.length)} runs with both grades`}
        to={res('judge')} toWords="Analysis › Judge & integrity"
        info={<p>{int(d.visOnly)} passed the visible oracle and not the hidden one. {fmt.plural(d.list.length - d.both.length, 'run')} {d.list.length - d.both.length === 1 ? 'lacks' : 'lack'} one of the two grades.</p>} />
    </div>
    {notes.length > 0 && <details className="rg-ds-more" data-el="rates-differ">
      <summary>The pass rates above differ · <span className="rg-ds-act">why</span></summary><div className="rg-ds-notes">{notes}</div></details>}
    </div>
    {/* the side column: it stays in view while the task list beside it scrolls, so no empty band opens under it */}
    <div className="rg-ds-rail" data-el="overview-rail">
    <Findings dir={dir} c={c}><HowRunsFail dir={dir} d={d} oracle={oracle} /></Findings>
    {row.harnesses.includes(c.harness) && <ModelTable dir={dir} runs={R.data} row={row} c={c} oracle={oracle} className="rg-ds-card rg-ds-models rg-cq"
      nameSpec={(m) => makeSpec('ds', dir, short(m), c.harness)}
      more={<Go spec={res('family')} className="rg-tlink rg-ds-cardgo" el="figure-home">Every harness: Analysis › Model × harness →</Go>} />}
    <Runs dir={dir} row={row} c={c} d={d} all={R.data.length} oracle={oracle} />
    </div>
    <div className="rg-ds-main rg-cq" data-el="overview-main">
      <Tasks dir={dir} c={c} t={t} oracle={oracle} />
      <div className="rg-ov-pair"><GroupRates t={t} /><TokenHist list={d.list} oracle={oracle} /></div>
      <WidestGaps dir={dir} c={c} t={t} oracle={oracle} />
    </div>
  </section>)
}

/** What was run: one line per model, with only the harnesses it ran under, each with its runs and pass rate under
 *  the oracle and one click to open it. No slot for a pair that never ran. One pass over the runs. */
function WhatWasRun({ dir, runs, oracle, open }) {
  const ran = useMemo(() => {
    const cells = new Map()
    for (const r of runs) {
      const k = r.model + '\u0000' + r.harness
      if (!cells.has(k)) cells.set(k, { m: r.model, h: r.harness, list: [] })
      cells.get(k).list.push(r)
    }
    const byModel = new Map()
    for (const x of cells.values()) {
      if (!byModel.has(x.m)) byModel.set(x.m, [])
      byModel.get(x.m).push(x)
    }
    return [...byModel.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([m, xs]) => [m, xs.sort((a, b) => (a.h < b.h ? -1 : 1))])
  }, [runs])
  return (
    <div className="rg-ds-ran" data-el="what-was-run" role="group" aria-label={`What was run in ${dir}`}>
      <h3 className="rg-ds-ranh">What was run in {dir}</h3>
      <ul className="rg-ds-ranl">{ran.map(([m, xs]) => (
        <li key={m} className="rg-ds-ranrow"><span className="rg-ds-ranm">{short(m)}</span>
          <span className="rg-ds-ranhs">{xs.map((x) => {
            const o = tally(x.list, oracle)
            return (
              <button key={x.h} type="button" className="rg-ds-rancell" aria-label={`${short(m)} under ${x.h}`} onClick={() => open(m, x.h)}>
                <span className="rg-mono">{x.h}</span> · <b>{int(x.list.length)}</b> {x.list.length === 1 ? 'run' : 'runs'}
                {o.rate != null && <span className="rg-mute"> · {fmt.rate(o.rate)} pass</span>}
              </button>
            )
          })}</span></li>
      ))}</ul>
    </div>
  )
}

/** The dataset in chips under the title: runs, tasks, models, harnesses and its pooled pass rate, then how it came
 *  to be and its date. The sentence they replace is read out and shown on hover, word for word. */
function DatasetChips({ row }) {
  const note = kindNote(row)
  const kind = `${HOW[howOf(row)].label}${note ? ` · ${note}` : ''}`
  const date = shortDate(row.updated) || 'not recorded'
  const m = row.models.length, h = row.harnesses.length
  const sentence = `${kind} · ${count(row.runs, 'run')} · ${count(m, 'model')} · ${count(h, 'harness', 'harnesses')} · ${count(row.tasks.length, 'task')} · updated ${date}`
  const pooled = m > 1 || h > 1 ? `pooled over all ${count(m, 'model')} and ${count(h, 'harness', 'harnesses')}` : 'of its one model and harness'
  const passWords = row.pass_rate == null ? '' : ` Pass: the hidden-oracle pass rate among known grades, ${pooled}.`
  return (
    <NumberChips el="dataset-stats" className="rg-ds-nums" words={sentence} hint={`${sentence}.${passWords}${row.updated ? ` Updated ${row.updated}.` : ' The dataset has no recorded date.'}`}
      items={[
        { n: int(row.runs), word: row.runs === 1 ? 'run' : 'runs' },
        { n: int(row.tasks.length), word: row.tasks.length === 1 ? 'task' : 'tasks' },
        { n: int(m), word: m === 1 ? 'model' : 'models' },
        { n: int(h), word: h === 1 ? 'harness' : 'harnesses' },
        row.pass_rate != null && { n: fmt.pct(row.pass_rate), word: 'pass' },
      ]}
      tail={<>{kind} · <span className="rg-ds-upd">updated {date}</span></>} />
  )
}

function Dataset({ spec, args }) {
  const [dir, m, h] = args
  const ds = useDataset(dir)
  const R = useRuns(dir)
  const { conditionFor, oracle } = useRig()
  const pinToast = usePinToast()
  const pinWords = usePinWords()
  // what replaces the page's wait fades in once (a page reached with its data in hand does not)
  const col = useRef(null)
  useLanded(col)
  if (ds.error) return <ErrorState error={ds.error} onRetry={ds.reload} what="The dataset index (/api/overview)" />
  if (ds.missing) return <NotFound spec={spec} detail={`There is no dataset “${dir}” in data/runs on this machine.`} />
  if (!ds.data) return <Loading label="Reading /api/overview…" />
  const row = ds.data
  const mem = conditionFor(dir)
  const c = resolveCondition(row, m || mem.model, h || mem.harness)
  const cs = [dir, short(c.model), c.harness]
  const pinItem = { id: `cell:${dir}:${c.model}:${c.harness}`, kind: 'cell', label: `${short(c.model)} · ${c.harness} · ${dir}`, value: `${oracle} oracle`, spec: makeSpec('ds', ...cs), dir, model: c.model, harness: c.harness }
  const pinned = isPinned(pinItem.id)
  return (
    <div className="rg-dpad rg-ds" ref={col}>
      <DemoBanner dir={dir} row={row} />
      <PageHeader el="dataset-head" title="Overview" subtitle={OUTLINE_BY_ID.overview.q}
        meta={<DatasetChips row={row} />}
        context={<AskingSentence dir={dir} model={c.model} harness={c.harness} />}
        more={[
          { label: pinned ? 'Unpin this condition' : `Pin this condition to ${pinWords.place}`, onClick: () => { togglePin(pinItem); pinToast(pinItem, pinned) } },
          { label: 'Every model under every harness: Analysis › Model × harness', spec: makeSpec('an', dir, 'family', ...cs.slice(1)) },
          { label: 'Where the tokens go: Analysis › Tokens', spec: makeSpec('an', dir, 'tokens', ...cs.slice(1)) },
          { label: 'All nine questions as a page', spec: makeSpec('q', dir), el: 'all-questions' },
        ]} />
      <Overview dir={dir} c={c} row={row} />
      <RecordingProvenance runs={R.data} />
    </div>
  )
}

export const views = {
  ds: {
    tag: 'exp',
    title: (a) => (a[1] ? `${a[0]} · ${a[1]}` : a[0] || 'dataset'),
    ctx: (a) => ({ dir: a[0], model: a[1] || null, harness: a[2] || null }),
    crumbs: (a) => [[a[0], a[1] ? makeSpec('ds', a[0]) : null], ...(a[1] ? [[`${a[1]} · ${a[2] || ''}`]] : [['Overview']])],
    retarget: (a, c) => makeSpec('ds', c.dir, short(c.model), c.harness),
    render: Dataset,
  },
}
