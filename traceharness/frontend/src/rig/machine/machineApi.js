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

/* Pause a job of yours to free its GPU, and start it again (remote/pause_job.py runs on the machine). */
export const pausePreview = (host, j) => post('/remote/machine/pause/preview', { host, pid: j.pid, started: j.started, cmd: j.cmd })
export const pauseJob = (host, j, whole, gpus, run) => post('/remote/machine/pause', {
  host, pid: j.pid, started: j.started, cmd: j.cmd, whole, gpus, ...(whole && run ? { root_pid: run.pid, root_started: run.started } : {}) })
export const pausedJobs = (host) => post('/remote/machine/paused', { host })
export const resumePaused = (host, id) => post('/remote/machine/resume', { host, id })
export const forgetPaused = (host, id) => post('/remote/machine/forget', { host, id })

/* Models from the Hugging Face Hub, and the ones a machine's page remembers (remote/hub.py). */
export const hubSearch = (text) => api(`/remote/hub/search?q=${encodeURIComponent(text)}`)
export const hubFiles = (repo) => api(`/remote/hub/files?repo=${encodeURIComponent(repo)}`)
export const keptModels = (host) => api(`/remote/kept?host=${encodeURIComponent(host)}`)
export const keepModel = (host, m) => post('/remote/kept', {
  host, name: m.name, gguf: m.gguf || null, ollama: m.ollama || null, quant: m.quant || '', gb: m.gb ?? null, pictures: !!m.pictures })
export const forgetModel = (host, m) => post('/remote/kept/forget', { host, name: m.name, quant: m.quant || '' })

/** What Ollama downloads for a pick: its own name, else the GGUF file on Hugging Face at llmfit's quantization. */
export const pullName = (p) => p.ollama || `hf.co/${p.gguf}:${p.quant}`

const gb = (mib) => (mib == null ? null : Math.round((mib / 1024) * 10) / 10)
export const gbOf = gb

/** Memory a GPU has free now, and what your own jobs on it hold (they would give it back if stopped), in GB. */
export function room(gpu) {
  const mine = (gpu.jobs || []).filter((j) => j.mine && j.mib).reduce((s, j) => s + j.mib, 0)
  return { free: gb(gpu.free_mib || 0), mine: gb(mine) }
}

/** The room of several GPUs together, in GB: Ollama splits a model across the GPUs it is given. */
export function roomOf(gpus) {
  const sum = (k) => Math.round(gpus.reduce((a, g) => a + room(g)[k], 0) * 10) / 10
  return { free: sum('free'), mine: sum('mine') }
}

/** "GPU 1", "GPUs 0 and 1", "GPUs 0, 1 and 2". */
export function gpuWords(list) {
  if (list.length === 1) return `GPU ${list[0]}`
  return `GPUs ${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

/** What the serve call takes: one GPU as a number, several as a list. */
export const gpuArg = (list) => (list.length === 1 ? list[0] : list)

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
