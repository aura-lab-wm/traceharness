/* Rig · remote/MachineBadge.jsx — which machine this console runs on, at the right of the top bar (docs/REMOTE.md),
   like VS Code's corner badge. Here: "This computer", with Connect to a machine…, each machine connected to before
   (one click connects again), Serve a model on a machine…, and any connection or served model still open. On another machine: its name, the folder and Disconnect, which returns the
   tab to this computer's console. */
import { useEffect, useState } from 'react'
import { useApi, invalidate } from '../data'
import { Icon, Menu } from '../ui'
import { MODE, useEnvironment } from '../../environment'
import { ConnectDialog } from './ConnectDialog'
import { ServeDialog } from './ServeDialog'
import * as R from './remoteApi'
import './remote.css'

/** Back on this computer with ?disconnect=<id>: end that connection, and keep the address clean. */
function useDisconnectOnReturn(on) {
  const [back] = useState(() => (on ? new URLSearchParams(window.location.search).get('disconnect') : null))
  useEffect(() => {
    if (!back) return
    window.history.replaceState(null, '', window.location.pathname + window.location.hash)
    R.disconnectMachine(back).catch(() => {}).finally(() => invalidate('/remote/status'))
  }, [back])
  return !!back
}

/** On the machine with ?connection=<id>: keep it for Disconnect, and keep the address clean. */
function useConnectionId(on) {
  useEffect(() => {
    if (!on) return
    const id = new URLSearchParams(window.location.search).get('connection')
    if (!id) return
    try { sessionStorage.setItem(R.CONNECTION_KEY, id) } catch { /* private window: Disconnect still goes back */ }
    window.history.replaceState(null, '', window.location.pathname + window.location.hash)
  }, [on])
}

function storedId() { try { return sessionStorage.getItem(R.CONNECTION_KEY) } catch { return null } }

export function MachineBadge() {
  useEnvironment()
  const away = MODE !== 'export' && R.onAnotherMachine()
  const here = useApi(away ? '/remote/here' : null)
  const remote = away && here.data ? here.data.remote : null
  const [open, setOpen] = useState(false)
  const [preset, setPreset] = useState(null)   // a machine connected to before, to connect to again
  const [used, setUsed] = useState(R.usedHere)
  const known = away ? [] : R.knownMachines()
  const back = useDisconnectOnReturn(MODE !== 'export' && !away)
  const live = useApi(!away && (used || back || known.length > 0) ? '/remote/status' : null)
  const serving = useApi(!away && used ? '/remote/served' : null)
  const [serve, setServe] = useState(null)   // null: closed; {}: a new one; { start }: one already serving
  useConnectionId(!!remote)
  if (MODE === 'export' || (away && !remote)) return null
  if (remote) {
    return (
      <span className="rg-rem-badge on" data-el="machine-badge">
        <Menu el="machine-menu" buttonClassName="rg-rem-btn" buttonLabel={`On ${remote.label}: ${remote.folder}`}
          label={<><span className="rg-rem-dot" aria-hidden="true" />{remote.label}</>}
          items={[
            { label: remote.folder, disabled: true },
            remote.back && { label: 'Disconnect', el: 'machine-disconnect', onClick: () => R.goTo(R.backUrl(remote.back, storedId())) },
          ]} />
      </span>
    )
  }
  const conns = (live.data && live.data.connections) || []
  const again = known.filter((k) => !conns.some((c) => c.host === k.host && c.folder === k.folder))
  const connect = (k) => { setPreset(k); setOpen(true) }
  const served = (serving.data && serving.data.served) || []
  const stopServing = (id) => R.stopServed(id).catch(() => {}).finally(() => { invalidate('/remote/served'); invalidate('/models') })
  const started = () => { R.markUsed(); setUsed(true) }
  return (
    <span className="rg-rem-badge" data-el="machine-badge">
      <Menu el="machine-menu" buttonClassName="rg-rem-btn" buttonLabel="Which machine this console works on"
        label={<><Icon name="monitor" size={14} /><span className="rg-rem-lbl">This computer</span></>}
        items={[
          { label: 'Connect to a machine…', el: 'machine-connect', onClick: () => connect(null) },
          ...again.map((k) => ({ label: `Connect to ${k.host} · ${k.folder}`, el: 'machine-again', onClick: () => connect(k) })),
          ...conns.flatMap((c) => [
            c.url && { label: `Open ${c.host} · ${c.folder}`, onClick: () => R.goTo(R.remoteUrl(c.url, c.id)) },
            { label: `Disconnect ${c.host}`, onClick: () => R.disconnectMachine(c.id).finally(() => invalidate('/remote/status')) },
          ]),
          { label: 'Serve a model on a machine…', el: 'machine-serve', onClick: () => setServe({}) },
          ...served.flatMap((x) => [
            { label: `Models on ${x.host} · GPU ${x.gpu.index}`, onClick: () => setServe({ start: x }) },
            { label: `Stop serving on ${x.host}`, onClick: () => stopServing(x.id) },
          ]),
        ]} />
      <ConnectDialog key={preset ? `${preset.host}\u0000${preset.folder}` : 'new'} open={open} preset={preset}
        onClose={() => { setOpen(false); setPreset(null) }} onStart={started} />
      {serve && <ServeDialog start={serve.start || null} onClose={() => setServe(null)} onStart={started} />}
    </span>
  )
}
