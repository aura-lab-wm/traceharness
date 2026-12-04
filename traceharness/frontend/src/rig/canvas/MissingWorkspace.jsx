/* Rig · canvas/MissingWorkspace.jsx — a ws:<id> link to a workspace that did not open. One in the Trash says so and
   offers Restore, which puts it back and opens it; one that is nowhere says that. Any other failure is the usual
   error state. */
import { useState } from 'react'
import { useApi } from '../data'
import { ErrorState, Loading, Empty } from '../ui'
import { openWorkspace, restoreWorkspace } from '../workspaces'

const errText = (e) => String((e && e.message) || e || 'unknown error')

export function MissingWorkspace({ id, error, onRetry }) {
  const gone = !!error && error.status === 404
  const trash = useApi(gone ? '/workspaces/trash' : null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  if (!gone) return <ErrorState error={error} onRetry={onRetry} what="This workspace" />
  if (!trash.data && !trash.error) return <Loading label="Looking for this workspace in the Trash…" />
  const doc = trash.data && (trash.data.workspaces || []).find((w) => w.id === id)
  if (!doc) {
    return (
      <Empty el="workspace-missing" title="No workspace has this address." actions={[{ label: 'My Workspaces', spec: 'workspaces', primary: true }]}>
        <span className="rg-mono">{id}</span> is neither among your workspaces nor in the Trash{trash.error ? ` (the Trash could not be read: ${errText(trash.error)})` : ''}.
      </Empty>
    )
  }
  const restore = async () => {
    setBusy(true); setErr('')
    try { await restoreWorkspace(id); await openWorkspace(id) } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }
  return (
    <Empty el="workspace-trashed" title={`${doc.name || id} is in the Trash.`}
      actions={[{ label: busy ? 'Restoring…' : 'Restore', onClick: busy ? undefined : restore, primary: true }, { label: 'My Workspaces', spec: 'workspaces' }]}>
      It was deleted, not erased: Restore puts it back among your workspaces, with its pins, notes and canvas, and opens it.
      {err && <p className="rg-new-warn" role="alert" data-el="workspace-restore-error">It was not restored: {err}</p>}
    </Empty>
  )
}
