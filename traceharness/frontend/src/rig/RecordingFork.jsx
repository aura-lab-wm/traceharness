import { useId, useState } from 'react'
import { useRig } from './context'
import { Icon } from './ui'
import { makeSpec } from './route'
import { prepareHarnessJSON } from './harness-json'
import { configurationFromRecordedHarness } from './configuration-from-recording'
import { parseConfiguration } from './views/harness-composer-state'
import { readDraft, writeDraft } from './views/shallow-drafts'
import { encodeJSON } from '../json'
import './RecordingFork.css'

// a harness digest as the ledger writes it; the fork leaves any other hash out rather than fail on it
const DIGEST = /^(?:[a-f0-9]{12}|[a-f0-9]{64})$/

export function safeRecordingSource(value) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.title !== 'string' || value.title.length > 200
      || value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2000)
      || !value.value || typeof value.value !== 'object' || Array.isArray(value.value)
      || value.hash != null && (typeof value.hash !== 'string' || !DIGEST.test(value.hash))) return null
    const prepared = prepareHarnessJSON(value)
    if (!prepared.json || new TextEncoder().encode(prepared.json).length > 2 * 1024 * 1024) return null
    return { ...JSON.parse(prepared.json), redacted: !!value.redacted || prepared.redactions > 0 }
  } catch { return null }
}

export function stagedRecordingFork(args = []) {
  if (args[0] !== 'fork') return null
  const value = readDraft('recorded-fork')
  if (!value || typeof args[1] !== 'string' || value.request_id !== args[1]) {
    return { error: 'This recorded fork is no longer available in this tab. Open its run and fork it again.' }
  }
  // applied once already: the draft made from it (and edited since) is the page's own now
  if (value.applied === true) return { applied: true, request_id: value.request_id }
  try {
    const source = safeRecordingSource(value.source)
    if (!source) throw new Error()
    return { request_id: value.request_id, configuration: parseConfiguration(encodeJSON(value.configuration)), source }
  } catch {
    return { error: 'The recorded fork is incomplete or unsupported. Your previous draft has been kept.' }
  }
}

/** The staged fork `requestId` has made its draft: showing the tab again (a tab switch, Back, a reload) keeps
 *  the reader's edits instead of applying the recorded configuration over them. */
export function markRecordingForkApplied(requestId) {
  const value = readDraft('recorded-fork')
  if (value && value.request_id === requestId && value.applied !== true) writeDraft('recorded-fork', { ...value, applied: true })
}

/** Fork the recorded snapshot `{ config, source, hash }` into an editable draft. Only settings TraceHarness recorded
 *  (`source` 'ledger') can be forked; `model` and `task` start the draft, `name` says where it came from. */
export function ForkRecordedHarness({ snapshot, model, task, name }) {
  const { openTab } = useRig()
  const id = useId()
  const [failure, setFailure] = useState('')
  let configuration, reason = ''
  try {
    if (!snapshot.config) throw new Error('No harness settings were recorded for this snapshot.')
    if (snapshot.source !== 'ledger') throw new Error('This source is partial or reconstructed. Its JSON can be exported, but an original executable harness cannot be recovered from it.')
    configuration = parseConfiguration(encodeJSON(configurationFromRecordedHarness({ harness: snapshot.config, modelId: model || '', taskId: task || '' })))
  } catch (cause) { reason = cause.message }
  function fork() {
    if (!configuration) return
    try {
      const prepared = prepareHarnessJSON(snapshot.config)
      const request_id = crypto.randomUUID()
      const source = { kind: 'Recorded ledger', title: name, hash: typeof snapshot.hash === 'string' && DIGEST.test(snapshot.hash) ? snapshot.hash : null,
        value: JSON.parse(prepared.json), redacted: prepared.redactions > 0,
        note: 'Forked from recorded engine settings. Dispatch time, dollar and output-token caps are new limits; model/task availability and runtime compatibility require fresh runner review.' }
      const issue = writeDraft('recorded-fork', { request_id, configuration, source })
      if (issue) throw new Error(issue)
      setFailure('')
      openTab(makeSpec('harnesses', 'fork', request_id))
    } catch (cause) { setFailure(cause.message || 'The fork could not be opened. The recording is unchanged.') }
  }
  return <div className="rg-recfork">
    <button type="button" className="rg-btn rg-recfork-b" disabled={!configuration} aria-describedby={id} onClick={fork}><Icon name="fork" size={14} />Fork this harness</button>
    <div className="rg-recfork-t">
      <p className="rg-recfork-lead">Create an editable draft from this snapshot.</p>
      <p id={id} className={reason ? 'rg-recfork-why off' : 'rg-recfork-why'}>{reason || 'The recorded settings are copied into a new draft. Review its model, task and resource caps before dispatching.'}</p>
    </div>
    {failure && <p role="alert" className="rg-recfork-err">{failure}</p>}
  </div>
}
