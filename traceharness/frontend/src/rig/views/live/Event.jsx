import { memo, useLayoutEffect, useRef } from 'react'
import { fmt } from '../../data'
import { Icon, Kbd } from '../../ui'
import { money, tone, types } from './events'
import { CopyButton } from './CopyButton'

function formatted(value) {
  if (typeof value === 'string' && /^[\s]*[[{]/.test(value)) {
    try { return JSON.stringify(JSON.parse(value), null, 2) } catch { /* clipped or plain text */ }
  }
  return String(value)
}

function Preview({ item }) {
  const { preview, event, type } = item
  if (!preview) return null
  const code = ['shell', 'tool_call', 'tool_result', 'file_change'].includes(event.kind)
  const text = formatted(preview)
  const diff = event.detail?.diff || /^(@@|diff --git|--- |\+\+\+ )/m.test(text)
  return (
    <span className="rg-live-body" data-code={code || !!diff} data-note={type === 'reasoning'}>
      {diff ? text.split('\n').map((line, i) => <span key={i} data-sign={line[0]}>{line}{'\n'}</span>) : text}
    </span>
  )
}

function Label({ item }) {
  const duration = item.event.detail?.duration_ms
  return (
    <span className="rg-live-label">
      <strong>{item.label}</strong>
      {item.status && <span className="rg-live-badge" data-state={item.type}>{item.status}</span>}
      {Number.isFinite(duration) && <span className="rg-live-badge">{duration} ms</span>}
      {item.redacted && <span className="rg-live-badge"><Icon name="shield" size={13} />Redacted</span>}
    </span>
  )
}

export const EventCard = memo(function EventCard({ item, selected, collapsed, inspect, toggle }) {
  const { event, type } = item
  const time = event.ts || event.at || ''
  const clock = time.match(/T(\d\d:\d\d:\d\d)/)?.[1] || time
  return (
    <article className="rg-live-ev" data-el="live-event" data-kind={event.kind} data-seq={event.seq} data-type={type} style={tone(type)}>
      <span className="rg-live-node"><Icon name={types[type][1]} size={16} /></span>
      <div className="rg-live-card" data-selected={selected}>
        <button type="button" className="rg-live-inspect" onClick={() => inspect(item)} aria-pressed={selected}>
          <span className="rg-live-line">
            <Label item={item} />
            <span className="rg-live-time" data-hint={time}>#{event.seq} {clock}</span>
          </span>
          {!collapsed && <Preview item={item} />}
        </button>
        <button type="button" className="rg-live-fold" aria-expanded={!collapsed}
          aria-label={(collapsed ? 'Expand' : 'Collapse') + ' event ' + event.seq} onClick={() => toggle(event.seq)}>
          <Icon name={collapsed ? 'chevr' : 'chevd'} size={16} />
        </button>
      </div>
    </article>
  )
})

export function Inspector({ item, close }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const drawer = ref.current
    const doc = drawer.closest('.rg-doc')
    drawer.querySelector('button').focus({ preventScroll: true })
    if (!doc || typeof ResizeObserver !== 'function') return
    // Use the visible document bounds even when the mobile toolbar wraps.
    const align = () => {
      const bounds = doc.getBoundingClientRect()
      drawer.style.setProperty('--rig-live-top', bounds.top + 'px')
      drawer.style.setProperty('--rig-live-right', window.innerWidth - bounds.right + 'px')
      drawer.style.setProperty('--rig-live-height', bounds.height + 'px')
      drawer.style.setProperty('--rig-live-width', bounds.width + 'px')
    }
    const observer = new ResizeObserver(align)
    observer.observe(doc)
    align()
    return () => observer.disconnect()
  }, [])
  const { event } = item
  const d = event.detail || {}
  const json = JSON.stringify(event, null, 2)
  const facts = [
    ['Source time', event.ts], ['Received', event.at], ['Tool', d.tool], ['Path', d.path],
    ['Result ID', d.tool_use_id],
    ['Input Δ', fmt.int(d.input_tokens)], ['Output Δ', fmt.int(d.output_tokens)],
    ['Cache read Δ', fmt.int(d.cache_read_tokens)], ['Cache write Δ', fmt.int(d.cache_write_tokens)],
    ['Cost Δ', money(d.cost_usd)],
  ]
  return (
    <aside ref={ref} className="rg-live-drawer" aria-label="Event inspector" data-el="live-inspector">
      <div className="rg-live-line">
        <h3>Event #{event.seq}</h3>
        <button className="rg-btn sm" type="button" aria-label="Close inspector" onClick={close}><Kbd>Esc</Kbd><Icon name="x" /></button>
      </div>
      <div className="rg-live-details" key={event.seq}>
        <Label item={item} />
        <Preview item={item} />
        <dl>{facts.filter(([, v]) => v != null && v !== '—').map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        <div className="rg-live-line"><strong>Event JSON</strong><CopyButton value={json} label="Copy JSON" /></div>
        <pre>{json}</pre>
      </div>
    </aside>
  )
}
