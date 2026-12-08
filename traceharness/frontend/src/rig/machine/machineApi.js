/* Rig · machine/machineApi.js — the calls behind a machine's page (docs/REMOTE.md). `here` is this computer. Each is a
   POST where it logs in to the machine; the cross-site guard covers writes only. */
import { api } from '../../api'

export const HERE = 'here'
export const PAGES_KEY = 'rig.machine.pages'
const PAGES_MAX = 5
const post = (path, body) => api(path, { method: 'POST', body })

export const machineStatus = (host) => post('/remote/machine', { host })
export const stopJob = (host, j) => post('/remote/machine/stop', { host, pid: j.pid, started: j.started, cmd: j.cmd })
export const machinePicks = (host, field, freeGb, mineGb) => post('/remote/machine/picks', { host, field, free_gb: freeGb, mine_gb: mineGb })
export const startUsing = (host, j) => post('/remote/machine/use', { host, pid: j.pid, port: j.server.port })
export const stopUsing = (id) => post('/remote/machine/unuse', { id })
export const serveHere = (gguf, quant) => post('/remote/serve-here', { gguf, quant })

/** What Ollama downloads for a pick: its own name, else the GGUF file on Hugging Face at llmfit's quantization. */
export const pullName = (p) => p.ollama || `hf.co/${p.gguf}:${p.quant}`

const gb = (mib) => (mib == null ? null : Math.round((mib / 1024) * 10) / 10)
export const gbOf = gb

/** Memory a GPU has free now, and what your own jobs on it hold (they would give it back if stopped), in GB. */
export function room(gpu) {
  const mine = (gpu.jobs || []).filter((j) => j.mine && j.mib).reduce((s, j) => s + j.mib, 0)
  return { free: gb(gpu.free_mib || 0), mine: gb(mine) }
}

/** The GPU a model would best go on: the most room, your own jobs counted as room. */
export function bestGpu(gpus) {
  let best = null
  for (const g of gpus || []) {
    const r = room(g)
    if (!best || r.free + r.mine > best.r.free + best.r.mine) best = { g, r }
  }
  return best ? best.g.index : null
}

export function pagesOpened() {
  try {
    const v = JSON.parse(localStorage.getItem(PAGES_KEY) || '[]')
    return Array.isArray(v) ? v.filter((h) => typeof h === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(h) && h !== HERE) : []
  } catch { return [] }
}

export function rememberPage(host) {
  if (host === HERE) return
  try { localStorage.setItem(PAGES_KEY, JSON.stringify([host, ...pagesOpened().filter((h) => h !== host)].slice(0, PAGES_MAX))) } catch { /* the page still opens */ }
}
