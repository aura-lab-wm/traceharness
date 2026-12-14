/* Rig · views/blocks.jsx — build a harness from blocks and run it.
   A live model needs a key typed into this page. The key stays in component
   state and is sent only on Run. It is not written into the tab store.
   Build keeps its own editor and its own launcher. Customize (blocks:customize, the Minimal harness's
   way on) opens One run › Advanced settings, which shows the same settings (harnessSections.jsx). */
import { useEffect, useState } from 'react'
import { useJobs, useOverview } from '../data'
import { DatasetChoice, LAB, keptChoice } from '../machine/TaskSource'
import { HarnessSections, fullStack } from '../harnessSections'
import { api } from '../../api'
import { HarnessJson } from '../HarnessJson'
import { PausedRuns, usePausedCount } from '../PausePanel'
import { Btn, ErrorState, Go, Loading, Modal, Note, PageHeader } from '../ui'
import { EvidenceOrigin, evidenceOrigin, withEvidenceOrigin } from '../shallowEvidence'
import { HarnessNav } from '../harnessWorkspace'
import { fieldIssues } from '../harnessFields'
import { HarnessComposer } from './harness-composer'
import './blocks.css'
import { standInName } from '../harnessNames'

function Blocks({ args } = {}) {
  const [catalog, setCatalog] = useState(null)
  const [toolDefs, setToolDefs] = useState([])
  const [toolVariants, setToolVariants] = useState({})
  const [blocks, setBlocks] = useState(null)
  const [blank, setBlank] = useState([])
  const [cleared, setCleared] = useState(null)
  const [preset, setPreset] = useState('')
  const [model, setModel] = useState('mock')
  const [basis, setBasis] = useState('')
  const [from, setFrom] = useState(keptChoice)
  const [task, setTask] = useState(null)
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [compiled, setCompiled] = useState(null)
  const [job, setJob] = useState(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [revision, setRevision] = useState(0)
  const [showJson, setShowJson] = useState(false)
  // a run started here that stopped to ask: said in the run bar, which stays in view as the page scrolls
  const waiting = usePausedCount(!!job)
  // the launch answer says "queued"; the jobs list says what the job is doing now
  const jobs = useJobs()
  const jobNow = job && (jobs.data.jobs.find((j) => j.id === job.job.id) || job.job)
  const ov = useOverview()

  useEffect(() => {
    let live = true
    setLoadError(null)
    Promise.all([api('/blocks/catalog'), api('/blocks/palette')]).then(([cat, pal]) => {
      if (!live) return
      setCatalog(cat.harnesses)
      setToolDefs(pal.tool_defs || (pal.tools || []).map((name) => ({ name, description: '', inputs: [] })))
      setToolVariants(pal.tool_variants || {})
      setBlank(pal.blank || [])
      setBlocks(fullStack(pal.blank || []))
    }).catch((e) => { if (live) setLoadError(e) })
    return () => { live = false }
  }, [revision])
  // the "back to blank" note belongs to the stack it describes; any later edit clears it
  useEffect(() => { setCleared((note) => (note && blocks !== note.blocks ? null : note)) }, [blocks])

  const defaults = Object.fromEntries(blank.map((b) => [b.type, b]))
  function blankStack() {
    const next = fullStack(blank)
    setBlocks(next)
    setPreset(''); setBasis(''); setModel('mock'); setJob(null); setError('')
    setCleared({ blocks: next, text: 'Back to the blank stack: the default settings, no preset, model mock.' })
  }
  function loadPreset(id) {
    const row = (catalog || []).find((r) => r.id === id)
    if (!row) return
    setPreset(id)
    setBlocks(fullStack(row.blocks.map((b) => ({ ...b, names: b.names ? [...b.names] : b.names })), defaults))
    setModel(row.default_model)
    setBasis(row.default_basis)
    setJob(null)
    setError('')
  }
  function onChange(type, next) {
    setBlocks((cur) => cur.map((b) => (b.type === type ? next : b)))
    setPreset('')
  }

  useEffect(() => {
    if (!blocks || !blocks.length) { setCompiled(null); return }
    const issues = fieldIssues(blocks)
    if (issues.length) { setCompiled({ ok: false, errors: issues, warnings: [] }); return }
    let cancel = false
    const controller = new AbortController()
    setCompiled(null)
    const body = { blocks }
    if (preset) body.preset_id = preset
    api('/blocks/compile', { method: 'POST', body, signal: controller.signal })
      .then((res) => { if (!cancel) setCompiled(res) })
      .catch((e) => { if (!cancel) setCompiled({ ok: false, errors: [String(e.message || e)], warnings: [] }) })
    return () => { cancel = true; controller.abort() }
  }, [blocks, preset])

  // the dataset and task, picked as on a machine's page; any dataset brought in runs here too
  const every = (ov.data && ov.data.tasks) || []
  const chosenSet = from && every.some((t) => (t.set || LAB) === from) ? from : null
  const tasksIn = chosenSet ? every.filter((t) => (t.set || LAB) === chosenSet) : []
  const current = task && tasksIn.some((t) => t.id === task) ? task : tasksIn[0]?.id || null
  const models = [...new Set(['mock', ...(catalog || []).map((r) => r.default_model).filter(Boolean)])]
  const liveModel = model !== 'mock' && !model.startsWith('mock')
  const missingKey = liveModel && !key.trim()
  const stackBroken = !compiled?.ok || (blocks && fieldIssues(blocks).length > 0)
  const why = !current ? 'Choose a dataset and a task to run on.' : missingKey ? 'Paste your own LLM key. The lab does not keep one for you.'
    : stackBroken ? (compiled?.errors || ['Checking the settings…']).join(' ') : ''

  async function run() {
    setBusy(true)
    setError('')
    setJob(null)
    try {
      const body = { blocks, model, task: current, repeats: 1 }
      if (preset) body.preset_id = preset
      if (key.trim()) body.api_key = key.trim()
      const res = await api('/blocks/run', { method: 'POST', body })
      setJob(res)
      jobs.reload()
      setKey('')
    } catch (e) {
      setError(String(e.message || e))
    } finally {
      setBusy(false)
    }
  }

  if (loadError) return <><ErrorState error={loadError} what="The harness builder" onRetry={() => setRevision((n) => n + 1)} /></>
  if (!blocks) return <Loading label="Reading the harness catalog…" />

  return (
    <div className="rg-dpad rg-harness rg-build" data-el="harness-builder">
      <HarnessNav active="custom" args={args} />
      <PageHeader title="Build a harness"
        subtitle="Set what the agent is told, which tools it has, what it may do and when it stops; then run it on a task."
        lede="This lab runs the harness. A live model uses a key you paste here. The key is not saved."
        actions={<button type="button" className="rg-btn" data-el="harness-json-open" onClick={() => setShowJson(true)}>Harness JSON</button>} />
      <EvidenceOrigin args={args} />
      <div className="rg-row rg-wrap" data-el="harness-catalog" role="group" aria-labelledby="rg-blk-presets">
        <span className="rg-small rg-dim" id="rg-blk-presets">Start from a preset:</span>
        {(catalog || []).map((row) => (
          <button type="button" key={row.id} className={preset === row.id ? 'rg-btn pri' : 'rg-btn'} aria-pressed={preset === row.id} onClick={() => loadPreset(row.id)}>
            {standInName(row.name)}
          </button>
        ))}
        <span className="rg-small rg-dim">or</span>
        <button type="button" className="rg-btn" data-el="blank-stack" onClick={blankStack}>Blank stack</button>
        {cleared && <span className="rg-small" role="status" data-el="blank-stack-done">{cleared.text}</span>}
      </div>
      <p className="rg-small rg-dim" data-el="harness-starts">Or start another way: <Go spec="shallowWizard" className="rg-tlink">Answer six questions</Go>{' · '}
        <Go spec="shallowCards" className="rg-tlink">Change only an app's prompt</Go></p>
      <p className="rg-small rg-mute" data-el="copy-not-app">A preset is TraceHarness's approximation of an app, built from the same seven tools, not the app itself. Your installed apps run from One run (“— your installed app”).</p>
      {preset && basis && <Note>{basis}{catalog.find((r) => r.id === preset)?.same_loop_as?.length ? ` Same harness as ${catalog.find((r) => r.id === preset).same_loop_as.join(', ')}.` : ''}</Note>}

      <section className="rg-build-run" data-el="harness-runbar" aria-label="Run this harness">
        <label className="rg-fld rg-build-model">Model
          <input className="rg-inp" list="rg-build-models" value={model} onChange={(e) => { setModel(e.target.value); setBasis('') }} spellCheck={false} />
          <datalist id="rg-build-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
        <div className="rg-fld rg-build-dataset"><span>Dataset</span>
          <DatasetChoice tasks={every} value={chosenSet} disabled={busy} onChange={(id) => { setFrom(id); setTask(null) }} /></div>
        {chosenSet && <label className="rg-fld rg-build-task">Task
          <select className="rg-selc" value={current || ''} disabled={busy} onChange={(e) => setTask(e.target.value)}>
            {tasksIn.map((t) => <option key={t.id} value={t.id}>{t.title || t.id}</option>)}
          </select></label>}
        {liveModel && <label className="rg-fld rg-build-key">Your LLM key
          <input className="rg-inp" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="required for this model" /></label>}
        <div className="rg-build-go">
          <Btn className="pri" disabled={busy || !current || missingKey || stackBroken} why={why} onClick={run} data-el="harness-run">{busy ? 'Running…' : 'Run'}</Btn>
          <span className="rg-small rg-dim" role="status" data-el="harness-check">{!compiled ? 'Checking the settings…'
            : compiled.ok ? `Harness ${compiled.harness.id}${model === 'mock' ? ' · mock model, no key' : ''}` : ''}</span>
          {waiting > 0 && <p className="rg-build-wait" role="status" data-el="harness-waits">
            <span>{waiting === 1 ? 'A run waits for your answer.' : `${waiting} runs wait for your answer.`}</span>
            <button type="button" className="rg-tlink" onClick={() => document.querySelector('[data-el="harness-waiting"]')?.scrollIntoView?.({ block: 'start' })}>Show it</button>
          </p>}
        </div>
      </section>
      {compiled && compiled.ok === false && <Note tone="bad"><span role="alert">{(compiled.errors || []).join(' ')}</span></Note>}
      {compiled && compiled.ok && (compiled.warnings || []).map((w) => <p key={w} className="rg-harness-warning">{w}</p>)}
      {error && <Note tone="bad" el="harness-error"><span role="alert">{error}</span></Note>}
      {/* a run of this page that stops to ask a person is answered here, where Run was pressed */}
      {job && <div className="rg-build-waiting" data-el="harness-waiting"><PausedRuns quiet /></div>}
      {job && (
        <div className="rg-pnl" data-el="harness-job">
          <div className="rg-pnl-h"><span className="rg-lbl">Run</span><span className="meta">{jobNow.status}</span></div>
          <div className="rg-pnl-b rg-col">
            <p>Harness <b>{job.harness_id}</b> · model {job.model} · task {job.task}</p>
            <p className="rg-small rg-dim">Results directory {job.job.out}. The key from this run is not in this response.</p>
            {(job.warnings || []).map((w) => <p key={w} className="rg-small">{w}</p>)}
          </div>
        </div>
      )}

      <fieldset className="rg-blk-fs" aria-label="Harness settings" disabled={busy}>
        <HarnessSections blocks={blocks} toolDefs={toolDefs} toolVariants={toolVariants} model={model} onChange={onChange} />
      </fieldset>

      <Modal open={showJson} onClose={() => setShowJson(false)} title="Harness JSON" width="52rem" el="harness-json">
        <HarnessJson initiallyOpen source="This harness" description="Every setting on this page, and the harness it compiles to when valid."
          documents={[{ id: 'blocks', label: 'Block configuration', value: { blocks }, filename: 'harness-blocks.json' }, { id: 'compiled', label: 'Compiled harness', value: compiled?.ok ? compiled.harness : null, filename: 'compiled-harness.json' }]} />
      </Modal>
    </div>
  )
}

/** blocks:customize is One run with Advanced settings open (the Customize page folded into it); a bare
 *  blocks is Build. */
function BlocksView({ args = [] }) {
  return Array.isArray(args) && args[0] === 'customize' ? <HarnessComposer args={args} /> : <Blocks args={args} />
}

export const views = {
  blocks: {
    tag: 'build',
    title: (args = []) => args[0] === 'customize' ? 'Harnesses' : 'Build a harness',
    crumbs: (args = []) => [
      ['Harnesses', withEvidenceOrigin('harnesses', evidenceOrigin(args))],
      ...(args[0] === 'customize' ? [['One run'], ['Advanced settings']] : [['Build a harness']]),
    ],
    render: BlocksView,
    palette: () => [{ title: 'Build a harness', detail: 'stack blocks and run them', spec: 'blocks', keywords: 'claude codex harness' }],
  },
}
