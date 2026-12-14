/* Rig · machine/HarnessPick.jsx — the harness a machine's runs use: the common coding harnesses of the blocks catalog
   (presets that compile to the same loop shown once), Edit to keep a changed copy, and Import from a file or a
   Hugging Face / GitHub link. Whatever is picked is compiled by the console (POST /api/blocks/compile) and goes to the
   job inline, so the run records its own hash. */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api'
import { useApi } from '../data'
import { Modal } from '../ui'
import { loadCopies, loops, saveCopy } from './harness'
import { BrandMark } from '../brand/BrandMark'


const errText = (e) => String((e && (e.detail || e.message)) || e || 'unknown error')

/** What sets a harness apart, read from its blocks: how many tools, the step cap, how much history it keeps. */
function facts(blocks) {
  const of = (type) => (blocks || []).find((b) => b && b.type === type) || {}
  const out = []
  if (Array.isArray(of('tools').names)) out.push(['tools', String(of('tools').names.length)])
  if (Number.isFinite(of('stop').max_steps)) out.push(['steps', String(of('stop').max_steps)])
  if (Number.isFinite(of('context').window)) out.push(['history', of('context').window === 0 ? 'full' : `last ${of('context').window}`])
  return out
}

function blocksOf(raw) {
  const blocks = Array.isArray(raw) ? raw : raw && raw.blocks
  if (!Array.isArray(blocks) || !blocks.length) throw new Error('That file is not a list of harness blocks.')
  return blocks
}

async function compiled(entry) {
  const r = await api('/blocks/compile', { method: 'POST', body: { blocks: entry.blocks, preset_id: entry.preset_id || null } })
  return { key: entry.key, label: entry.label, blocks: entry.blocks, preset_id: entry.preset_id || null, harness_id: r.harness.id, harness: r.harness }
}

function EditDialog({ from, onClose, onKeep }) {
  const [name, setName] = useState(`${from.label} (edited)`)
  const [text, setText] = useState(JSON.stringify(from.blocks, null, 2))
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  async function keep() {
    let blocks
    try { blocks = blocksOf(JSON.parse(text)) } catch (e) { setErr(e instanceof SyntaxError ? `That is not JSON: ${e.message}` : errText(e)); return }
    if (!name.trim()) { setErr('Give your copy a name.'); return }
    setBusy(true); setErr('')
    try { await onKeep(name.trim(), blocks, from.preset_id) } catch (e) { setErr(errText(e)); setBusy(false) }
  }
  const footer = <>
    <button type="button" className="rg-btn" onClick={onClose}>Cancel</button>
    <button type="button" className="rg-btn pri" disabled={busy} onClick={keep}>Check and keep</button>
  </>
  return (
    <Modal open onClose={onClose} title={`Edit ${from.label}`} el="mh-edit" width="44rem" footer={footer}>
      <p className="rg-small rg-dim">The blocks of this harness. A changed copy is checked by the console, kept in this browser under its name, and picked for the runs.</p>
      <label className="rg-fld">Name of your copy
        <input className="rg-inp" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name of your copy" /></label>
      <textarea className="rg-inp rg-mono rg-mh-json" value={text} onChange={(e) => setText(e.target.value)} aria-label="Harness blocks (JSON)" spellCheck={false} rows={18} />
      {err && <p className="rg-new-warn" role="alert" data-el="mh-edit-error">{err}</p>}
    </Modal>
  )
}

export function HarnessPick({ value, onChange }) {
  const cat = useApi('/blocks/catalog')
  const [copies, setCopies] = useState(loadCopies)
  const [editing, setEditing] = useState(null)
  const [link, setLink] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef(null)
  const entries = [...loops(cat.data && cat.data.harnesses),
    ...copies.map((c) => ({ key: `copy:${c.name}`, label: c.name, preset_id: c.preset_id, blocks: c.blocks, summary: 'Your copy, kept in this browser.' }))]

  async function choose(entry) {
    setErr(''); setBusy(true)
    try { onChange(await compiled(entry)) } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }
  async function keep(name, blocks, presetId) {
    const entry = { key: `copy:${name}`, label: name, preset_id: presetId, blocks }
    const picked = await compiled(entry)       // refused blocks are never kept
    setCopies(saveCopy(name, blocks, presetId))
    setEditing(null)
    onChange(picked)
  }
  async function importText(text, name) {
    setErr('')
    try { await keep(name, blocksOf(JSON.parse(text)), null) } catch (e) { setErr(e instanceof SyntaxError ? 'That file is not JSON.' : errText(e)) }
  }
  async function importLink() {
    setErr(''); setBusy(true)
    try {
      const r = await api('/blocks/fetch', { method: 'POST', body: { url: link.trim() } })
      await keep(r.name, r.blocks, null)
      setLink('')
    } catch (e) { setErr(errText(e)) } finally { setBusy(false) }
  }
  async function importFile(e) {
    const f = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!f) return
    if (f.size > 256 * 1024) { setErr('That file is larger than 256 KB.'); return }
    await importText(await f.text(), f.name.replace(/\.json$/i, '').slice(0, 60) || 'imported')
  }

  const first = entries[0]
  useEffect(() => { if (!value && first) choose(first) }, [first && first.key])   // eslint-disable-line react-hooks/exhaustive-deps

  if (cat.error) return <p className="rg-new-warn" data-el="mh-harness-error">The harness list did not load: {errText(cat.error)}</p>
  const current = entries.find((x) => value && x.key === value.key)
  return (
    <div className="rg-mh-harness" data-el="mh-harnesses">
      <div role="radiogroup" aria-label="Harness" className="rg-mh-list">{entries.map((x) => (
        <label key={x.key} className={value && value.key === x.key ? 'rg-mh-opt on' : 'rg-mh-opt'} data-el="mh-harness" data-key={x.key}>
          <input type="radio" name="mh-harness" checked={!!value && value.key === x.key} disabled={busy} onChange={() => choose(x)} aria-label={x.label} />
          <span><b>{(x.names || [x.label]).map((n, i) => <span key={n} className="rg-mh-hn">{i > 0 && ' · '}<BrandMark kind="harness" name={n} />{n}</span>)}</b><span className="rg-small rg-dim">{x.summary}</span>
            {facts(x.blocks).length > 0 && <span className="rg-mh-hfacts">{facts(x.blocks).map(([k, v]) => <span key={k}><span className="rg-dim">{k}</span> <b>{v}</b></span>)}</span>}</span>
        </label>))}</div>
      <div className="rg-row rg-wrap rg-mh-acts">
        <button type="button" className="rg-btn" disabled={!current} onClick={() => setEditing(current)}>Edit</button>
        <button type="button" className="rg-btn" onClick={() => fileRef.current && fileRef.current.click()}>Import a file…</button>
        <input ref={fileRef} type="file" accept="application/json,.json" className="sr-only" aria-label="Import a harness file" onChange={importFile} />
        <input className="rg-inp rg-mh-link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://huggingface.co/… or https://github.com/…" aria-label="Link to a harness on Hugging Face or GitHub" />
        <button type="button" className="rg-btn" disabled={!link.trim() || busy} onClick={importLink}>Import link</button>
      </div>
      {err && <p className="rg-new-warn" role="alert" data-el="mh-harness-error">{err}</p>}
      {editing && <EditDialog from={editing} onClose={() => setEditing(null)} onKeep={keep} />}
    </div>
  )
}
