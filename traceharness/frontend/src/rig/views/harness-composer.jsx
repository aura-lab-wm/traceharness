import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { below } from '../displayClasses'
import { api } from '../../api'
import { HAS_LIBRARY, LIBRARY, can, refreshEnvironment, useEnvironment, why } from '../../environment'
import { libraryPlace, requireStored, encodeJSON } from '../../json'
import { runnerRequest, runnerCatalog, decodeRunnerArtifact, RUNNER_ARTIFACT_NAMES, UNAVAILABLE_RUNNER } from '../../runner-api'
import { isolationLabel } from '../../isolation'
import { UNVERIFIED_LABEL, capabilityFor, needsReceiptConsent, taskCompatibility, verificationLabel } from '../../runner-compatibility'
import { nativeInventoryResponse, nativeProfileIssue } from '../../native-prompts-contract'
import { ByteMeter, NumericField, ToolChips } from '../harnessWorkspace'
import { fieldIssues, numberIssue } from '../harnessFields'
import { EvidenceOrigin, evidenceOrigin, withEvidenceOrigin } from '../shallowEvidence'
import { Go, Icon, PageHeader, Tabs, NumberChips } from '../ui'
import { useRefreshed, RefreshNote } from '../ui'
import { useRig, usePane } from '../context'
import { HARNESS_VIEWS, harnessSpec, harnessView, withoutDirective } from '../harnessViews'
import { subscribePairing } from '../native/ui/pairing-bus'
import { invalidate } from '../data'
import { makeSpec, parseSpec } from '../route'
import { BlockCard } from './blocks'
import { CARDS, QUESTIONS, blocksFromAnswers } from './shallow-data'
import { blocksFromHarness, readDraft, writeDraft } from './shallow-drafts'
import { applyConfiguration, configurationFor, configurationText, customizeRestored, expiryTime, fixedComposerDrafts, forkAsCustom, guidanceFor, initialComposer, NATIVE_DRAFTS, parseConfiguration, safeBlocks } from './harness-composer-state'
import { HarnessPicker } from '../harnessPicker'
import { InfoTip } from '../Inspector'
import { ConfigurationLibrary } from '../configurationLibrary'
import { NativePrompts } from '../NativePrompts'
import { PairedExperiments } from '../PairedExperiments'
import { Unavailable } from '../unavailable'
import { HarnessJson } from '../HarnessJson'
import { ConfigurationEditor } from '../ConfigurationEditor'
import { PagePath } from '../PagePath'
import { ExperimentWorkspace } from '../ExperimentWorkspace'
import { RunSetupSection } from './analysis'
import { createExperimentConnectionLease } from '../experiment-connection-lease'
import { markRecordingForkApplied, safeRecordingSource, stagedRecordingFork } from '../RecordingFork'
import { configurationFromManifest } from '../configuration-from-recording'
import { prepareHarnessJSON } from '../harness-json'
import { promptCounts } from './native-prompts-state'
import { addCheckpoint, compareConfigurations, deleteCheckpoint, loadCheckpoints, persistCheckpoints, renameCheckpoint, restoreCheckpoint } from '../configuration-checkpoints'
import './harness-composer.css'
import { standInName, nativeName, savedHarnessName, defaultHarnessName, rememberHarnessName, cleanHarnessName } from '../harnessNames'

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'needs_attention'])
const jobStates = new Set(['queued', 'preparing', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled', 'awaiting_credentials', 'needs_attention'])
const gradeLabels = { ungraded: 'Not graded', passed: 'Passed', failed: 'Failed', error: 'Grading error' }
const jsonKey = (value) => encodeJSON(value)
const units = (value) => Number.isFinite(Number(value)) && value != null ? '$' + (Number(value) * 1e6).toLocaleString(undefined, { maximumFractionDigits: 3 }) : '—'
// the mock model runs offline and costs nothing: it says so, instead of a price it has none of
const isFreeModel = (m) => !!m && (m.id === 'mock' || Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0 && m.pricing?.prompt != null)
const priceWords = (m) => isFreeModel(m) ? 'free: runs offline, no key and no cost' : `${units(m.pricing?.prompt)} in / ${units(m.pricing?.completion)} out per 1M tokens`
const runTime = (value) => Number.isFinite(expiryTime(value)) ? new Date(expiryTime(value)).toLocaleString() : 'Time not reported'
const readableTime = (value) => Number.isFinite(expiryTime(value)) ? new Date(expiryTime(value)).toLocaleTimeString() : 'unknown'
const asJob = (value, expectedId) => {
  if (!value || !/^[A-Za-z0-9_-]{1,100}$/.test(value.id) || !jobStates.has(value.status)
    || value.grade !== undefined && !Object.hasOwn(gradeLabels, value.grade)
    || value.issues !== undefined && (!Array.isArray(value.issues) || value.issues.some((issue) => typeof issue !== 'string'))
    || value.manifest_sha256 !== undefined && !/^[a-f0-9]{64}$/.test(value.manifest_sha256)
    || value.artifacts !== undefined && (!Array.isArray(value.artifacts) || value.artifacts.some((a) => !a || !RUNNER_ARTIFACT_NAMES.has(a.name) || !Number.isSafeInteger(a.bytes) || a.bytes < 0 || a.bytes > 1024 * 1024 || !/^[a-f0-9]{64}$/.test(a.sha256)))
    || value.usage !== undefined && (!value.usage || typeof value.usage !== 'object' || Array.isArray(value.usage) || Object.entries(value.usage).some(([name, count]) => !['requests', 'input_tokens', 'output_tokens', 'cost_usd'].includes(name) || !Number.isFinite(count) || count < 0 || name !== 'cost_usd' && !Number.isSafeInteger(count)))) throw new Error('The runner returned an incomplete job. Check the job service before retrying.')
  if (expectedId && value.id !== expectedId) throw new Error('The runner returned a different run. Refresh the run list.')
  return value
}
const harnessContentKey = (blocks = []) => jsonKey([...blocks].sort((a, b) => a.type.localeCompare(b.type)).map((block) => Object.fromEntries(Object.entries(block).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, key === 'names' ? [...value].sort() : value]))))
const LIMIT_NAMES = { max_steps: 'step cap', wall_time_seconds: 'time limit', max_cost_usd: 'model budget', max_output_tokens: 'output token cap' }
const listWords = (w) => (w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`)
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,80}$/
const READER_MOVES = ['wheel', 'touchstart', 'keydown', 'pointerdown']
const JSON_SETTLE_MS = 3000
/** What a run list is, for "nothing changed": its runs and their states. */
const jobsKey = (rows) => rows.map((row) => `${row.id}:${row.status}:${row.grade || ''}`).join('|')
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
/** The line the Harnesses chips stand for. */
const LEDE = 'Choose a harness, model and task, then review and run.'
/** What a native agent the runner cannot run says in the harness picker: why, how to connect it, and what choosing
 *  it does meanwhile (it drafts its prompt). */
export function notConnected(runtime) {
  const why = String((runtime && runtime.reason) || 'The connected runner does not offer this app.').trim()
  const how = /runner setup/.test(why) ? '' : ' To connect it, run traceharness runner setup (Docker required), then Refresh runner.'
  return `${why}${how} Choosing it drafts its prompt; it runs once connected.`
}
export { standInName, nativeName }
const LIMIT_FIELDS = [
  { key: 'max_steps', label: 'Step cap', min: 1, max: 200, noun: 'steps' },
  { key: 'wall_time_seconds', label: 'Time limit (seconds)', min: 30, max: 3600, noun: 'seconds' },
  { key: 'max_cost_usd', label: 'Model budget (USD)', min: 0.01, max: 100, step: 'any', nudge: 0.5, noun: 'USD' },
  { key: 'max_output_tokens', label: 'Output token cap per request', min: 1, max: 8192, noun: 'tokens' },
]

export function HarnessComposer({ args = [], spec }) {
  const instanceId = useId()
  const { replaceTab, rewriteTab } = useRig()
  const { pi } = usePane()
  // one job per view; the view is in the link (harnesses:view:runs), and switching keeps this page mounted.
  // A view switch drops the link's one-shot directive (fixed:<card>, saved:<id>, customize…): it was applied
  // when the page opened, and showing the page again must not apply it over the reader's edits.
  const linkedView = harnessView(args)
  const [view, setView] = useState(linkedView)
  useEffect(() => { setView(linkedView) }, [linkedView])
  function goView(next) {
    if (next === view) return
    setView(next)
    replaceTab(harnessSpec(withoutDirective(args), next))
  }
  /** Once a one-shot directive is applied, the tab's address loses it (in place, no history entry): a tab
   *  switch, Back or a reload then shows the reader's draft, while a new link carrying it applies it again. */
  const settleDirective = (applied) => {
    if (!spec || parseSpec(spec).kind !== 'harnesses' || args[0] !== applied) return
    rewriteTab(spec, harnessSpec(withoutDirective(args), harnessView(args)) + (spec.indexOf('~') < 0 ? '' : spec.slice(spec.indexOf('~'))), pi)
  }
  const environmentRevision = useEnvironment() // capabilities change after `runner setup`; re-render when they do
  const [initialFork] = useState(() => stagedRecordingFork(args))
  const [state, setState] = useState(() => initialFork?.configuration ? applyConfiguration(initialComposer(args), initialFork.configuration).state : initialComposer(args))
  const [forkSource, setForkSource] = useState(() => initialFork?.source || safeRecordingSource(readDraft('composer-source')))
  const [forkError, setForkError] = useState(initialFork?.error || '')
  const appliedFork = useRef(args[0] === 'fork' ? String(args[1]) : null)
  useEffect(() => {
    if (initialFork?.configuration) markRecordingForkApplied(initialFork.request_id)
    if (['fixed', 'guided', 'custom', 'customize'].includes(args[0])) settleDirective(args[0])
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [fileJsonPending, setJsonPending] = useState(false)
  // the name a harness is saved under (kept in this browser by its content ID), and the words each dispatched run is named by
  const [harnessName, setHarnessName] = useState('')
  const runNames = useRef(new Map())
  // One run keeps 0.6.0's "Edit configuration JSON" (the narrated tour expands it): a second editor of the same configuration
  const [runJsonOpen, setRunJsonOpen] = useState(false)
  const [runJsonPending, setRunJsonPending] = useState(false)
  const jsonPending = fileJsonPending || runJsonPending
  const [cards, setCards] = useState(CARDS)
  const [library, setLibrary] = useState([])
  // the names readers gave saved harnesses, as this computer keeps them ({id: name}, the list's `names`)
  const [libraryNames, setLibraryNames] = useState({})
  const [fixedDrafts, setFixedDrafts] = useState(fixedComposerDrafts)
  const [accountLoaded, setAccountLoaded] = useState(!HAS_LIBRARY)
  const [accountError, setAccountError] = useState('')
  const [accountRevision, setAccountRevision] = useState(0)
  const [catalog, setCatalog] = useState(UNAVAILABLE_RUNNER)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState('')
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [nativeInventory, setNativeInventory] = useState(null)
  const [nativeInventoryError, setNativeInventoryError] = useState('')
  const [nativeInventoryLoading, setNativeInventoryLoading] = useState(false)
  const [nativeInventoryRevision, setNativeInventoryRevision] = useState(0)
  const [storageErrors, setStorageErrors] = useState({})
  const storageError = [...new Set(Object.values(storageErrors).filter(Boolean))].join(' ')
  function setStorageError(message, source = 'fixed') { setStorageErrors((old) => ({ ...old, [source]: message })) }
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [saving, setSaving] = useState(false)
  const [configNotice, setConfigNotice] = useState(null) // { text, where }: shown beside the control that caused it
  const [undoConfiguration, setUndoConfiguration] = useState(null)
  const [expandedPrompt, setExpandedPrompt] = useState(false)
  const [promptShown, setPromptShown] = useState(null)
  const [checkpointData, setCheckpointData] = useState(loadCheckpoints)
  const [mobileSetup, setMobileSetup] = useState(() => window.matchMedia?.(below('tablet')).matches || false)
  const [setupExpanded, setSetupExpanded] = useState(false)
  const [comparedCheckpoint, setComparedCheckpoint] = useState('')
  const [deletedCheckpoint, setDeletedCheckpoint] = useState(null)
  const [checkpointNotice, setCheckpointNotice] = useState('')
  const checkpoints = checkpointData.checkpoints
  const promptInput = useRef(null)
  const [importing, setImporting] = useState(false)
  const importInput = useRef(null)
  const importGeneration = useRef(0)
  const [preview, setPreview] = useState(null)
  const [previewError, setPreviewError] = useState('')
  // the saved-harness library in Advanced settings: find a saved minimal harness, reopen it by its ID
  const [libraryQuery, setLibraryQuery] = useState('')
  const [librarySelected, setLibrarySelected] = useState('')
  const [reopening, setReopening] = useState(false)
  // the editor draft came back from this tab (Customize said so): shown until a save, a reset or a reopen
  const [restored, setRestored] = useState(() => customizeRestored(args))
  const [key, setKey] = useState('')
  const [credential, setCredential] = useState(null)
  const [connecting, setConnecting] = useState(false)
  const [checking, setChecking] = useState(false)
  const [preflight, setPreflight] = useState(null)
  const [rereview, setRereview] = useState(0)
  const [launching, setLaunching] = useState(false)
  const [job, setJob] = useState(null)
  const [jobError, setJobError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [recentJobs, setRecentJobs] = useState([])
  const [jobsLoading, setJobsLoading] = useState(false)
  const [jobsError, setJobsError] = useState('')
  const [jobsRevision, setJobsRevision] = useState(0)
  // Refresh runs and Refresh runner say they asked again and what came back
  const [runsNote, runsRefresh] = useRefreshed()
  const [runnerNote, runnerRefresh] = useRefreshed()
  const [jobsVisible, setJobsVisible] = useState(20)
  const [openingJob, setOpeningJob] = useState('')
  const [downloadingArtifact, setDownloadingArtifact] = useState('')
  const artifactRequest = useRef(null)
  const jobRef = useRef(null)
  jobRef.current = job
  const active = useRef(true)
  const credentialGeneration = useRef(0)
  const credentialRef = useRef(null)
  const preflightRequest = useRef(null)
  const retry = useRef(null)
  const submittedRunLeases = useRef(new Set())
  const [experimentLease] = useState(createExperimentConnectionLease)
  const jobRequest = useRef(0)

  const fixed = state.selection.startsWith('fixed:')
  const native = state.selection.startsWith('native:')
  const card = cards.find((c) => c.id === state.selection.slice(6))
  const nativeChoices = catalog.runtimes.filter((r) => r.kind === 'native')
  const credentialsAvailable = catalog.runner.available && catalog.credentials_available
  // The local runner uses the key set in Settings on this computer: no credential, no vault.
  const needsCredential = catalog.credential_required !== false
  const runtimes = nativeChoices.length ? nativeChoices : NATIVE_DRAFTS
  const runtime = native ? runtimes.find((r) => r.id === state.selection.slice(7)) : catalog.runtimes.find((r) => r.id === 'traceharness')
  const nativeDraft = native ? state.native_prompt_drafts?.[state.selection.slice(7)] : null
  // while a refresh of the same runtime loads, the inventory it replaces stays shown (Refresh never blanks the editor)
  const inventoryForRuntime = nativeInventory && nativeInventory.runtimeId === runtime?.id && ((nativeInventory.catalog === catalog && nativeInventory.revision === nativeInventoryRevision) || nativeInventoryLoading) ? nativeInventory.response : null
  const promptProfileIssue = nativeDraft?.enabled ? nativeProfileIssue(nativeDraft.profile, inventoryForRuntime?.inventory) : ''
  const nativeCounts = inventoryForRuntime?.inventory && nativeDraft?.enabled && !promptProfileIssue
    ? promptCounts(inventoryForRuntime.inventory.blocks, nativeDraft.profile.overrides, [], nativeDraft.profile.default_action) : null
  const fixedPrompt = card ? fixedDrafts[card.id]?.prompt ?? card.prompt : ''
  const configuration = configurationFor(state, { card, runtime, fixedPrompt, task: catalog.tasks.find((t) => t.id === state.task_id) })
  const configurationKey = jsonKey(configuration)
  const currentConfiguration = useRef(null)
  currentConfiguration.current = { key: configurationKey, catalog, revision: catalogRevision, nativeInventoryRevision }
  const checkpointComparison = useMemo(() => {
    const entry = checkpoints.find((row) => row.id === comparedCheckpoint)
    if (!entry) return null
    try { return { id: entry.id, ...compareConfigurations(configuration, entry.configuration) } }
    catch { return null }
  }, [configurationKey, comparedCheckpoint, checkpoints])
  const prompt = configuration.prompt
  const guidance = guidanceFor(state.blocks, state.answers)
  const tools = [...new Set(cards.flatMap((c) => c.tools || []))]
  const model = catalog.models.find((m) => m.id === state.model_id)
  const task = catalog.tasks.find((t) => t.id === state.task_id)
  const compatibility = taskCompatibility(task, runtime, state.model_id)
  // Each task needs only what it really uses: an in-process task runs with run.local alone.
  const neededCapability = capabilityFor({ native, task })
  // Consent belongs to a container/native run; an in-process task has nothing to waive, so the box clears.
  useEffect(() => { if (state.unverified_ok === true && task && neededCapability === 'run.local') setState((s) => s.unverified_ok === true ? { ...s, unverified_ok: false } : s) }, [state.unverified_ok, task, neededCapability])
  const availableModelIds = task?.model_ids_by_runtime ? compatibility.modelIds : runtime?.model_ids
  const models = catalog.models.filter((m) => !runtime?.available || !Array.isArray(availableModelIds) || availableModelIds.includes(m.id))
  const selectedRuntimeModelAllowed = Array.isArray(runtime?.model_ids) && runtime.model_ids.includes(state.model_id)
  const selectedModelAllowed = !!task && !compatibility.reason && compatibility.modelIds.includes(state.model_id)
  const editLocked = saving || launching || importing || !!openingJob || reopening
  const jobActive = job && !terminal.has(job.status)
  // A finished local run changed what is on disk: its dataset now exists, or holds one more run. The
  // shell caches the overview and each dataset's answers until told otherwise, so drop the overview and
  // this dataset's answers once per finished job; the Datasets and run links then read the new state.
  const finishedLocalJob = job && terminal.has(job.status) && SAFE_NAME.test(job.results_dir || '') ? job.id + ' ' + job.results_dir : ''
  const refreshedJobs = useRef(new Set())
  useEffect(() => {
    if (!finishedLocalJob || refreshedJobs.current.has(finishedLocalJob)) return
    refreshedJobs.current.add(finishedLocalJob)
    const dir = encodeURIComponent(finishedLocalJob.split(' ')[1])
    for (const prefix of ['/overview', `/results/${dir}/`, `/outcomes/${dir}`, `/repeats/${dir}`, `/real/${dir}/`, `/harness/versions?dir=${dir}`]) invalidate(prefix)
  }, [finishedLocalJob])
  const blocksIssues = native || fixed ? [] : fieldIssues(state.blocks)
  const readyIssues = [
    ...(jsonPending ? ['Apply or discard the pending JSON edits before reviewing or dispatching.'] : []),
    ...(forkError ? ['The requested recorded fork has not loaded. Resolve or dismiss its error before dispatching.'] : []),
    ...(catalogLoading ? ['Checking current task and model compatibility.'] : []),
    ...(can(neededCapability) ? [] : [why(neededCapability, native ? 'Running a native agent' : neededCapability === 'run.container' ? 'Running a task in a container' : 'Running a task')]),
    ...(!catalog.execution_available || !catalog.runner.available ? [catalog.runner.message || 'The local runner is not connected.'] : []),
    ...(!runtime?.available ? [runtime?.reason || 'This runtime is not available on the connected runner.'] : []),
    ...(!model ? ['Select a model.'] : runtime?.available && !selectedRuntimeModelAllowed ? ['The selected model is not verified for this runtime. Choose a supported model.'] : []),
    ...(!task || !task.ready ? [task?.reason || 'Select a runnable task package. Recorded trajectories alone cannot be run.'] : []),
    ...(task?.ready && runtime?.available && compatibility.reason ? [compatibility.reason] : []),
    ...(!prompt.trim() && configuration.version !== 2 ? [native ? 'Enter instructions for this task.' : 'Enter a standing prompt.'] : []),
    ...(nativeDraft?.enabled && nativeInventoryLoading ? ['Checking the exact native prompt inventory.'] : []),
    ...(promptProfileIssue ? [promptProfileIssue] : []),
    ...(nativeDraft?.enabled && (!inventoryForRuntime?.execution_available || !runtime?.native_prompts?.execution_available) ? ['Native prompt application is not verified for this runtime. The profile draft cannot run yet.'] : []),
    ...blocksIssues,
    ...LIMIT_FIELDS.flatMap((original) => { const field = original.key === 'max_output_tokens' && configuration.runtime_id === 'native-claude-code' ? { ...original, min: 2049 } : original; const issue = numberIssue(configuration.limits[field.key], field); return issue ? [`${native && field.key === 'max_steps' ? 'Model request cap' : field.label}: ${issue}`] : [] }),
    ...(fixed && (!card || new TextEncoder().encode(prompt).length > card.cap_bytes) ? ['The fixed prompt is over its byte cap.'] : []),
  ]
  const currentReview = !jsonPending && !forkError && preflight?.key === configurationKey && preflight.catalog === catalog && preflight.revision === catalogRevision && preflight.nativeInventoryRevision === nativeInventoryRevision && !catalogLoading
  const reviewed = currentReview && preflight.result?.ok === true && preflight.result.issues.length === 0
  const enforcedLimits = reviewed && Array.isArray(preflight.result.manifest?.local?.enforced_limits) ? preflight.result.manifest.local.enforced_limits : null
  const limitNames = (keys) => LIMIT_FIELDS.filter((field) => keys.includes(field.key)).map((field) => LIMIT_NAMES[field.key])
  const recordedOnly = enforcedLimits ? limitNames(Object.keys(configuration.limits).filter((key) => !enforcedLimits.includes(key))) : []
  const verifiedNote = reviewed ? verificationLabel(preflight.result.manifest) : ''
  // The consent box appears only when the review or the inventory says there is no receipt here.
  const receiptMissing = (currentReview && preflight.result.consent_required === true) || needsReceiptConsent(nativeDraft?.enabled ? [runtime?.native_prompts?.reason, inventoryForRuntime?.reason] : [])
  const showUnverified = state.unverified_ok === true || receiptMissing
  // which limits stop a run, said in plain words at the top of Run limits, beside the fields: after Review from its
  // manifest; before it, for a task this computer runs itself (the local engine enforces only the step cap)
  const limitsSentence = enforcedLimits && `Enforced on this computer: ${limitNames(enforcedLimits).join(', ') || 'none'}.${recordedOnly.length ? ` The ${listWords(recordedOnly)} ${recordedOnly.length === 1 ? 'is' : 'are'} kept in the run\u2019s record but do not stop it.` : ''}`
  const limitsBefore = !enforcedLimits && !native && task && neededCapability === 'run.local'
    ? 'On this computer only the step cap stops a run. The time limit and model budget are kept in the run\u2019s record but do not stop it.' : null

  useEffect(() => {
    setStorageError(writeDraft('composer-source', forkSource), 'source')
  }, [forkSource])
  // Customize's old address lands on Advanced settings, below the prompt: bring it into view
  useEffect(() => {
    if (args[0] !== 'customize') return
    const timer = setTimeout(() => document.getElementById(instanceId + '-advanced')?.scrollIntoView?.({ block: 'start' }), 0)
    return () => clearTimeout(timer)
  }, [args[0], instanceId])
  // harnesses:json (⌘K "Edit configuration JSON", the narrated tour's step): One run with that disclosure open, in view.
  // What loads above it (runner catalog, jobs, preview) moves it, so it is put back until the reader moves the page.
  const runJsonRef = useRef(null)
  useEffect(() => {
    if (args[0] !== 'json') return undefined
    setRunJsonOpen(true)
    const box = runJsonRef.current
    const put = () => box?.scrollIntoView?.({ block: 'start' })
    const timer = setTimeout(put, 0)
    const ro = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(put) : null
    if (ro) ro.observe(box.parentElement)
    const stop = () => { if (ro) ro.disconnect(); for (const m of READER_MOVES) window.removeEventListener(m, stop, true) }
    for (const m of READER_MOVES) window.addEventListener(m, stop, true)
    const end = setTimeout(stop, JSON_SETTLE_MS)
    return () => { clearTimeout(timer); clearTimeout(end); stop() }
  }, [args[0]])
  // harnesses:plan (an old Run setup address, ⌘K's Run setup rows): Run setup in view, the focus on its heading. Kept in
  // view while what loads above it moves it, until the reader moves the page.
  const [planAsked, setPlanAsked] = useState(0)
  useEffect(() => {
    if (args[0] !== 'plan') return
    setPlanAsked((n) => n + 1)
    settleDirective('plan')
  }, [args[0]]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const box = planAsked ? document.getElementById(instanceId + '-panel-experiments')?.querySelector('[data-el="run-setup-section"]') : null
    if (!box) return undefined
    const h = box.querySelector('h2')
    if (h) { if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }) }
    const put = () => box.scrollIntoView?.({ block: 'start' })
    put()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(put) : null
    if (ro) ro.observe(box.parentElement)
    const stop = () => { if (ro) ro.disconnect(); for (const m of READER_MOVES) window.removeEventListener(m, stop, true) }
    for (const m of READER_MOVES) window.addEventListener(m, stop, true)
    const end = setTimeout(stop, JSON_SETTLE_MS)
    return () => { clearTimeout(end); stop() }
  }, [planAsked, instanceId])
  // harnesses:saved:<id> (the Minimal harness's "Run it in One run"): open on that saved harness, once per link
  const appliedSaved = useRef(null)
  useEffect(() => {
    if (args[0] !== 'saved' || !/^min_[a-f0-9]{12}$/.test(String(args[1])) || appliedSaved.current === args[1] || editLocked) return
    appliedSaved.current = args[1]
    reopenSaved(args[1], 'setup')
    settleDirective('saved')
  }, [args[0], args[1], editLocked])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (args[0] !== 'fork') { setForkError(''); return }
    const request = String(args[1])
    if (appliedFork.current === request) return
    appliedFork.current = request
    const loaded = stagedRecordingFork(args)
    if (loaded?.error) { setForkError(loaded.error); return }
    if (loaded?.configuration) {
      applyDraft({ ...applyConfiguration(state, loaded.configuration), source: loaded.source, notice: 'Created a draft from the recorded configuration. Review its model, task and resource caps.' })
      setForkError('')
      markRecordingForkApplied(loaded.request_id)
    }
  }, [args[0], args[1]])


  useEffect(() => {
    const media = window.matchMedia?.(below('tablet'))
    if (!media) return
    const changed = () => setMobileSetup(media.matches)
    media.addEventListener('change', changed)
    return () => media.removeEventListener('change', changed)
  }, [])
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      importGeneration.current++
      credentialGeneration.current++
      preflightRequest.current?.abort()
      const current = credentialRef.current
      if (current && !hasPendingRun()) runnerRequest('/credentials/' + current.credential_id, { method: 'DELETE' }).catch(() => {})
      artifactRequest.current?.abort()
      credentialRef.current = null
    }
  }, [])
  useEffect(() => {
    setStorageError(writeDraft('composer', state), 'composer')
  }, [state])
  useEffect(() => {
    let live = true
    const controller = new AbortController()
    setCatalogLoading(true); setCatalogError('')
    runnerRequest('/catalog', { signal: controller.signal }).then(runnerCatalog).then((data) => {
      if (!live) return
      setCatalog(data)
      runnerRefresh.done(JSON.stringify(data), data.runner && data.runner.available ? 'runner connected' : 'runner not connected')
    }).catch((failure) => { if (live) { setCatalog(UNAVAILABLE_RUNNER); setCatalogError(failure.message); runnerRefresh.fail() } })
      .finally(() => { if (live) setCatalogLoading(false) })
    return () => { live = false; controller.abort() }
  }, [catalogRevision])
  useEffect(() => {
    if (!native || !runtime || catalogLoading || !can('run.native')) { setNativeInventory(null); setNativeInventoryLoading(false); return }
    let live = true
    const controller = new AbortController()
    // a refresh of the same runtime keeps the inventory on screen while it reloads (the editor and its
    // unapplied edits stay); another runtime starts empty
    setNativeInventory((previous) => (previous && previous.runtimeId === runtime.id ? previous : null)); setNativeInventoryError('')
    if (!runtime.native_prompts) { setNativeInventoryLoading(false); return }
    setNativeInventoryLoading(true)
    runnerRequest('/prompt-inventory/' + runtime.id, { signal: controller.signal }).then((data) => nativeInventoryResponse(data, runtime)).then((response) => {
      if (live) setNativeInventory({ runtimeId: runtime.id, catalog, revision: nativeInventoryRevision, response })
    }).catch((failure) => { if (live) setNativeInventoryError(failure.message) }).finally(() => { if (live) setNativeInventoryLoading(false) })
    return () => { live = false; controller.abort() }
  }, [native, runtime, catalog, catalogLoading, nativeInventoryRevision, environmentRevision])
  useEffect(() => {
    if (!HAS_LIBRARY) return
    let live = true
    const controller = new AbortController()
    setAccountLoaded(false); setAccountError('')
    Promise.all([api('/shallow/catalog', { signal: controller.signal }), api('/shallow/harnesses', { signal: controller.signal })]).then(([base, savedData]) => {
      if (!live) return
      const savedRows = new Map(savedData.harnesses.filter((r) => r.lane === 'fixed').map((r) => [r.id, r]))
      setCards(base.harnesses.map((r) => ({ ...r, ...(savedRows.has(r.id) ? { prompt: savedRows.get(r.id).prompt, hash: savedRows.get(r.id).hash } : {}),
        savedHere: savedRows.has(r.id) && !(savedData.unconfirmed || []).includes(r.id), saveUnconfirmed: (savedData.unconfirmed || []).includes(r.id) })))
      setLibrary(savedData.harnesses.filter((r) => r.lane === 'minimal'))
      setLibraryNames(savedData.names && typeof savedData.names === 'object' && !Array.isArray(savedData.names) ? savedData.names : {})
      setAccountLoaded(savedData.loaded === true)
      if (savedData.loaded !== true) setAccountError(`Your harnesses saved to ${LIBRARY.label} have not loaded. Your draft is still here; saving is unavailable.`)
    }).catch((failure) => { if (live) setAccountError(failure.message) })
    return () => { live = false; controller.abort() }
  }, [accountRevision])
  useEffect(() => {
    setPreflight(null); setChecking(false); preflightRequest.current?.abort(); retry.current = null
  }, [configurationKey, catalog, catalogRevision, nativeInventoryRevision])
  useEffect(() => {
    if (native || fixed || !HAS_LIBRARY || blocksIssues.length) { setPreview(null); setPreviewError(''); return }
    let live = true
    const controller = new AbortController()
    setPreview(null); setPreviewError('')
    const timer = setTimeout(() => api('/shallow/compile', { method: 'POST', body: { blocks: state.blocks }, signal: controller.signal })
      .then((result) => { if (live) setPreview(result) }).catch((failure) => { if (live) setPreviewError(failure.message) }), 180)
    return () => { live = false; clearTimeout(timer); controller.abort() }
  }, [native, fixed, state.blocks, blocksIssues.length])
  useEffect(() => {
    if (!credential) return
    const ms = expiryTime(credential.expires_at) - Date.now()
    const timer = setTimeout(() => { setCredential(null); credentialRef.current = null; setError('Your OpenRouter connection expired. Connect it again before running.') }, Math.max(0, Math.min(ms, 2 ** 31 - 1)))
    return () => clearTimeout(timer)
  }, [credential])
  useEffect(() => {
    if (credentialsAvailable) return
    credentialGeneration.current++
    const current = credentialRef.current
    credentialRef.current = null; setCredential(null); setKey(''); setConnecting(false)
    if (current && !hasPendingRun()) runnerRequest('/credentials/' + current.credential_id, { method: 'DELETE' }).catch(() => {})
  }, [credentialsAvailable])
  useEffect(() => {
    if (!job || terminal.has(job.status) || openingJob) return
    let live = true
    const controller = new AbortController()
    const timer = setTimeout(() => {
      const request = ++jobRequest.current
      runnerRequest('/jobs/' + job.id, { signal: controller.signal })
        .then((data) => { if (live && request === jobRequest.current) { rememberJob(asJob(data.job, job.id)); setJobError('') } })
        .catch(() => { if (live && request === jobRequest.current) setJobError('Live status could not be refreshed. The job outcome is not confirmed. Use Refresh status.') })
    }, 2000)
    return () => { live = false; clearTimeout(timer); controller.abort() }
  }, [job, openingJob])
  useEffect(() => {
    if (!catalog.runner.available) return
    let live = true
    const controller = new AbortController()
    setJobsLoading(true); setJobsError('')
    runnerRequest('/jobs', { signal: controller.signal }).then((data) => {
      if (!Array.isArray(data.jobs) || data.jobs.length > 2000 || new Set(data.jobs.map((row) => row?.id)).size !== data.jobs.length) throw new Error('The runner returned an incomplete run list.')
      const rows = data.jobs.map((row) => asJob(row)).sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
      if (!live) return
      const current = jobRef.current
      const shown = current ? [current, ...rows.filter((row) => row.id !== current.id)] : rows
      setRecentJobs(shown)
      runsRefresh.done(jobsKey(shown), plural(shown.length, 'run'))
      // A submitted run remains server-owned across page reloads. Reopen its
      // status without reconstructing a credential connection or resubmitting.
      if (!current) { const pending = rows.find((row) => !terminal.has(row.status)); if (pending) { jobRef.current = pending; setJob(pending) } }
    }).catch((failure) => { if (live) { setJobsError(failure.message); runsRefresh.fail() } })
      .finally(() => { if (live) setJobsLoading(false) })
    return () => { live = false; controller.abort() }
  }, [catalog.runner.available, catalogRevision, jobsRevision])
  useEffect(() => { artifactRequest.current?.abort(); setDownloadingArtifact('') }, [job?.id])
  // a pairing request from the native prompt workbench is answered in Experiments
  const goViewRef = useRef(goView)
  goViewRef.current = goView
  useEffect(() => subscribePairing((request) => { if (request) goViewRef.current('experiments') }), [])

  function hasPendingRun() { return submittedRunLeases.current.size > 0 || experimentLease.current }
  function rememberJob(next) {
    if (terminal.has(next.status)) submittedRunLeases.current.delete(next.id)
    jobRef.current = next; setJob(next)
    setRecentJobs((rows) => [next, ...rows.filter((row) => row.id !== next.id)].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)))
  }
  async function openJob(id) {
    if (launching || openingJob) return
    const request = ++jobRequest.current
    setOpeningJob(id); setJobError('')
    try {
      const data = await runnerRequest('/jobs/' + id)
      if (active.current && request === jobRequest.current) {
        const next = asJob(data.job, id)
        rememberJob(next)
        goView('runs')
        setTimeout(() => document.getElementById(instanceId + '-job')?.focus(), 0)
      }
    } catch (failure) { if (active.current && request === jobRequest.current) setJobsError(failure.message) }
    finally { if (active.current) setOpeningJob('') }
  }
  async function downloadArtifact(artifact) {
    if (!job || downloadingArtifact) return
    const id = job.id
    const controller = new AbortController(); artifactRequest.current?.abort(); artifactRequest.current = controller
    setDownloadingArtifact(artifact.name); setJobError('')
    try {
      const data = await runnerRequest('/jobs/' + id + '/artifacts/' + artifact.name, { signal: controller.signal })
      const bytes = await decodeRunnerArtifact(data, artifact)
      if (!active.current || controller.signal.aborted || jobRef.current?.id !== id) return
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'traceharness-' + id + '-' + artifact.name; anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) { if (active.current && !controller.signal.aborted && jobRef.current?.id === id) setJobError(failure.message) }
    finally { if (active.current && artifactRequest.current === controller) setDownloadingArtifact('') }
  }

  function editPrompt(value) {
    setSaved(''); setError('')
    if (native) { setState((s) => ({ ...s, native_prompts: { ...s.native_prompts, [s.selection.slice(7)]: value } })); return }
    if (!fixed) { setState((s) => ({ ...s, blocks: s.blocks.map((b) => b.type === 'prompt' ? { ...b, text: value } : b) })); return }
    if (!card || !accountLoaded) return
    setFixedDrafts((old) => {
      const next = { ...old, [card.id]: { prompt: value, baseHash: old[card.id]?.baseHash || card.hash, basePresent: old[card.id]?.basePresent ?? card.savedHere } }
      if (value === card.prompt && accountLoaded && !card.saveUnconfirmed) delete next[card.id]
      setStorageError(writeDraft('fixed', next)); return next
    })
  }
  function selectHarness(selection, carry = false) {
    setError(''); setSaved(''); setForkSource(null); setForkError('')
    const row = selection.startsWith('fixed:') ? cards.find((c) => c.id === selection.slice(6)) : library.find((c) => selection === 'saved:' + c.id)
    if (selection.startsWith('fixed:') && row && carry) {
      setFixedDrafts((old) => {
        const next = { ...old, [row.id]: { prompt, baseHash: old[row.id]?.baseHash || row.hash, basePresent: old[row.id]?.basePresent ?? row.savedHere } }
        setStorageError(writeDraft('fixed', next)); return next
      })
    }
    setState((s) => {
      const drafts = s.selection === 'custom' || s.selection.startsWith('saved:') ? { ...s.harness_drafts, [s.selection]: s.blocks } : s.harness_drafts
      let blocks = drafts[selection] || (selection.startsWith('saved:') && row ? blocksFromHarness(row) : s.blocks)
      if (carry && !selection.startsWith('native:') && !selection.startsWith('fixed:')) blocks = blocks.map((b) => b.type === 'prompt' ? { ...b, text: prompt } : b)
      return { ...s, selection, blocks, harness_drafts: drafts, ...(selection !== s.selection ? { unverified_ok: false } : {}),
        native_prompts: selection.startsWith('native:') && carry ? { ...s.native_prompts, [selection.slice(7)]: prompt } : s.native_prompts }
    })
  }
  function chooseHarness(selection) {
    if (selection === state.selection || editLocked) return
    selectHarness(selection, state.preserve_prompt)
  }
  function discardFixedDraft() {
    if (!card || editLocked) return
    const snapshot = editorSnapshot()
    const next = { ...fixedDrafts }; delete next[card.id]
    const failure = writeDraft('fixed', next); setStorageError(failure)
    if (failure) return
    setUndoConfiguration(snapshot); setConfigNotice({ text: 'Reloading the saved prompt. Undo restores the previous editor draft.', where: 'prompt' })
    setFixedDrafts(next); setError(''); setAccountRevision((n) => n + 1)
  }
  function editBlock(index, next) { setState((s) => ({ ...s, blocks: s.blocks.map((b, i) => i === index ? next : b) })) }
  // Advanced settings lists every block but the prompt (it has its own field), so a move goes past the next
  // block the reader sees; with none there, nothing moves (the button is off: "First block" / "Last block")
  function moveBlock(index, delta) {
    setState((s) => {
      const shown = s.blocks.map((b, k) => (b.type === 'prompt' ? -1 : k)).filter((k) => k >= 0)
      const to = shown[shown.indexOf(index) + delta]
      if (to == null || shown.indexOf(index) < 0) return s
      const next = [...s.blocks]; const [b] = next.splice(index, 1); next.splice(to, 0, b)
      return { ...s, blocks: next }
    })
  }
  function changeAnswer(id, value) {
    setState((s) => {
      const answers = { ...s.answers, [id]: value }
      const generated = blocksFromAnswers(answers)
      const target = { touch: ['tools', 'names'], dangerous: ['policy', 'mode'], history: ['context', 'window'], stop: ['stop', 'max_steps'] }[id]
      const blocks = target ? s.blocks.map((block) => block.type === target[0] ? { ...block, [target[1]]: generated.find((b) => b.type === target[0])[target[1]] } : block) : s.blocks
      writeDraft('answers', answers); writeDraft('customize', generated)
      return { ...s, answers, blocks }
    })
  }
  async function saveHarness() {
    if (!accountLoaded || native || saving) return
    setSaving(true); setError(''); setSaved('')
    let confirmedBlocks
    try {
      if (fixed) {
        const submitted = fixedPrompt
        const result = requireStored(await api('/shallow/harnesses', { method: 'POST', body: {
          id: card.id, prompt: submitted, ...((fixedDrafts[card.id]?.basePresent ?? card.savedHere) ? { if_hash: fixedDrafts[card.id]?.baseHash || card.hash } : { if_absent: true }),
        } }))
        if (!active.current) return
        confirmedBlocks = blocksFromHarness({ ...card, ...result.harness })
        setCards((rows) => rows.map((r) => r.id === card.id ? { ...r, prompt: result.harness.prompt, hash: result.harness.hash, savedHere: true, saveUnconfirmed: false } : r))
        setFixedDrafts((old) => { const next = { ...old }; delete next[card.id]; setStorageError(writeDraft('fixed', next)); return next })
      } else {
        const name = cleanHarnessName(harnessName)
        const result = requireStored(await api('/shallow/wizard', { method: 'POST', body: { blocks: state.blocks, ...(name ? { name } : {}) } }))
        if (!active.current) return
        confirmedBlocks = blocksFromHarness(result.harness)
        if (name) rememberHarnessName(result.harness.id, name)
        if (typeof result.name === 'string' && result.name) setLibraryNames((names) => ({ ...names, [result.harness.id]: result.name }))
        setPreview(result); setLibrary((rows) => [...rows.filter((r) => r.id !== result.harness.id), result.harness])
        writeDraft('customize-draft', state.blocks)
      }
      setSaved({ key: harnessContentKey(confirmedBlocks), message: `Harness saved to ${LIBRARY.label}. Model, task and run limits remain in this tab.` })
      setRestored(false)
    } catch (failure) { if (active.current) setError(failure.message) }
    finally { if (active.current) setSaving(false) }
  }
  async function connectKey() {
    if (!key.trim() || !credentialsAvailable) return
    const generation = ++credentialGeneration.current
    setConnecting(true); setError('')
    try {
      const result = await runnerRequest('/credentials', { method: 'POST', body: { api_key: key.trim() } })
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(result.credential_id) || !(expiryTime(result.expires_at) > Date.now())) throw new Error('The key connection was not confirmed.')
      if (!active.current || generation !== credentialGeneration.current) {
        runnerRequest('/credentials/' + result.credential_id, { method: 'DELETE' }).catch(() => {}); return
      }
      const value = { credential_id: result.credential_id, expires_at: result.expires_at }
      submittedRunLeases.current.clear()
      credentialRef.current = value; setCredential(value); setKey('')
    } catch (failure) { if (active.current && generation === credentialGeneration.current) setError(failure.message) }
    finally { if (active.current && generation === credentialGeneration.current) setConnecting(false) }
  }
  async function clearKey() {
    const current = credentialRef.current
    credentialGeneration.current++; credentialRef.current = null; submittedRunLeases.current.clear()
    setCredential(null); setKey(''); setConnecting(false)
    if (current) try { await runnerRequest('/credentials/' + current.credential_id, { method: 'DELETE' }) } catch { if (active.current) setError('The key was cleared from this page. Remote revocation is unconfirmed; the connection expires automatically.') }
  }
  async function reviewRun() {
    if (editLocked || readyIssues.length || checking) return
    const snapshot = currentConfiguration.current
    const stillCurrent = () => currentConfiguration.current.key === snapshot.key && currentConfiguration.current.catalog === snapshot.catalog && currentConfiguration.current.revision === snapshot.revision && currentConfiguration.current.nativeInventoryRevision === snapshot.nativeInventoryRevision
    const controller = new AbortController(); preflightRequest.current?.abort(); preflightRequest.current = controller
    setChecking(true); setError(''); setPreflight(null)
    try {
      const result = await runnerRequest('/preflight', { method: 'POST', body: { configuration }, signal: controller.signal })
      if (active.current && stillCurrent() && !controller.signal.aborted) {
        if (typeof result.ok !== 'boolean' || !Array.isArray(result.issues) || result.issues.some((s) => typeof s !== 'string') || result.ok && !/^[a-f0-9]{64}$/.test(result.manifest_sha256)) throw new Error('The runner did not confirm a complete preflight.')
        setPreflight({ ...snapshot, result })
      }
    } catch (failure) { if (active.current && stillCurrent() && !controller.signal.aborted) setError(failure.message) }
    finally { if (active.current && stillCurrent() && preflightRequest.current === controller) setChecking(false) }
  }
  // Confirming the consent box re-runs the review with the flag in the configuration (never without the user's action).
  useEffect(() => { if (rereview > 0 && state.unverified_ok === true) reviewRun() }, [rereview])
  async function run() {
    if (editLocked || !reviewed || readyIssues.length || needsCredential && (!credential || expiryTime(credential.expires_at) <= Date.now()) || launching || jobActive) return
    const manifestHash = preflight.result.manifest_sha256
    const identity = configurationKey + ':' + manifestHash + ':' + (needsCredential ? credential.credential_id : 'settings-key')
    if (retry.current?.identity !== identity || retry.current.confirmed) retry.current = { identity, key: crypto.randomUUID() }
    const request = ++jobRequest.current
    const submission = retry.current
    const lease = 'unconfirmed:' + submission.key
    setLaunching(true); setError(''); submittedRunLeases.current.add(lease)
    try {
      const data = await runnerRequest('/jobs', { method: 'POST', body: { configuration, manifest_sha256: manifestHash, ...(needsCredential ? { credential_id: credential.credential_id } : {}), idempotency_key: submission.key } })
      if (active.current && request === jobRequest.current) {
        const next = asJob(data.job)
        runNames.current.set(next.id, [harnessLabel, model?.name || state.model_id, task?.title || state.task_id].filter(Boolean).join(' · '))
        submittedRunLeases.current.delete(lease)
        if (!terminal.has(next.status)) submittedRunLeases.current.add(next.id)
        rememberJob(next); submission.confirmed = true; setJobError('')
      }
    } catch (failure) {
      if (active.current) {
        if (failure.status >= 400 && failure.status < 500 && failure.status !== 408) submittedRunLeases.current.delete(lease)
        if (failure.status === 409) { setPreflight(null); retry.current = null }
        setError(failure.message + (failure.status === 409 ? ' Review the run again before launching.' : ''))
      }
    }
    finally { if (active.current) setLaunching(false) }
  }
  // The catalog and the capabilities (/api/environment) both change when `runner setup` finishes.
  function refreshRunner() {
    runnerRefresh.begin(JSON.stringify(catalog))
    setCatalogRevision((n) => n + 1)
    refreshEnvironment()
  }
  async function refreshJob(cancel = false) {
    if (!job) return
    const request = ++jobRequest.current
    if (cancel) setCancelling(true)
    try {
      const data = await runnerRequest('/jobs/' + job.id + (cancel ? '/cancel' : ''), { method: cancel ? 'POST' : 'GET', ...(cancel ? { body: {} } : {}) })
      if (active.current && request === jobRequest.current) { rememberJob(asJob(data.job, job.id)); setJobError('') }
    } catch { if (active.current && request === jobRequest.current) setJobError(cancel ? 'Cancellation could not be confirmed. Refresh status before retrying.' : 'Live status is unconfirmed. Try refreshing again.') }
    finally { if (active.current) setCancelling(false) }
  }
  function showEditor(mode) {
    const next = state.edit_mode === mode ? 'prompt' : mode
    setState((s) => ({ ...s, edit_mode: next }))
    if (next !== 'prompt') setTimeout(() => document.getElementById(instanceId + '-' + next)?.focus(), 0)
  }
  function downloadConfiguration(value, filename = 'traceharness-configuration.json') {
    const url = URL.createObjectURL(new Blob([configurationText(value)], { type: 'application/json' }))
    const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function exportConfiguration() {
    try { downloadConfiguration(configuration); setError('') }
    catch (failure) { setError(failure.message) }
  }
  function storeCheckpoints(next) {
    if (editLocked) return false
    const failure = persistCheckpoints(next)
    if (failure) throw new Error(failure)
    setCheckpointData({ checkpoints: next, warning: '', dropped: 0 })
    return true
  }
  function createCheckpoint(name) {
    setCheckpointNotice('')
    const next = addCheckpoint(checkpoints, name, configuration)
    if (!storeCheckpoints(next)) return false
    setComparedCheckpoint(next[next.length - 1].id); setCheckpointNotice('Checkpoint stored in this tab. Export it for a portable copy.')
  }
  function renameStoredCheckpoint(id, name) {
    setCheckpointNotice('')
    if (!storeCheckpoints(renameCheckpoint(checkpoints, id, name))) return false
    setCheckpointNotice('Checkpoint renamed in this tab.')
  }
  function removeCheckpoint(id) {
    setCheckpointNotice('')
    const removed = checkpoints.find((row) => row.id === id)
    if (!storeCheckpoints(deleteCheckpoint(checkpoints, id))) return false
    setDeletedCheckpoint(removed); setCheckpointNotice('Checkpoint deleted from this tab. Undo is available.')
    if (comparedCheckpoint === id) setComparedCheckpoint('')
  }
  function undoCheckpointDeletion() {
    if (!deletedCheckpoint || editLocked) return
    setCheckpointNotice('')
    try {
      if (!storeCheckpoints([...checkpoints, deletedCheckpoint])) return
      setDeletedCheckpoint(null); setCheckpointNotice('Deleted checkpoint restored in this tab.')
    } catch (failure) { setError(failure.message) }
  }
  function restoreStoredCheckpoint(id) {
    if (editLocked) return false
    const value = restoreCheckpoint(checkpoints, id)
    const result = applyConfiguration(state, value)
    const originalCard = value.harness.lane === 'fixed' ? cards.find((row) => row.id === value.harness.id) : null
    const sameShell = originalCard && accountLoaded && harnessContentKey(blocksFromHarness({ ...originalCard, prompt: value.prompt })) === harnessContentKey(value.harness.blocks)
    if (sameShell) {
      result.state.selection = 'fixed:' + originalCard.id
      result.state.blocks = state.blocks
      result.state.answers = state.answers
      result.state.edit_mode = state.edit_mode
      result.state.harness_drafts = { ...state.harness_drafts, ...((state.selection === 'custom' || state.selection.startsWith('saved:')) ? { [state.selection]: state.blocks } : {}) }
      result.fixedDrafts = { ...fixedDrafts }
      if (value.prompt === originalCard.prompt) delete result.fixedDrafts[originalCard.id]
      else result.fixedDrafts[originalCard.id] = { prompt: value.prompt, baseHash: originalCard.hash, basePresent: !!originalCard.savedHere }
      result.notice = 'Restored the checkpoint as a fixed-preset draft. Saved harnesses are unchanged.'
    } else result.notice = 'Restored checkpoint. ' + result.notice
    applyDraft(result, 'checkpoint'); setComparedCheckpoint(id)
    setPromptShown(true)
    setTimeout(() => promptInput.current?.focus(), 0)
  }
  function compareCheckpoint(id) {
    const entry = restoreCheckpoint(checkpoints, id)
    compareConfigurations(configuration, entry)
    setComparedCheckpoint(id)
  }
  function editorSnapshot(previous = state) {
    const drafts = JSON.parse(jsonKey(fixedDrafts))
    if (fixed && card) drafts[card.id] = { prompt: fixedPrompt, baseHash: fixedDrafts[card.id]?.baseHash || card.hash, basePresent: fixedDrafts[card.id]?.basePresent ?? !!card.savedHere }
    return { state: JSON.parse(jsonKey(previous)), fixedDrafts: drafts, source: forkSource }
  }
  function undoEditorChange() {
    if (!undoConfiguration || editLocked) return
    setState(undoConfiguration.state); setFixedDrafts(undoConfiguration.fixedDrafts); setForkSource(undoConfiguration.source || null)
    setStorageError(writeDraft('fixed', undoConfiguration.fixedDrafts))
    setUndoConfiguration(null); setConfigNotice((old) => ({ text: 'Restored the configuration from before the last change.', where: old?.where || 'setup' })); setSaved(''); setError('')
  }
  function resetToAnswers(promptOnly = false) {
    if (editLocked) return
    // what the wizard (or Guide me) last made from the answers, else the answers
    const generated = safeBlocks(readDraft('customize')) || blocksFromAnswers(state.answers)
    if (!promptOnly) setRestored(false)
    const blocks = promptOnly ? state.blocks.map((block) => block.type === 'prompt' ? generated.find((b) => b.type === 'prompt') : block) : generated
    applyDraft({ state: { ...state, blocks }, notice: promptOnly ? 'Applied the prompt template to the prompt above. Other settings are unchanged.' : 'Reset the prompt and settings to the remembered wizard answers.' }, promptOnly ? 'template' : 'reset')
  }
  function resetFixedPrompt() {
    if (!card || editLocked) return
    setUndoConfiguration(editorSnapshot()); editPrompt(card.prompt); setConfigNotice({ text: 'Restored the saved prompt. Undo is available.', where: 'prompt' })
  }
  function applyDraft(result, where = 'setup') {
    setUndoConfiguration(editorSnapshot(result.previousState || state))
    if (result.fixedDrafts) { setFixedDrafts(result.fixedDrafts); setStorageError(writeDraft('fixed', result.fixedDrafts)) }
    setState(result.state); setForkSource(result.source || null); setConfigNotice({ text: result.notice, where }); setError(''); setSaved('')
  }
  function forkRunConfiguration() {
    if (!job?.manifest || editLocked || jsonPending) return
    try {
      // `local` (results directory, enforced limits) describes where a local run went, not what it ran.
      const value = parseConfiguration(encodeJSON(configurationFromManifest(Object.fromEntries(Object.entries(job.manifest).filter(([key]) => key !== 'local')))))
      const prepared = prepareHarnessJSON(job.manifest)
      const source = { kind: 'Recorded run manifest', title: `Run ${job.id}`, hash: job.manifest_sha256 || null, value: JSON.parse(prepared.json), redacted: prepared.redactions > 0,
        note: 'Forked from the recorded manifest. The original runtime/task pins remain in the source document; the new dispatch must pass current compatibility and manifest review.' }
      applyDraft({ ...applyConfiguration(state, value), source, notice: 'Forked the run configuration into a new draft. Review current runtime/task pins and budget before dispatching.' })
      goView('setup')
    } catch (failure) { setError(failure.message) }
  }
  /** Reopen a saved minimal harness by its ID: the server must return it before the editor changes. */
  async function reopenSaved(id = librarySelected, where = 'reset') {
    if (!id || editLocked) return
    setReopening(true); setError('')
    try {
      const result = await api(`/shallow/harnesses/${encodeURIComponent(id)}`)
      if (!active.current) return
      const blocks = blocksFromHarness(result.harness)
      // on the state as it is now: a model, task or limit set while the harness was fetched is kept
      applyDraft({ state: (s) => ({ ...s, selection: 'saved:' + result.harness.id, blocks }), notice: `Opened ${result.harness.id}. Undo brings back the draft you had.` }, where)
      setRestored(false)
    } catch (failure) { if (active.current) setError(failure.message) }
    finally { if (active.current) setReopening(false) }
  }
  /** Saved versions › 4: back to One run with Advanced settings open, on the saved-harness search. */
  function openSavedInAdvanced() {
    if (state.selection.startsWith('fixed:') || state.selection.startsWith('native:')) selectHarness('custom')
    setState((s) => ({ ...s, edit_mode: 'advanced' }))
    goView('setup')
    setTimeout(() => document.querySelector('[data-el="member-harness-library"] input[type=search]')?.focus(), 0)
  }
  function customizeCurrent() {
    try { applyDraft(forkAsCustom(state, { card, runtime, fixedPrompt }), 'prompt') }
    catch (failure) { setError(failure.message) }
  }
  async function importConfiguration(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || editLocked) return
    if (file.size > 1024 * 1024) { setError('Choose a configuration JSON file smaller than 1 MiB.'); return }
    const generation = ++importGeneration.current
    setImporting(true); setError(''); setPreflight(null); setChecking(false)
    preflightRequest.current?.abort(); retry.current = null
    try {
      const value = parseConfiguration(await file.text())
      if (active.current && generation === importGeneration.current) applyDraft(applyConfiguration(state, value), 'import')
    } catch (failure) { if (active.current && generation === importGeneration.current) setError(failure.message) }
    finally { if (active.current && generation === importGeneration.current) setImporting(false) }
  }
  // One name per thing: a stand-in is TraceHarness's own copy of an agent; a native agent is the installed app itself.
  const harnessOptions = [
    { value: 'custom', label: 'Custom TraceHarness harness', description: 'Edit every tool, instruction and limit', group: 'Your configurations' },
    // a saved harness by its name (its prompt and content ID under it)
    ...library.map((r) => { const words = (r.prompt || '').replace(/\s+/g, ' ').slice(0, 72); return { value: 'saved:' + r.id, label: savedHarnessName(r, libraryNames), description: words ? `${r.id} · ${words}` : r.id, meta: `${r.tools?.length || 0} tools · ${r.max_steps} steps`, group: 'Saved configurations' } }),
    ...cards.map((r) => ({ value: 'fixed:' + r.id, label: standInName(r.name), brand: { kind: 'agent', name: r.name }, description: 'TraceHarness preset · customize to edit its tools', meta: `${r.tools.length} tools · ${r.max_steps} steps`, group: 'Fixed starting points' })),
    ...runtimes.map((r) => ({ value: 'native:' + r.id, label: nativeName(r), brand: { kind: 'agent', name: r.name }, description: r.available ? (r.version ? `Runs the app itself · ${r.version}` : 'Runs the app itself on the local runner') : notConnected(r), status: r.available ? 'Available' : 'Unavailable', group: 'Native agents' })),
  ].map((option) => {
    if (!task) return option
    const optionRuntime = catalog.runtimes.find((row) => row.id === (option.value.startsWith('native:') ? option.value.slice(7) : 'traceharness'))
    return { ...option, status: taskCompatibility(task, optionRuntime, state.model_id).status }
  })
  const modelOptions = models.map((m) => ({ value: m.id, label: m.name || m.id, brand: { kind: 'model', name: m.id }, description: `${m.id}${Number.isFinite(m.context_length) ? ' · ' + m.context_length.toLocaleString() + ' context' : ''}${Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools') ? ' · tools' : ''}`,
    meta: priceWords(m),
    group: m.id.split('/')[0], status: !runtime?.available ? 'Draft only' : !task ? 'Choose a task' : taskCompatibility(task, runtime, m.id).reason ? 'Compatibility unreported' : 'Verified for task and runtime' }))
  if (state.model_id && !modelOptions.some((m) => m.value === state.model_id)) modelOptions.unshift({ value: state.model_id, label: model?.name || state.model_id,
    description: model ? compatibility.reason || 'The selected model is not verified for this runtime.' : 'Saved model is absent from the connected catalog', status: 'Unavailable for this selection', disabled: true })
  const taskOptions = catalog.tasks.map((t) => {
    const match = taskCompatibility(t, runtime, state.model_id)
    return { value: t.id, label: t.title || t.id, description: t.repository || t.id,
      meta: match.reason || (t.revision ? `Revision ${t.revision}` : 'Revision not verified'), status: match.status,
      group: match.reason ? 'Requires another selection' : 'Compatible with this harness' }
  }).sort((a, b) => Number(a.group === 'Requires another selection') - Number(b.group === 'Requires another selection'))
  if (state.task_id && !task) taskOptions.unshift({ value: state.task_id, label: state.task_id, description: 'Saved task is absent from the connected catalog', status: 'Unavailable' })

  const harnessLabel = harnessOptions.find((row) => row.value === state.selection)?.label || state.selection
  // a confirmation shows beside the control that caused it, with its Undo
  const notice = (where) => configNotice?.where === where && <div className="rg-note rg-composer-import-status" role="status" data-el="config-notice"><p>{configNotice.text}</p>{undoConfiguration && <button className="rg-btn" disabled={editLocked} onClick={undoEditorChange}>Undo configuration change</button>}</div>
  // the run buttons say why they are greyed, in the box right under them
  const runWhy = instanceId + '-why'
  const reviewDisabled = editLocked || !!readyIssues.length || checking
  const runDisabled = editLocked || !reviewed || !!readyIssues.length || needsCredential && !credential || !!jobActive
  const currentSetup = <p className="rg-small rg-mute rg-composer-current" data-el="current-setup">Current setup: <strong>{harnessLabel}</strong> · {model?.name || state.model_id || 'no model'} · {task?.title || state.task_id || 'no task'}. <button type="button" className="rg-tlink" onClick={() => goView('setup')}>Change it in One run</button></p>
  // one Save harness: with Review run and Run on One run (the calm first screen), in the header on the other views
  const saveButton = HAS_LIBRARY && !native && <button className="rg-btn" onClick={saveHarness} aria-busy={saving || undefined} disabled={!accountLoaded || editLocked || fixed && !card || !prompt.trim() || !fixed && (!preview?.ok || !!blocksIssues.length)}>{saving ? 'Saving…' : 'Save harness'}</button>
  // the prompt editor waits behind "Edit prompt" (its first line shows) unless the reader came to edit it
  const promptOpen = promptShown ?? (state.edit_mode !== 'prompt' || !prompt.trim() || expandedPrompt)
  const firstLine = prompt.trim() ? prompt.trim().split('\n')[0] : 'No prompt yet'
  // saved experiments are asked for once the catalog is in and says the runner keeps them (a 404 otherwise, logged by the browser)
  const experimentsServed = !catalogLoading && !!catalog.runner?.available && catalog.experiments_available !== false
  const panel = (id) => ({ role: 'tabpanel', id: instanceId + '-panel-' + id, 'aria-labelledby': instanceId + '-view-' + id, hidden: view !== id, 'data-view': id, className: 'rg-composer-view' })

  return <div className="rg-dpad rg-harness rg-composer" data-el="harness-composer">
    <PageHeader title={<PagePath kind="harnesses" args={['view', view]}>Harnesses</PagePath>}
      meta={<><span className={`rg-composer-connection${catalog.runner.available ? ' connected' : ''}`}><span aria-hidden="true" />{catalogLoading ? 'Checking runner' : !catalog.runner.available ? 'Runner not connected' : can('run.container') ? 'Engine ready · container runner ready' : 'Engine ready · container runner not set up'}</span>
        {/* what there is to choose from, as chips; the line they replace is read out and shown on hover */}
        <NumberChips el="harness-stats" words={LEDE} hint={`${LEDE} ${harnessOptions.length} harnesses: 1 custom, ${library.length} saved, ${cards.length} fixed, ${runtimes.length} native agents.`} items={[
          { n: harnessOptions.length, word: 'harnesses to choose from' },
          !catalogLoading && catalog.runner.available && catalog.models.length > 0 && { n: catalog.models.length.toLocaleString('en-US'), word: catalog.models.length === 1 ? 'model' : 'models' },
          !catalogLoading && catalog.runner.available && catalog.tasks.length > 0 && { n: catalog.tasks.length, word: catalog.tasks.length === 1 ? 'task package' : 'task packages' },
          { n: checkpoints.length, word: checkpoints.length === 1 ? 'saved version' : 'saved versions' },
        ]} /></>}
      actions={view !== 'setup' && saveButton && <div className="rg-composer-head-actions">{saveButton}</div>} />
    {view === 'setup' && <p className="rg-small rg-dim" data-el="harness-where">One run uses a cloud model, with your API key. For a model on your own GPU, free, use <Go spec="machine:here" className="rg-tlink">Machines</Go>.</p>}
    <Tabs tabs={HARNESS_VIEWS.map((row) => [row.id, row.label, row.id === 'versions' && checkpoints.length ? checkpoints.length : null])} value={view} onChange={goView} label="Harnesses views" idBase={instanceId + '-view'} el="harness-views" />
    <input ref={importInput} type="file" accept="application/json,.json" aria-label="Import configuration file" hidden onChange={importConfiguration} />
    <EvidenceOrigin args={args} />
    {saved && saved.key === harnessContentKey(configuration.harness.blocks) && <p role="status">{saved.message}</p>}{error && <p role="alert">{error}</p>}
    {(storageError || accountError) && <div className="rg-note" role="alert">{storageError || accountError}{accountError && <><button className="rg-btn" onClick={() => setAccountRevision((n) => n + 1)}>Retry saved harnesses</button></>}</div>}

    <section {...panel('setup')}>
    {mobileSetup && <section className="rg-composer-setup-summary" aria-label="Selected configuration"><dl><div><dt>Harness</dt><dd>{harnessLabel}</dd></div><div><dt>Model</dt><dd>{model?.name || state.model_id || 'Not selected'}</dd></div><div><dt>Task</dt><dd>{task?.title || state.task_id || 'Not selected'}</dd></div></dl><button type="button" className="rg-btn" aria-expanded={setupExpanded} aria-controls={instanceId + '-selections'} onClick={() => setSetupExpanded((value) => !value)}>{setupExpanded ? 'Done selecting' : 'Edit selections'}</button></section>}
    <div id={instanceId + '-selections'} className="rg-composer-setup" hidden={mobileSetup && !setupExpanded}>
    <div className="rg-composer-selectors" data-panes data-fill>
      <HarnessPicker label="Harness" step="01" value={state.selection} options={harnessOptions} onChange={chooseHarness} disabled={editLocked} searchPlaceholder="Search presets, saved harnesses and native agents" hint={native ? 'The installed app · ' + (runtime?.version || 'version not connected') : fixed ? 'TraceHarness runs its own copy of this agent’s tools and prompt, not the installed app.' : 'Your own tools, instructions and limits.'} />
      <HarnessPicker label="Model" step="02" value={state.model_id} options={modelOptions} onChange={(model_id) => setState((s) => ({ ...s, model_id, ...(model_id !== s.model_id ? { unverified_ok: false } : {}) }))} disabled={editLocked} loading={catalogLoading} placeholder={catalog.models.length ? 'Choose an OpenRouter model' : 'Model catalog unavailable'} searchPlaceholder="Search models or providers" emptyMessage="No models match this search" hint={model ? `${model.id} · ${priceWords(model)}` : null} note="Search by model name or provider." />
      <HarnessPicker label="Task" step="03" value={state.task_id} options={taskOptions} onChange={(task_id) => setState((s) => ({ ...s, task_id, ...(task_id !== s.task_id ? { unverified_ok: false } : {}) }))} disabled={editLocked} loading={catalogLoading} placeholder={catalog.tasks.length ? 'Choose a task package' : 'No runnable task packages connected'} searchPlaceholder="Search tasks or repositories" emptyMessage={catalog.tasks.length ? 'No tasks match this search' : 'No runnable task packages connected. A task needs source code, a pinned revision and a grading environment.'} hint={task ? `${task.repository || task.id} · ${task.revision || 'revision not verified'}` : null} note="Use a registered repository task with a pinned revision and grading environment." />
    </div>
    {(state.model_id || state.task_id) && <div className="rg-row rg-wrap rg-composer-selection-actions">{state.model_id && <button className="rg-btn ghost" disabled={editLocked} onClick={() => setState((s) => ({ ...s, model_id: '' }))}>Clear model</button>}{state.task_id && <button className="rg-btn ghost" disabled={editLocked} onClick={() => setState((s) => ({ ...s, task_id: '' }))}>Clear task</button>}</div>}
    </div>
    {notice('setup')}
    {(model || task) && <details className="rg-composer-details"><summary>Selection details</summary><dl>{model && <><div><dt>Model</dt><dd>{model.id}</dd></div>{Number.isFinite(model.context_length) && <div><dt>Context window</dt><dd>{model.context_length.toLocaleString()} tokens</dd></div>}<div><dt>Task/runtime compatibility</dt><dd>{selectedModelAllowed ? 'Verified for this task and runtime' : !task ? 'Choose a task to check this model' : compatibility.status}</dd></div></>}{task && <><div><dt>Repository</dt><dd>{task.repository || 'Not supplied'}</dd></div><div><dt>Revision</dt><dd>{task.revision || 'Not verified'}</dd></div>{(task.environment_digests?.[configuration.runtime_id] || task.environment_digest) && <div><dt>Environment</dt><dd>{task.environment_digests?.[configuration.runtime_id] || task.environment_digest}</dd></div>}{Array.isArray(task.runtime_ids) && <div><dt>Task runtimes</dt><dd>{task.runtime_ids.join(', ') || 'None registered'}</dd></div>}{task.reason && <div><dt>Task status</dt><dd>{task.reason}</dd></div>}</>}</dl></details>}
    <div className="rg-split rg-split-end rg-composer-layout" data-panes>
      <section className="rg-split-main rg-composer-editor" aria-label="Configuration editor">
        <section className={`rg-pnl rg-composer-prompt${expandedPrompt ? ' is-expanded' : ''}`}><div className="rg-pnl-h"><h2>{native && configuration.prompt_mode === 'append' ? 'Additional instructions' : 'Standing prompt'}</h2><span className="meta">{native ? configuration.prompt_mode === 'append' ? 'Appended to native instructions' : 'Runtime prompt override' : fixed ? 'Fixed shell · prompt only' : 'TraceHarness instructions'}</span></div><div className="rg-pnl-b">
          {/* one toolbar over the prompt, on screen while the editor is folded: Guide me, Advanced settings and keeping it across harnesses; the editor's size joins them once Edit prompt has opened it */}
          <div className="rg-row rg-wrap rg-composer-prompt-actions" role="toolbar" aria-label="Prompt tools">{promptOpen && <button className="rg-btn ghost" aria-expanded={expandedPrompt} onClick={() => { if (!expandedPrompt) setPromptShown(true); setExpandedPrompt((value) => !value) }}>{expandedPrompt ? 'Reduce editor' : 'Expand editor'}</button>}{fixed && card && <button className="rg-btn" disabled={editLocked || prompt === card.prompt} onClick={resetFixedPrompt}>Reset prompt</button>}
            {fixed && fixedDrafts[card?.id] && <button className="rg-btn" disabled={editLocked} onClick={discardFixedDraft}>Discard draft and reload saved prompt</button>}{fixed && <button className="rg-btn" disabled={editLocked || !card || !accountLoaded} onClick={customizeCurrent}>Customize tools and limits</button>}
            {!fixed && !native && <><button className="rg-btn" disabled={editLocked} aria-expanded={state.edit_mode === 'guided'} aria-controls={instanceId + '-guided'} aria-label="Guide me" data-el="guide-me-questions" data-hint="Guide me: six questions that change 4 settings of this harness. Minimal harness builds a new one." onClick={() => showEditor('guided')}>Answer 6 questions</button><button className="rg-btn" disabled={editLocked} aria-expanded={state.edit_mode === 'advanced'} aria-controls={instanceId + '-advanced'} onClick={() => showEditor('advanced')}>Advanced settings</button></>}
            <span className="rg-composer-switch-policy" data-el="switch-policy"><label><input type="checkbox" checked={!!state.preserve_prompt} disabled={editLocked} onChange={(event) => setState((s) => ({ ...s, preserve_prompt: event.target.checked }))} />Keep prompt when switching harnesses</label>
              <InfoTip label="What keeping the prompt does"><p>Each harness keeps its own draft. Tools and permissions stay with the selected engine.</p></InfoTip></span>
          </div>
          {notice('prompt')}
          {/* the editor waits behind "Edit prompt", which shows the prompt's first line */}
          <details className="rg-composer-promptbox" data-el="prompt-editor" open={promptOpen} onToggle={(event) => { if (event.currentTarget.open !== promptOpen) setPromptShown(event.currentTarget.open) }}>
          <summary><span className="rg-composer-prompt-first" data-el="prompt-preview" data-hint={firstLine}>{firstLine}</span><span className="rg-composer-prompt-edit">{promptOpen ? 'Close the editor' : 'Edit prompt'}</span></summary>
          <label className="rg-fld"><span className="rg-composer-sr">Prompt</span><textarea ref={promptInput} className="rg-inp" aria-label="Prompt" value={prompt} rows={12} spellCheck={false} disabled={editLocked || fixed && (!card || !accountLoaded)} onChange={(e) => editPrompt(e.target.value)} placeholder={native ? configuration.version === 2 ? 'Optional additional instructions, separate from the native prompt profile below.' : 'Add the instructions this task needs. Native built-in instructions remain in place.' : 'Describe how the agent should inspect, edit and verify the repository.'} /></label>
          {fixed && card ? <ByteMeter used={new TextEncoder().encode(prompt).length} cap={card.cap_bytes} name={card.name} /> : <span className="rg-small rg-mute">{new TextEncoder().encode(prompt).length.toLocaleString()} UTF-8 bytes · {native ? 'runtime validates the prompt limit' : 'compiled with the harness'}</span>}
          </details>
          {fixed && card && <><ToolChips tools={card.tools} /><p className="rg-small rg-mute">Tools, permissions and byte caps belong to this TraceHarness preset, not the vendor’s native runtime.</p>{(!prompt.includes('verify') || !prompt.includes('modify the tests') || new TextEncoder().encode(prompt).length > card.cap_bytes) && <p className="rg-harness-warning">This prompt exceeds the preset’s byte cap or omits its verification and test-edit safeguards. Saving clips to the byte cap; review the saved text.</p>}{fixedDrafts[card.id] && <p className="rg-small">Unsaved draft in this tab</p>}{card.saveUnconfirmed && <p role="alert">{libraryPlace()} has not confirmed this prompt. Your draft is still pending.</p>}</>}

        </div></section>
        {native && runtime && !can('run.native') && <Unavailable capability="run.native" what="The native prompt workbench" el="native-unavailable" />}
        {native && runtime && can('run.native') && <NativePrompts key={runtime.id} runtime={runtime} response={inventoryForRuntime} loading={catalogLoading || nativeInventoryLoading} error={nativeInventoryError} draft={nativeDraft} disabled={editLocked}
          onRefresh={() => { setNativeInventoryRevision((revision) => revision + 1); refreshRunner() }}
          onChange={(draft) => setState((previous) => { const drafts = { ...previous.native_prompt_drafts }; if (draft) drafts[runtime.id] = draft; else delete drafts[runtime.id]; return { ...previous, native_prompt_drafts: drafts } })} />}
        {!native && !fixed && state.edit_mode === 'guided' && <section className="rg-composer-guide" id={instanceId + '-guided'} tabIndex={-1} aria-label="Guided harness setup"><div className="rg-composer-section-head"><h2>Guided setup</h2><span>Six choices, one configuration</span></div><p className="rg-small rg-mute" data-el="guide-me-difference">These answers change 4 settings of this harness (tools, dangerous commands, history, when to stop). Minimal harness builds a new harness from them.</p>{QUESTIONS.map((q) => <fieldset key={q.id} className="rg-harness-question" disabled={editLocked}><legend>{q.id === 'verify' ? 'Prompt verification template' : q.prompt}</legend><div className="rg-harness-options">{q.options.map(([value, label]) => <label key={value} className={`rg-harness-option${guidance.selections[q.id] === value ? ' selected' : ''}`}><input type="radio" name={instanceId + '-' + q.id} value={value} checked={guidance.selections[q.id] === value} onChange={() => changeAnswer(q.id, value)} /><span>{label}</span></label>)}</div>{guidance.custom.includes(q.id) && <p className="rg-small rg-mute">Custom setting. Choose an answer to replace only this setting.</p>}{guidance.resetDifferences.includes(q.id) && <p className="rg-small rg-mute">Reset value: {q.options.find(([value]) => value === state.answers[q.id])?.[1]}</p>}{q.id === 'verify' && <><div className="rg-row rg-wrap"><p className="rg-small rg-mute">This choice sets the prompt template. Apply it explicitly to replace your current instructions.</p><button type="button" className="rg-btn" disabled={editLocked} onClick={() => resetToAnswers(true)}>Apply prompt template</button></div>{notice('template')}</>}</fieldset>)}<p className="rg-small rg-mute">Guidance reflects your current configuration. Reset replaces the prompt and all seven blocks with the remembered wizard answers; Undo is available.</p><button className="rg-btn" disabled={editLocked} onClick={() => resetToAnswers()}>Reset to Wizard Answers</button>{notice('reset')}</section>}
        {!native && !fixed && state.edit_mode === 'advanced' && <section className="rg-harness-blocks" data-tour="advanced-settings" id={instanceId + '-advanced'} tabIndex={-1} aria-label="Advanced harness settings"><div className="rg-composer-section-head"><h2>Advanced settings</h2><div className="rg-row rg-wrap" data-el="minimal-customize-nav"><Go spec={withEvidenceOrigin('shallowWizard', evidenceOrigin(args))} className="rg-btn ghost" el="back-to-wizard">Back to Minimal Wizard</Go><button className="rg-btn" disabled={editLocked} data-el="reset-wizard-answers" onClick={() => resetToAnswers()}>Reset to Wizard Answers</button></div></div>{notice('reset')}
          {HAS_LIBRARY && restored && <p className="rg-small" data-el="restored-draft">Restored the editor draft from this tab. Use Save harness to keep it on {LIBRARY.label}, or Reset to Wizard Answers to discard these edits.</p>}
          <fieldset className="rg-composer-fields" disabled={editLocked}>{(() => { const shown = state.blocks.map((b, k) => (b.type === 'prompt' ? -1 : k)).filter((k) => k >= 0); return state.blocks.map((block, i) => block.type === 'prompt' ? null : <BlockCard key={block.type} block={block} index={i} number={null} count={state.blocks.length} first={i === shown[0]} last={i === shown[shown.length - 1]} tools={tools} onChange={editBlock} onMove={moveBlock} allowRemove={false} />) })()}</fieldset>
          {HAS_LIBRARY && <SavedMinimal library={library} query={libraryQuery} onQuery={(value) => { setLibraryQuery(value); setLibrarySelected('') }} selected={librarySelected} onSelect={setLibrarySelected} onOpen={() => reopenSaved()} busy={editLocked || reopening} />}</section>}
        {native && <div className="rg-note"><p>Native runtime settings are controlled by its verified adapter. TraceHarness block settings are not applied to this agent.</p>{runtime?.reason && <p className="rg-small">{runtime.reason}</p>}</div>}
        {[...(preview?.warnings || []), ...blocksIssues].map((warning) => <p className="rg-harness-warning" role="status" key={warning}>{warning}</p>)}
        {previewError && <p role="alert">{previewError}</p>}
        {!needsCredential ? null : credentialsAvailable ? <section className="rg-pnl rg-composer-key"><div className="rg-pnl-h"><Icon name="sent" /><h2>OpenRouter connection</h2></div><div className="rg-pnl-b">
          {!credentialsAvailable ? <p className="rg-small">Connect an execution service before adding a key. No key is collected while the runner is unavailable.</p>
            : credential ? <><p role="status">Connected for this session · expires at {readableTime(credential.expires_at)}</p><button className="rg-btn" onClick={clearKey}>Disconnect OpenRouter</button>{hasPendingRun() && <p className="rg-small">Disconnecting blocks future model calls for runs started with this connection. Use Cancel run to stop execution.</p>}</>
              : <><label className="rg-fld">OpenRouter API key<input className="rg-inp" type="password" autoComplete="off" spellCheck={false} value={key} disabled={connecting} onChange={(e) => setKey(e.target.value)} /></label><div className="rg-row rg-wrap"><button className="rg-btn" disabled={!key.trim() || connecting} onClick={connectKey}>{connecting ? 'Verifying key…' : 'Connect OpenRouter'}</button><button className="rg-btn ghost" onClick={clearKey}>Clear key</button></div></>}
          <p className="rg-small rg-mute">Your key is never included in saved harnesses or exported configurations. Closing this workspace keeps an active run’s connection until it expires; unused connections are revoked.</p>
        </div></section> : <details className="rg-composer-details"><summary>OpenRouter connection</summary><p>Connect an execution service before adding a key. No key is collected while the runner is unavailable. Keys are excluded from saved and exported configurations.</p></details>}
      </section>
      <aside className="rg-split-side rg-composer-review" aria-label="Run configuration"><div className="rg-composer-section-head"><h2>Run configuration</h2><Icon name="log" /></div>
      {/* the actions first, so Review run and Run sit above the fold; the facts and limits follow */}
      {/* a saved harness is listed by the name it gets here, not by its prompt's first words */}
      {HAS_LIBRARY && !native && !fixed && <div className="rg-composer-name" data-el="harness-name"><label className="rg-fld">Harness name<input className="rg-inp" type="text" value={harnessName} maxLength={80} disabled={editLocked}
        placeholder={defaultHarnessName({ max_steps: (state.blocks.find((block) => block.type === 'stop') || {}).max_steps })} onChange={(event) => setHarnessName(event.target.value)} /></label>
        <small className="rg-small rg-mute">Used when you save. Kept on this computer with the harness, so any browser lists it by this name.</small></div>}
      <div className="rg-composer-actions" role="toolbar" aria-label="Save, review and run"><button className="rg-btn" onClick={reviewRun} disabled={reviewDisabled} aria-busy={checking || undefined} aria-describedby={reviewDisabled ? runWhy : undefined}>{checking ? 'Reviewing…' : 'Review run'}</button><button className="rg-btn pri" onClick={run} disabled={runDisabled} aria-busy={launching || undefined} aria-describedby={runDisabled ? runWhy : undefined}>{launching ? 'Starting…' : job && terminal.has(job.status) ? 'Run again' : 'Run'}</button>{saveButton}</div>
      <div className="rg-composer-readiness" id={runWhy} aria-live="polite" data-el="run-why"><strong>{reviewed ? (verifiedNote === 'Not verified on this machine' ? 'Configuration reviewed' : 'Configuration verified') : 'Before this can run'}</strong>{editLocked && <p>Wait for the current save, import or launch to finish.</p>}{readyIssues.length ? <ul>{[...new Set(readyIssues)].map((issue) => <li key={issue}>{issue}</li>)}</ul> : !reviewed ? <p>Review the configuration with the runner before launching.</p> : <p>The server validated this exact configuration.{needsCredential ? ' Running may spend your OpenRouter credits.' : ''}</p>}{needsCredential && !credential && credentialsAvailable && <p>Connect your OpenRouter key to run.</p>}{jobActive && <p>Run {job.id} is still going. Follow or cancel it in Runner jobs.</p>}{currentReview && preflight.result.issues.map((issue) => <p key={issue} role="alert">{issue}</p>)}{verifiedNote && <p data-el="runner-review-verified">{verifiedNote}</p>}{showUnverified && <label className="rg-composer-unverified" data-el="unverified-consent"><input type="checkbox" checked={state.unverified_ok === true} disabled={editLocked} onChange={(event) => { setState((s) => ({ ...s, unverified_ok: event.target.checked })); if (event.target.checked) setRereview((n) => n + 1) }} />{UNVERIFIED_LABEL}</label>}</div>
      <dl data-el="run-facts" data-data="">
        <div><dt>Engine</dt><dd>{native ? runtime?.name || 'Native agent' : 'TraceHarness'}<small>{native ? 'Your installed app' : fixed ? standInName(card?.name || 'Selected') : 'Configurable engine'}</small></dd></div>
        {/* a model or task still to choose is named once, above, under Before this can run */}
        {state.model_id && <div><dt>Model</dt><dd>{state.model_id}</dd></div>}{(task?.title || state.task_id) && <div><dt>Task</dt><dd>{task?.title || state.task_id}{task?.revision && <small>{task.revision}</small>}</dd></div>}
        <div><dt>Prompt</dt><dd>{new TextEncoder().encode(prompt).length.toLocaleString()} bytes · {configuration.prompt_mode}</dd></div>
        {nativeDraft?.enabled && <div><dt>Native profile</dt><dd>{nativeCounts ? `${nativeCounts.included} / ${nativeCounts.patchable} patchable included` : 'Exact inventory required'}<small>{nativeCounts ? `${nativeCounts.baseline} baseline · ${nativeCounts.replaced} replacement · ${nativeCounts.disabled} disabled` : 'Draft preserved; execution unavailable'}</small><small className="rg-mono">{nativeDraft.profile.inventory_sha256}</small></dd></div>}
      </dl><fieldset className="rg-composer-limits" disabled={editLocked}><legend>Run limits</legend>{limitsSentence ? <p className="rg-small rg-composer-limits-note" data-el="runner-enforced-limits">{limitsSentence}</p> : limitsBefore && <p className="rg-small rg-composer-limits-note" data-el="limits-local">{limitsBefore}</p>}{LIMIT_FIELDS.filter((field) => native || field.key !== 'max_steps').map((field) => <NumericField key={field.key} field={native && field.key === 'max_steps' ? { ...field, label: 'Model request cap', noun: 'model requests' } : field.key === 'max_output_tokens' && configuration.runtime_id === 'native-claude-code' ? { ...field, min: 2049 } : field} value={state.limits[field.key]} onChange={(value) => setState((s) => ({ ...s, limits: { ...s.limits, [field.key]: value } }))} />)}{native ? <p className="rg-small rg-mute">The request cap counts model calls; native tool actions are controlled by the runtime. The output cap clamps each provider request and its cost reservation. A low output cap can truncate a reply. Claude requires at least 2049 output tokens to retain its fixed 2048-token thinking budget.</p> : <p className="rg-small rg-mute">{configuration.limits.max_steps} steps · set by this harness</p>}</fieldset>
      {job && <div className="rg-small rg-composer-started" role="status" data-el="run-started"><p>Run <b>{runNames.current.get(job.id) || [harnessLabel, model?.name || state.model_id, task?.title || state.task_id].filter(Boolean).join(' · ')}</b>: {job.status.replaceAll('_', ' ')}. <button type="button" className="rg-tlink" onClick={() => goView('runs')}>Follow it in Runner jobs</button></p>
        <details className="rg-composer-details"><summary>Run details</summary><dl><div><dt>Job ID</dt><dd><span className="rg-hash">{job.id}</span></dd></div></dl></details></div>}
      {!needsCredential && <p className="rg-small rg-mute" data-el="runner-settings-key">Models other than mock use the key set in Settings on this computer.</p>}
      <p className="rg-small rg-mute">Selections stay in this tab. Saving a harness does not run a model.</p>

      <div className="rg-composer-service-note">{catalogError && <p role="alert">{catalogError}</p>}<button className="rg-btn" disabled={catalogLoading} onClick={refreshRunner}>Refresh runner</button><RefreshNote note={runnerNote} el="runner-refresh-note" /></div>
      </aside>
    </div>
    <details className="rg-composer-details" data-el="edit-configuration-json" open={runJsonOpen} ref={runJsonRef}>
      <summary onClick={(event) => { event.preventDefault(); setRunJsonOpen((open) => !open) }}>Edit configuration JSON</summary>
      {(runJsonOpen || runJsonPending) && <section aria-label="Configuration JSON editor"><ConfigurationEditor configuration={configuration} disabled={editLocked} onApply={(value) => applyDraft({ ...applyConfiguration(state, value), source: forkSource, notice: 'Applied the JSON. The fields now match it; Review run checks it again before it runs.' }, 'json-run')} onPendingChange={setRunJsonPending} notice={notice('json-run')} />
        <p className="rg-small rg-mute">The complete current configuration, with the runtime settings beside it, is the Full harness JSON in <button type="button" className="rg-tlink" onClick={() => goView('file')}>Configuration file</button>.</p></section>}
    </details>
    {forkError && <p role="alert">{forkError} <button className="rg-btn" onClick={() => setForkError('')}>Keep previous draft</button></p>}
    {forkSource?.value && <aside className="rg-pnl rg-pnl-b" aria-label="Draft source"><strong>Derived from {forkSource.title}</strong><p className="rg-small">{forkSource.note}</p>{forkSource.redacted && <p className="rg-small">Credential-shaped source values were redacted before copying this provenance into the draft.</p>}</aside>}
    </section>

    <section {...panel('experiments')}>
    {currentSetup}
    {/* many runs of a recorded dataset, launched by the console's own job runner: first, as it needs no local runner */}
    {view === 'experiments' && <RunSetupSection />}
    <section aria-label="Experiment dispatch"><ExperimentWorkspace configuration={configuration} catalog={catalog} credential={credential} credentialRequired={needsCredential} available={can('run.experiments') && catalog.execution_available && catalog.experiments_available !== false} historyServed={experimentsServed} disabled={editLocked || jsonPending || !!forkError} lease={experimentLease} onOpenJob={openJob} defaultOpen /></section>
    <PairedExperiments configuration={configuration} credential={credential} credentialRequired={needsCredential} available={can('run.experiments') && catalog.execution_available && catalog.experiments_available !== false} historyServed={experimentsServed} disabled={editLocked || !!readyIssues.length} lease={experimentLease} defaultOpen />
    <footer className="rg-composer-footer"><Go spec="shallowApply" className="rg-tlink">Preview one prompt across six shells</Go><span>Native runtimes and lab stand-ins are distinct engines.</span></footer>
    </section>

    <section {...panel('versions')}>
    {currentSetup}
    <section className="rg-store" aria-label="Where harnesses are kept" data-el="storage-places">
    <div className="rg-store-place" data-el="storage-place" data-tour="store-checkpoints"><h3>1 · Checkpoints in this tab</h3><p className="rg-store-where">Kept while this tab is open.</p>
    <div id={instanceId + '-checkpoints'} className="rg-composer-checkpoints">
      {checkpointData.warning && <p role="alert">{checkpointData.warning}</p>}
      {checkpointNotice && <p role="status">{checkpointNotice}</p>}
      {deletedCheckpoint && <button type="button" className="rg-btn" disabled={editLocked} onClick={undoCheckpointDeletion}>Undo checkpoint deletion</button>}
      {comparedCheckpoint && !checkpointComparison && checkpoints.some((row) => row.id === comparedCheckpoint) && <p role="status">Complete valid configuration values to compare with this checkpoint.</p>}
      {notice('checkpoint')}
      <ConfigurationLibrary entries={checkpoints} busy={editLocked} comparison={checkpointComparison} onCreate={createCheckpoint} onRename={renameStoredCheckpoint} onDelete={removeCheckpoint} onRestore={restoreStoredCheckpoint} onCompare={compareCheckpoint} onExport={(id) => downloadConfiguration(restoreCheckpoint(checkpoints, id), 'traceharness-checkpoint.json')} />
    </div></div>
    <div className="rg-store-place" data-el="storage-place" data-tour="store-file"><h3>2 · A file</h3><p className="rg-store-where">Anywhere you choose; import it back here.</p>
    <section className="rg-pnl rg-composer-files" aria-label="Import or export a file">
      <div className="rg-pnl-h"><h2>Import or export a file</h2></div>
      <div className="rg-pnl-b"><p className="rg-small rg-mute">Export saves the current setup as a JSON file you can keep or share. Import opens such a file as a new draft; Undo brings back what you had.</p>
        <div className="rg-row rg-wrap"><button className="rg-btn" disabled={editLocked} aria-busy={importing || undefined} onClick={() => importInput.current?.click()}>{importing ? 'Importing…' : 'Import configuration'}</button><button className="rg-btn" disabled={importing} onClick={exportConfiguration}>Export configuration</button></div>
        {notice('import')}
      </div>
    </section></div>
    <div className="rg-store-place" data-el="storage-place" data-tour="store-library"><h3>3 · This computer’s library</h3><p className="rg-store-where">Saved harnesses on this computer, by Save harness.</p>
      {HAS_LIBRARY ? <p className="rg-small" data-el="library-count">{library.length} minimal {library.length === 1 ? 'harness' : 'harnesses'} and {cards.filter((c) => c.savedHere).length} fixed {cards.filter((c) => c.savedHere).length === 1 ? 'prompt' : 'prompts'} saved on {LIBRARY.label}.</p>
        : <p className="rg-small rg-mute">A read-only export keeps no library; Save harness is in the local console.</p>}</div>
    <div className="rg-store-place" data-el="storage-place" data-tour="store-ids"><h3>4 · Minimal harnesses by ID</h3><p className="rg-store-where">Each saved minimal harness, reopened by its ID in Advanced settings.</p>
      {HAS_LIBRARY && <button type="button" className="rg-btn" disabled={editLocked} onClick={openSavedInAdvanced}>Reopen one in Advanced settings</button>}</div>
    </section>
    </section>

    <section {...panel('file')}>
    <section className="rg-pnl" aria-label="Configuration JSON editor" data-tour="json-editor"><ConfigurationEditor configuration={configuration} disabled={editLocked} onApply={(value) => applyDraft({ ...applyConfiguration(state, value), source: forkSource, notice: 'Applied the JSON. The fields now match it; Review run checks it again before it runs.' }, 'json')} onPendingChange={setJsonPending} notice={notice('json')} /></section>
    <HarnessJson source="Current editor draft" identity={`${fixed ? 'Stock preset · ' + card?.name : native ? 'Native runtime · ' + runtime?.name : 'Custom harness'} · not a historical run`}
      description={native ? 'The configuration file includes additional instructions, limits and any native prompt interventions. Inspect the baseline inventory and pinned runtime alongside it; unrecorded native internals remain unknown.' : 'The complete configuration file for the current harness, model, task and limits. Edits update this view; inspecting it never saves or runs anything.'}
      documents={[{ id: 'configuration', label: 'Configuration file', value: configuration, filename: 'traceharness-configuration.json' },
        { id: 'inventory', label: 'Native baseline inventory', value: native ? inventoryForRuntime?.inventory : null, filename: 'native-prompt-inventory.json' },
        { id: 'runtime', label: 'Runtime settings', value: runtime, filename: 'runtime.json' },
        { id: 'source', label: 'Source recording', value: forkSource?.value, filename: 'source-recording.json' }]} />
    </section>

    <section {...panel('runs')}>
    <section className="rg-pnl rg-composer-history" aria-label="Runner jobs" data-tour="recent-runs">
      <div className="rg-pnl-h"><h2>Runner jobs</h2>{catalog.runner.available && <button type="button" className="rg-btn" disabled={jobsLoading} aria-busy={jobsLoading || undefined} onClick={() => { runsRefresh.begin(jobsKey(recentJobs)); setJobsRevision((value) => value + 1) }}>{jobsLoading ? 'Refreshing runs…' : 'Refresh runs'}</button>}<RefreshNote note={runsNote} el="runs-refresh-note" /></div>
      <div className="rg-pnl-b"><p className="rg-small rg-mute">Runs retained for {LIBRARY.label || 'this runner'}.{catalog.scope === 'local' ? ' This list covers this server session; every run also stays in its dataset, under New workspace › Load existing data.' : ''} Opening a result leaves your editor configuration unchanged.</p>
        {jobsError && <p role="alert">{jobsError}</p>}{!jobsLoading && !recentJobs.length && !jobsError && <p>{catalog.runner.available ? `No submitted runs for ${LIBRARY.label || 'this runner'}.` : 'The runner is not connected, so no runs are listed.'}</p>}
        {!!recentJobs.length && <ul className="rg-composer-run-list">{recentJobs.slice(0, jobsVisible).map((row) => <li key={row.id} aria-current={job?.id === row.id ? 'true' : undefined}>
          <div><strong className="rg-hash">{row.id}</strong><span>{row.status.replaceAll('_', ' ')} · {gradeLabels[row.grade] || 'Not graded'}</span><time>{runTime(row.created_at)}</time></div>
          <button type="button" className="rg-btn" disabled={launching || !!openingJob} aria-label={'Open run ' + row.id} aria-busy={openingJob === row.id || undefined} onClick={() => openJob(row.id)}>{openingJob === row.id ? 'Opening…' : 'Open run'}</button>
        </li>)}</ul>}
        {recentJobs.length > jobsVisible && <button type="button" className="rg-btn" onClick={() => setJobsVisible((count) => count + 20)}>Show more runs</button>}
      </div>
    </section>
    {job && <section id={instanceId + '-job'} tabIndex={-1} className="rg-pnl rg-composer-job" aria-label="Current job">
      <div className="rg-pnl-h"><h2>Run {job.id}</h2><span className="meta">{job.status.replaceAll('_', ' ')}</span></div>
      <div className="rg-pnl-b"><p>{job.cancellation_requested && !terminal.has(job.status) ? 'Cancellation requested; waiting for confirmed termination.' : job.status === 'succeeded' ? 'Execution completed. The task grade is reported separately below.' : terminal.has(job.status) ? 'The runner reported a final state.' : 'Showing status reported by the execution service.'}</p>
        {!terminal.has(job.status) && <p className="rg-small">This run continues on the runner while its connection remains valid. You can return through Runner jobs after reloading.</p>}
        <p data-el="runner-job-grade"><strong>Task grade:</strong> {gradeLabels[job.grade] || 'Not reported'}</p>
        {isolationLabel(job.manifest) && <p className="rg-small" data-el="runner-job-isolation">{isolationLabel(job.manifest)}</p>}
        {verificationLabel(job.manifest) && <p className="rg-small" data-el="runner-job-verified">{verificationLabel(job.manifest)}</p>}
        {job.manifest && <dl className="rg-composer-job-identity">{['runtime_id', 'runtime_version', 'model_id', 'task_id', 'task_revision'].filter((name) => typeof job.manifest[name] === 'string').map((name) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{job.manifest[name]}</dd></div>)}</dl>}
        <HarnessJson key={job.id} source="Recorded run manifest" identity={`Run ${job.id}${job.manifest_sha256 ? ' · manifest SHA-256 ' + job.manifest_sha256 : ''}`}
          description="The complete manifest returned for this run: harness, prompts, runtime pins, model, task, limits and native interventions when recorded. Your editor draft is separate. The manifest artifact below provides the SHA-256-verified original file."
          documents={[{ id: 'manifest', label: 'Run manifest', value: job.manifest, filename: `manifest-${job.id}.json` }]} />
        {terminal.has(job.status) && SAFE_NAME.test(job.results_dir || '') && SAFE_NAME.test(job.run_id || '') && <div className="rg-row rg-wrap" data-el="runner-local-run"><Go spec={makeSpec('ds', job.results_dir)} className="rg-btn" label={'Open the dataset ' + job.results_dir}>Open the dataset</Go><Go spec={makeSpec('run', job.run_id)} className="rg-btn" label={'Open run ' + job.run_id}>Open the run</Go></div>}
        {job.manifest && <button className="rg-btn" disabled={editLocked || jsonPending} onClick={forkRunConfiguration}>Fork this run configuration</button>}
        {job.manifest_sha256 && <p className="rg-small rg-hash">Configuration {job.manifest_sha256}</p>}{(job.issues || []).map((issue) => <p key={issue} role="alert">{issue}</p>)}{jobError && <p role="alert">{jobError}</p>}
        <div className="rg-row rg-wrap"><button className="rg-btn" disabled={launching || !!openingJob} onClick={() => refreshJob()}>Refresh status</button>{!terminal.has(job.status) && <button className="rg-btn" disabled={cancelling || job.cancellation_requested || !!openingJob} onClick={() => refreshJob(true)}>{cancelling ? 'Requesting cancellation…' : 'Cancel run'}</button>}</div>
        {job.usage && <><dl className="rg-composer-usage">{Object.entries(job.usage).filter(([, value]) => value != null).map(([name, value]) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{name === 'cost_usd' ? '$' + value.toLocaleString(undefined, { maximumFractionDigits: 8 }) : value.toLocaleString()}</dd></div>)}</dl><p className="rg-small rg-mute">Only usage reported by the runner is shown. Missing token or cost totals are unconfirmed.</p></>}
        {terminal.has(job.status) && job.usage?.cost_usd === undefined && <p className="rg-small" data-el="runner-cost-unknown">Cost unknown · the runner did not report a cost total.</p>}
        {job.artifacts?.length > 0 && <ul className="rg-composer-artifacts" aria-label="Run artifacts">{job.artifacts.map((artifact) => <li key={artifact.name}><div><strong>{artifact.name}</strong><span>{artifact.bytes.toLocaleString()} bytes · SHA-256 verified before download</span></div><button type="button" className="rg-btn" aria-label={'Download ' + artifact.name} disabled={!!downloadingArtifact} onClick={() => downloadArtifact(artifact)}>{downloadingArtifact === artifact.name ? 'Verifying…' : 'Download'}</button></li>)}</ul>}
      </div>
    </section>}
    </section>
  </div>
}

/** The saved-harness panel in Advanced settings: a full-text search over the saved
 *  minimal harnesses, a "Showing X of Y" line and a reopen that asks the server for the harness by its ID. */
function SavedMinimal({ library, query, onQuery, selected, onSelect, onOpen, busy }) {
  const q = query.trim().toLowerCase()
  const shown = library.filter((row) => [row.id, row.prompt, row.policy, ...(row.tools || [])].join(' ').toLowerCase().includes(q))
  return <div className="rg-harness-library" data-el="member-harness-library">
    <h2>Your saved harnesses</h2>
    <label className="rg-fld">Find a saved harness
      <input type="search" className="rg-inp" value={query} disabled={busy} onChange={(event) => onQuery(event.target.value)} placeholder="Prompt, content ID, tool, or policy" />
    </label>
    <label className="rg-fld">Saved minimal harnesses
      <select className="rg-selc" value={selected} onChange={(event) => onSelect(event.target.value)} disabled={busy || !shown.length}>
        <option value="">{shown.length ? 'Choose a saved harness' : library.length ? 'No saved harness matches this search' : 'No minimal harnesses saved yet'}</option>
        {shown.map((row) => <option key={row.id} value={row.id}>{(row.prompt || '').replace(/\s+/g, ' ').slice(0, 80)} · {row.policy} · {row.max_steps} steps · {row.id}</option>)}
      </select>
    </label>
    <button type="button" className="rg-btn" disabled={!selected || busy} onClick={onOpen}>Open selected harness</button>
    <p className="rg-small">Showing {shown.length} of {library.length} saved minimal harnesses.</p>
    <p className="rg-small">Opening a saved harness replaces the current editor draft. Drafts stay in this tab until you save them.</p>
  </div>
}

export const views = {
  // the crumb is One run of this same page: on One run it says "you are here"; on another view it switches back in place
  harnesses: { tag: 'cfg', title: () => 'Harnesses', crumbs: (args = []) => [['Harnesses', harnessSpec(withoutDirective(args), 'setup')], [HARNESS_VIEWS.find((v) => v.id === harnessView(args)).label]], render: HarnessComposer,
    // another model or harness in Change keeps this page (Run setup under Experiments plans for it): only c= changes
    retarget: (args = []) => harnessSpec(args, harnessView(args)),
    // Run setup (Experiments) is outside the Student Lab guide, as it was at an:<dir>:setup
    outsideGuided: (args = []) => harnessView(args) === 'experiments',
    palette: () => [{ title: 'Harnesses', detail: 'Choose a harness, model, task and prompt', spec: 'harnesses', keywords: 'native claude codex openrouter fixed minimal flexible run configuration' },
      // found by typing; it takes no place in the empty list's suggestions
      { title: 'Edit configuration JSON', detail: 'Harnesses · One run · the configuration as JSON, with Apply JSON', spec: 'harnesses:json', keywords: 'expand json configuration editor apply', pick: false }] },
}
