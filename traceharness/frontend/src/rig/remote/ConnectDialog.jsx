/* Rig · remote/ConnectDialog.jsx — Connect to a machine (docs/REMOTE.md): pick a machine of your SSH config and the
   folder TraceHarness may use there, Check what it has, then Connect: each step ticks, and the tab moves to the
   console on that machine, which is then kept (remoteApi.rememberMachine). Opened on one of those (`preset`), it
   connects at once; opened on a machine never connected to (`host`), it is only filled in. */
import { useEffect, useRef, useState } from 'react'
import { fmt } from '../data'
import { Modal } from '../ui'
import { MachineFields, NoHosts, Steps, useMachine } from './Machine'
import * as R from './remoteApi'
import './remote.css'

function CheckLines({ c, host }) {
  if (c.error) return <p className="rg-rem-err" role="alert">{c.error}</p>
  const n = (c.datasets || []).length
  return (
    <ul className="rg-rem-said">
      <li>{host} has Python {c.python}{!c.ok_python && <b className="rg-red"> · TraceHarness needs 3.10 or newer</b>}</li>
      <li><span className="rg-mono rg-break">{c.folder}</span>{' · '}
        {c.exists ? <>{fmt.plural(n, 'dataset')}{n > 0 && <span className="rg-mute">: {c.datasets.slice(0, 6).join(', ')}{n > 6 ? ', …' : ''}</span>}</> : 'a new folder, made when you connect'}
        {!c.writable && <b className="rg-red"> · not writable</b>}</li>
      {c.unsafe ? <li className="rg-red">{c.unsafe} can be changed by other users: pick a folder only you can write.</li>
        : <li>{c.installed ? 'TraceHarness is already there.' : 'TraceHarness will be copied there once (about 4 MB, then its packages from PyPI).'}</li>}
    </ul>
  )
}

export function ConnectDialog({ open, onClose, onStart, preset = null, host: at = null }) {
  const m = useMachine(open, (preset && preset.host) || at)
  const [folder, setFolder] = useState(preset ? preset.folder : R.DEFAULT_FOLDER)
  const [said, setSaid] = useState(null)
  const [busy, setBusy] = useState(false)
  const [conn, setConn] = useState(null)
  const host = m.host

  // a connection under way: ask for its steps until it is ready (then go there) or failed
  useEffect(() => {
    if (!conn || conn.state !== 'connecting') return undefined
    const t = setTimeout(() => {
      R.connectionStatus(conn.id).then((next) => {
        setConn(next)
        if (next.state === 'ready' && next.url) arrive(next)
      }, (e) => setConn({ ...conn, state: 'failed', error: e.message }))
    }, 500)
    return () => clearTimeout(t)
  }, [conn])

  const check = async () => {
    setBusy(true); setSaid(null)
    try { setSaid(await R.checkMachine(host, folder.trim())) } catch (e) { setSaid({ error: e.message }) }
    setBusy(false)
  }
  // connected: keep the machine and folder for next time, then go there
  const arrive = (c) => { R.rememberMachine(host, folder.trim()); R.goTo(R.remoteUrl(c.url, c.id)) }
  const go = async () => {
    setBusy(true)
    try {
      const c = await R.connectMachine(host, folder.trim())
      R.markUsed()
      if (onStart) onStart()
      setConn(c)
      if (c.state === 'ready' && c.url) arrive(c)
    } catch (e) { setConn({ state: 'failed', error: e.message, steps: [] }) }
    setBusy(false)
  }
  // a machine connected to before: one click in the badge, so connect without a second one here
  const started = useRef(false)
  useEffect(() => {
    if (!open || !preset || started.current) return
    started.current = true
    go()
  })
  // closing while it connects ends that connection: nothing is left to start on the machine afterwards
  const close = () => {
    if (conn && conn.id && conn.state === 'connecting') R.disconnectMachine(conn.id).catch(() => {})
    setConn(null); setSaid(null); onClose()
  }
  const connecting = conn && conn.state === 'connecting'
  return (
    <Modal open={open} onClose={close} title="Connect to a machine" el="connect-dialog" width="36rem"
      footer={<div className="rg-row rg-rem-foot">
        <button type="button" className="rg-btn" onClick={check} disabled={!host || busy || connecting}>Check</button>
        <span className="rg-grow" />
        <button type="button" className="rg-btn" onClick={close}>Cancel</button>
        <button type="button" className="rg-btn pri" onClick={go} disabled={!host || busy || connecting}>Connect</button>
      </div>}>
      <p className="rg-small rg-dim">Work with the datasets of one folder on a lab machine, over your own SSH connection. Only that folder is read or written; your keys and API key stay on this computer.</p>
      <div className="rg-rem-fields">
        <MachineFields m={m} onChange={() => setSaid(null)} />
        <label className="rg-fld rg-rem-span">Folder on that machine
          <input className="rg-inp rg-mono" aria-label="Folder on that machine" value={folder} onChange={(e) => { setFolder(e.target.value); setSaid(null) }} />
        </label>
      </div>
      <NoHosts m={m} />
      {said && <div className="rg-rem-check" data-el="connect-check"><CheckLines c={said} host={host} /></div>}
      {conn && <Steps steps={conn.steps} el="connect-steps" />}
      {conn && conn.error && <p className="rg-rem-err" role="alert" data-el="connect-error">{conn.error}</p>}
    </Modal>
  )
}
