/* Rig · remote/remoteApi.js — the console's calls for working on another machine over SSH (docs/REMOTE.md). */
import { api } from '../../api'
import { reasonFor } from '../../environment'

/** Is this console the one on another machine? /api/environment says so before the first paint: there the capabilities
 *  remote mode leaves off read remote_off. No request of its own, so pages here ask nothing more. */
export const onAnotherMachine = () => reasonFor('capture.local') === 'remote_off'
/** Set once this tab has started a connection: only then does the badge ask which connections are open. */
export const USED_KEY = 'rig.remote.used'
export function usedHere() { try { return sessionStorage.getItem(USED_KEY) === '1' } catch { return false } }
export function markUsed() { try { sessionStorage.setItem(USED_KEY, '1') } catch { /* private window */ } }

/** Where this tab keeps the connection it came through, so Disconnect can name it to the console it returns to. */
export const CONNECTION_KEY = 'rig.remote.connection'
export const DEFAULT_FOLDER = '~/traceharness-lab'

/** The machines this browser connected to, newest first: the machine's name and the folder, nothing else (the keys
 *  stay in ~/.ssh). The badge offers each again in one click. */
export const MACHINES_KEY = 'rig.remote.machines'
const MACHINES_MAX = 5
export function knownMachines() {
  try {
    const v = JSON.parse(localStorage.getItem(MACHINES_KEY) || '[]')
    return Array.isArray(v) ? v.filter((x) => x && typeof x.host === 'string' && typeof x.folder === 'string').map(({ host, folder }) => ({ host, folder })) : []
  } catch { return [] }
}
export function rememberMachine(host, folder) {
  const rest = knownMachines().filter((x) => !(x.host === host && x.folder === folder))
  try { localStorage.setItem(MACHINES_KEY, JSON.stringify([{ host, folder }, ...rest].slice(0, MACHINES_MAX))) } catch { /* private window */ }
}

/** Leave for another console (the one on the machine, or this computer's again). A function of its own so a test can
 *  watch it instead of navigating. */
export function goTo(url) { window.location.assign(url) }

/** The console on the machine, told which connection it came through. */
export const remoteUrl = (url, id) => `${url}?connection=${encodeURIComponent(id)}#/rig/workspaces`
/** A machine's page in this computer's console: the connection stays open, so Back returns to the machine. */
export const machineUrl = (back, host) => `${back}/#/rig/machine:${encodeURIComponent(host)}`
/** This computer's console, told which connection to end. */
export const backUrl = (back, id) => (id ? `${back}/?disconnect=${encodeURIComponent(id)}#/rig/workspaces` : `${back}/#/rig/workspaces`)

export const checkMachine = (host, folder) => api('/remote/check', { method: 'POST', body: { host, folder } })
export const connectMachine = (host, folder) => api('/remote/connect', { method: 'POST', body: { host, folder } })
export const connectionStatus = (id) => api(`/remote/status?id=${encodeURIComponent(id)}`)
export const disconnectMachine = (id) => api('/remote/disconnect', { method: 'POST', body: { id } })

/* Serving a model on a machine: Ollama on one GPU there, its models run here as <machine>/<model> at $0. */
export const machineGpus = (host) => api('/remote/gpus', { method: 'POST', body: { host } })
export const serveModel = (host, gpu, folder) => api('/remote/serve', { method: 'POST', body: { host, gpu, folder } })
export const servedStatus = (id) => api(`/remote/served?id=${encodeURIComponent(id)}`)
export const modelSize = (id, name) => api(`/remote/served/size?id=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}`)
export const pullModel = (id, name) => api('/remote/served/pull', { method: 'POST', body: { id, name } })
export const stopServed = (id) => api('/remote/served/stop', { method: 'POST', body: { id } })
