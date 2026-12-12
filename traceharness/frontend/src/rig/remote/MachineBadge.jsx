/* Rig · remote/MachineBadge.jsx — which machine this console works on, at the right of the top bar (docs/REMOTE.md),
   like VS Code's corner badge. Here: "This computer", and under Work on every machine of your SSH config by name (a
   connection still open first; one connected to before with its folder, one click connects again; any other opens
   Connect filled in with it), then Another machine…. Choosing a machine moves the tab to the console there, with its
   workspaces and datasets. A machine's GPUs and runs are the Machines place of the top bar. On another machine: its
   name, the folder and Disconnect, which returns the tab to this computer's console. */
import { useEffect, useState } from 'react'
import { useApi, invalidate } from '../data'
import { Icon, Menu } from '../ui'
import { MODE, useEnvironment } from '../../environment'
import { useRig } from '../context'
import { pagesOpened } from '../machine/machineApi'
import { ConnectDialog } from './ConnectDialog'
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

const HOSTS_SHOWN = 8   // machines of the SSH config listed by name; the rest are under Another machine…

export function MachineBadge() {
  useEnvironment()
  const away = MODE !== 'export' && R.onAnotherMachine()
  const here = useApi(away ? '/remote/here' : null)
  const remote = away && here.data ? here.data.remote : null
  const [open, setOpen] = useState(false)
  const [preset, setPreset] = useState(null)   // a machine connected to before, to connect to again
  const [at, setAt] = useState(null)           // a machine never connected to, filled in
  const [used, setUsed] = useState(R.usedHere)
  const known = away ? [] : R.knownMachines()
  const back = useDisconnectOnReturn(MODE !== 'export' && !away)
  const live = useApi(!away && (used || back || known.length > 0) ? '/remote/status' : null)
  // the machines of ~/.ssh/config, read once the menu is opened: a page asks the server nothing on its own
  const [asked, setAsked] = useState(false)
  const hosts = useApi(asked && MODE !== 'export' && !away ? '/remote/hosts' : null)
  const { openTab } = useRig()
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
  const connect = (k) => { setPreset(k); setAt(null); setOpen(true) }
  const connectAt = (host) => { setPreset(null); setAt(host); setOpen(true) }
  const started = () => { R.markUsed(); setUsed(true) }
  // every machine once: the ones this browser has used first, then the rest in the SSH config's order
  const aliases = ((hosts.data && hosts.data.aliases) || []).slice(0, HOSTS_SHOWN)
  const names = [...new Set([...known.map((k) => k.host), ...pagesOpened(), ...aliases])]
  const fresh = names.filter((h) => !known.some((k) => k.host === h) && !conns.some((c) => c.host === h))
  return (
    <span className="rg-rem-badge" data-el="machine-badge">
      <Menu el="machine-menu" buttonClassName="rg-rem-btn" buttonLabel="Which machine this console works on" onOpen={() => setAsked(true)}
        label={<><Icon name="monitor" size={14} /><span className="rg-rem-lbl">This computer</span></>}
        items={[
          { heading: 'Work on' },
          { label: 'This computer', el: 'machine-here', current: true, onClick: () => openTab('workspaces') },
          ...conns.flatMap((c) => [
            c.url && { label: `${c.host} · ${c.folder} · connected`, onClick: () => R.goTo(R.remoteUrl(c.url, c.id)) },
            { label: `Disconnect ${c.host}`, onClick: () => R.disconnectMachine(c.id).finally(() => invalidate('/remote/status')) },
          ]),
          ...again.map((k) => ({ label: `${k.host} · ${k.folder}`, el: 'machine-again', title: `Open TraceHarness on ${k.host}, in ${k.folder}`, onClick: () => connect(k) })),
          ...fresh.map((h) => ({ label: h, el: 'machine-at', title: `Open TraceHarness on ${h}: it finds your data there, then Connect`, onClick: () => connectAt(h) })),
          { label: 'Another machine…', el: 'machine-connect', onClick: () => connect(null) },
        ]} />
      <ConnectDialog key={preset ? `${preset.host}\u0000${preset.folder}` : at ? `at\u0000${at}` : 'new'} open={open} preset={preset} host={at}
        onClose={() => { setOpen(false); setPreset(null); setAt(null) }} onStart={started} />
    </span>
  )
}
