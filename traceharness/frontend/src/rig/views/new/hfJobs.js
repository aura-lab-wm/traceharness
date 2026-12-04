/* Rig · views/new/hfJobs.js — the Hugging Face download and load jobs of one dataset (GET /api/hf/jobs, polled
   each second while one runs), and starting them (POST /api/hf/download, /api/hf/load). */
import { useEffect, useState } from 'react'
import { api } from '../../../api'
import { useApi } from '../../data'

const latest = (jobs, kind) => jobs.filter((j) => j.kind === kind).sort((a, b) => b.started_at - a.started_at)[0] || null

export function useHfJobs(dataset) {
  const [poll, setPoll] = useState(0)
  const r = useApi(dataset ? '/hf/jobs' : null, { poll })
  const mine = ((r.data && r.data.jobs) || []).filter((j) => j.dataset === dataset)
  const running = mine.some((j) => j.status === 'running')
  useEffect(() => { setPoll(running ? 1000 : 0) }, [running])
  return { download: latest(mine, 'download'), load: latest(mine, 'load'), running, reload: r.reload, error: r.error }
}

/** Jobs this page started: only those move the flow on by themselves when they finish. */
export const startedHere = new Set()
/** Finished jobs whose next step was already taken. */
export const handled = new Set()

export async function startDownload({ dataset, confirmBytes, replace = false }) {
  const body = { dataset, replace }
  if (Number.isInteger(confirmBytes)) body.confirm_bytes = confirmBytes
  const job = await api('/hf/download', { method: 'POST', body })
  startedHere.add(job.id)
  return job
}

export async function startLoad({ dataset, name, limit, adapter, columns }) {
  const body = { dataset }
  if (name) body.name = name
  if (limit != null) body.limit = limit
  if (adapter) body.adapter = adapter
  if (columns && columns.steps) body.columns = columns
  const job = await api('/hf/load', { method: 'POST', body })
  startedHere.add(job.id)
  return job
}

export const cancelJob = (id) => api(`/hf/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} })
