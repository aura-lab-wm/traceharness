/* Rig · machine/harness.js — the harnesses a machine's runs can use: the blocks catalog's common coding harnesses,
   with presets that compile to the same loop shown once, and the copies edited or imported here, kept in this browser
   (names and blocks only). */
export const COPIES_KEY = 'rig.machine.harnesses'
export const COPIES_MAX = 12

const usable = (c) => !!c && typeof c.name === 'string' && c.name.length > 0 && Array.isArray(c.blocks)

export function loadCopies() {
  try {
    const v = JSON.parse(localStorage.getItem(COPIES_KEY) || '[]')
    return Array.isArray(v) ? v.filter(usable) : []
  } catch { return [] }
}

export function saveCopy(name, blocks, presetId = null) {
  const copies = [{ name, blocks, preset_id: presetId || null }, ...loadCopies().filter((c) => c.name !== name)].slice(0, COPIES_MAX)
  try { localStorage.setItem(COPIES_KEY, JSON.stringify(copies)) } catch { /* full or blocked: the copy still serves this page */ }
  return copies
}

/** [{key, label, names, preset_id, blocks, summary}]: one entry per distinct loop, named after every preset that makes it. */
export function loops(catalog) {
  const byHash = new Map()
  for (const h of catalog || []) {
    const cur = byHash.get(h.hash)
    if (cur) cur.names.push(h.name)
    else byHash.set(h.hash, { key: h.hash, names: [h.name], preset_id: h.id, blocks: h.blocks, summary: h.summary })
  }
  return [...byHash.values()].map(({ names, ...rest }) => ({ ...rest, names, label: names.join(' · ') }))
}
