/* Rig · remote/ConnectDialog.jsx — Connect to a machine (docs/REMOTE.md): pick a machine of your SSH config and the
   folder TraceHarness may use there, Check what it has, then Connect: each step ticks, and the tab moves to the
   console on that machine. */
import { useEffect, useState } from 'react'
import { useApi, fmt } from '../data'
import { Modal } from '../ui'
import * as R from './remoteApi'
import './remote.css'

const MARK = { todo: '○', doing: '…', done: '✓', failed: '✗' }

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

export function ConnectDialog({ open, onClose, onStart }) {
  const hosts = useApi(open ? '/remote/hosts' : null)
  const aliases = (hosts.data && hosts.data.aliases) || []
  const patterns = (hosts.data && hosts.data.patterns) || []
  const [pick, setPick] = useState(null)
  const [typed, setTyped] = useState('')
  const [folder, setFolder] = useState(R.DEFAULT_FOLDER)
  const [said, setSaid] = useState(null)
  const [busy, setBusy] = useState(false)
  const [conn, setConn] = useState(null)
  const chosen = pick === null ? aliases[0] || '' : pick
  const host = chosen || typed.trim()

  // a connection under way: ask for its steps until it is ready (then go there) or failed
  useEffect(() => {
    if (!conn || conn.state !== 'connecting') return undefined
    const t = setTimeout(() => {
      R.connectionStatus(conn.id).then((next) => {
        setConn(next)
        if (next.state === 'ready' && next.url) R.goTo(R.remoteUrl(next.url, next.id))
      }, (e) => setConn({ ...conn, state: 'failed', error: e.message }))
    }, 500)
    return () => clearTimeout(t)
  }, [conn])

  const check = async () => {
    setBusy(true); setSaid(null)
    try { setSaid(await R.checkMachine(host, folder.trim())) } catch (e) { setSaid({ error: e.message }) }
    setBusy(false)
  }
  const go = async () => {
    setBusy(true)
    try {
      const c = await R.connectMachine(host, folder.trim())
      R.markUsed()
      if (onStart) onStart()
      setConn(c)
      if (c.state === 'ready' && c.url) R.goTo(R.remoteUrl(c.url, c.id))
    } catch (e) { setConn({ state: 'failed', error: e.message, steps: [] }) }
    setBusy(false)
  }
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
        <label className="rg-fld">Machine
          <select className="rg-selc" aria-label="Machine" value={chosen} onChange={(e) => { setPick(e.target.value); setSaid(null) }}>
            {aliases.map((h) => <option key={h} value={h}>{h}</option>)}
            <option value="">Another machine…</option>
          </select>
        </label>
        {chosen === '' && (
          <label className="rg-fld">Machine name
            <input className="rg-inp" aria-label="Machine name" value={typed} placeholder={patterns.length ? `e.g. a name like ${patterns.join(', ')}` : 'a Host of your ~/.ssh/config'}
              onChange={(e) => { setTyped(e.target.value); setSaid(null) }} />
          </label>
        )}
        <label className="rg-fld rg-rem-span">Folder on that machine
          <input className="rg-inp rg-mono" aria-label="Folder on that machine" value={folder} onChange={(e) => { setFolder(e.target.value); setSaid(null) }} />
        </label>
      </div>
      {hosts.data && !aliases.length && !patterns.length && <p className="rg-small rg-amb" data-el="connect-no-hosts">No machine is in ~/.ssh/config yet: add a Host there, connect once in a terminal, then come back.</p>}
      {said && <div className="rg-rem-check" data-el="connect-check"><CheckLines c={said} host={host} /></div>}
      {conn && (conn.steps || []).length > 0 && (
        <ol className="rg-rem-steps" data-el="connect-steps">{conn.steps.map((s) => (
          <li key={s.id} className={`rg-rem-step ${s.state}`}><span className="rg-rem-mark" aria-hidden="true">{MARK[s.state] || '○'}</span>
            <span>{s.label}{s.detail && <span className="rg-mute"> · {s.detail}</span>}</span></li>))}</ol>
      )}
      {conn && conn.error && <p className="rg-rem-err" role="alert" data-el="connect-error">{conn.error}</p>}
    </Modal>
  )
}
