/* A small in-memory copy of backend/workspaces_api.py for dom tests of the workspace screens (NOT imported by
   app code): ids, revisions (409 on a stale write), the list's summaries with counts and the board map,
   trash and restore. `facts` gives each dataset's {runs, tasks, models, harnesses, source}. */
export function workspaceServer(facts = {}) {
  const docs = new Map()
  const trash = new Map()
  const requests = []
  let n = 0, clock = Date.parse('2026-03-02T09:00:00Z')
  const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })
  const empty = () => ({ panes: [], focus: 0, args: { c: null, o: null, sel: null, dock: null }, tab_state: [], pins: [], notes: [], reviews: {}, canvas: { cards: [], links: [] }, scroll: {} })
  const mapOf = (st) => {
    const cards = st.canvas.cards.slice(0, 80)
    const at = new Map(cards.map((c, i) => [c.id, i]))
    return { cards: cards.map((c) => [c.kind, Math.round(c.x), Math.round(c.y), Math.round(c.w ?? 240), Math.round(c.h ?? 160)]),
      links: st.canvas.links.filter((l) => at.has(l.from) && at.has(l.to)).map((l) => [at.get(l.from), at.get(l.to), l.kind]), more: st.canvas.cards.length - cards.length }
  }
  const summary = (d) => ({ id: d.id, name: d.name, dir: d.dir, source: d.source, created_at: d.created_at, opened_at: d.opened_at, updated_at: d.updated_at, revision: d.revision,
    counts: { pins: d.state.pins.length, notes: d.state.notes.length, cards: d.state.canvas.cards.length }, map: mapOf(d.state),
    dataset: facts[d.dir] || null, missing: !facts[d.dir], private: null })
  const tick = () => new Date(clock += 60000).toISOString()
  const add = (dir, name, state = {}, extra = {}) => {
    const wid = 'w-' + (++n).toString(16).padStart(12, '0')
    const at = tick()
    const doc = { version: 1, id: wid, name: name || dir, dir, source: (facts[dir] && facts[dir].source) || { kind: 'recorded', via: 'runner' },
      created_at: at, opened_at: null, updated_at: at, revision: 1, state: { ...empty(), ...state }, ...extra }
    docs.set(wid, doc)
    return doc
  }
  const fetch = async (url, opts = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const method = (opts.method || 'GET').toUpperCase()
    const body = opts.body ? JSON.parse(opts.body) : null
    requests.push({ url: u, method, body })
    if (u === '/workspaces/trash' && method === 'GET') return reply(200, { workspaces: [...trash.values()].map(summary) })
    const m = /^\/workspaces(?:\/(w-[0-9a-f]{12}))?(\/open|\/restore)?$/.exec(u)
    if (!m) return reply(404, { detail: `not served: ${u}` })
    const [, id, tail] = m
    if (!id && method === 'GET') {
      const rows = [...docs.values()].map(summary).sort((a, b) => String(b.opened_at || b.created_at).localeCompare(String(a.opened_at || a.created_at)))
      return reply(200, { workspaces: rows })
    }
    if (!id && method === 'POST') return reply(200, add(body.dir, body.name, body.state))
    if (tail === '/restore') {
      const t = trash.get(id)
      if (!t) return reply(404, { detail: 'no such workspace in the trash' })
      trash.delete(id); docs.set(id, t)
      return reply(200, t)
    }
    const doc = docs.get(id)
    if (!doc) return reply(404, { detail: 'no such workspace' })
    if (method === 'GET') return reply(200, doc)
    if (tail === '/open') { const next = { ...doc, opened_at: tick(), revision: doc.revision + 1 }; docs.set(id, next); return reply(200, next) }
    if (method === 'PATCH') {
      if (body.revision !== doc.revision) return reply(409, { detail: { message: 'this workspace changed since it was read', revision: doc.revision } })
      const next = { ...doc, name: body.name || doc.name, revision: doc.revision + 1, updated_at: tick(), state: { ...doc.state, ...body.state } }
      docs.set(id, next)
      return reply(200, next)
    }
    if (method === 'DELETE') { docs.delete(id); trash.set(id, doc); return reply(200, { id, trashed: true }) }
    return reply(405, { detail: 'not here' })
  }
  return { fetch, docs, trash, requests, add }
}

/** A fetch for renderRig: the workspace routes from `srv`, every other path a 404 (the data comes primed). */
export function workspaceFetch(srv) {
  return async (url, opts) => (String(url).includes('/workspaces') ? srv.fetch(url, opts)
    : { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: `not primed in the test: ${url}` }) })
}
