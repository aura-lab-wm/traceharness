import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { usePane } from '../../context'
import { fmt } from '../../data'
import { Icon, Kbd, SearchBox } from '../../ui'
import { EventCard, Inspector } from './Event'
import { tone, types } from './events'

const WINDOW = 150

function Filters({ counts, total, filter, choose }) {
  const groups = Object.keys(types).filter(key => counts[key])
  let x = 0
  return (
    <>
      <div className="rg-live-chips" role="group" aria-label="Event type">
        <button className="rg-filt" type="button" aria-pressed={!filter} onClick={() => choose('')}>All <span>{fmt.int(total)}</span></button>
        {groups.map(key => (
          <button className="rg-filt" type="button" key={key} aria-pressed={filter === key} onClick={() => choose(filter === key ? '' : key)} style={tone(key)}>
            <i />{types[key][0]} <span>{fmt.int(counts[key])}</span>
          </button>
        ))}
      </div>
      {total > 0 && <svg className="rg-live-mix" viewBox={'0 0 ' + total + ' 1'} preserveAspectRatio="none" role="img"
        aria-label={'Event distribution. ' + groups.map(key => types[key][0] + ' ' + counts[key]).join(', ')}>
        {groups.map(key => {
          const start = x
          x += counts[key]
          return <rect key={key} x={start} width={counts[key]} height="1" style={tone(key)} fill="var(--rig-live-tone)" />
        })}
      </svg>}
    </>
  )
}

export const Activity = memo(function Activity({ data }) {
  const { items, counts, row } = data
  const { focused } = usePane()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [fold, setFold] = useState({ all: false, exceptions: new Set() })
  const [selectedSeq, inspect] = useState(null)
  const selected = selectedSeq == null ? null : items.find(item => item.event.seq === selectedSeq)
  const [anchor, setAnchor] = useState(null)
  const scroller = useRef(null)
  const target = useRef(null)
  const restore = useRef(null)
  const visibleStart = useRef(0)
  const results = useMemo(() => {
    const text = query.trim().toLowerCase()
    return text || filter ? items.filter(item => (!filter || item.type === filter) && item.search.includes(text)) : items
  }, [items, query, filter])

  // Pin the visible window while reading history. Keep searching and keyboard
  // navigation over the entire session, even beyond the mounted cards.
  const tail = Math.max(0, results.length - WINDOW)
  const start = Math.min(anchor ?? tail, tail)
  const page = results.slice(start, start + WINDOW)
  const following = anchor === null
  useLayoutEffect(() => {
    if (!following || typeof ResizeObserver !== 'function') return
    const el = scroller.current
    const observer = new ResizeObserver(() => { el.scrollTop = el.scrollHeight })
    observer.observe(el)
    return () => observer.disconnect()
  }, [following])
  useLayoutEffect(() => {
    visibleStart.current = start
    const el = scroller.current
    if (restore.current) {
      const node = el.closest('.rg-live-activity').querySelector(restore.current) || el
      node.focus({ preventScroll: true })
      restore.current = null
    }
    if (target.current != null) {
      const card = el.querySelector('[data-seq="' + target.current + '"]')
      card?.scrollIntoView?.({ block: 'nearest' })
      if (!selected) card?.querySelector('button')?.focus({ preventScroll: true })
      target.current = null
    } else if (following) el.scrollTop = el.scrollHeight
  }, [following, results, start, selected, fold])

  function scroll() {
    const el = scroller.current
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    setAnchor(bottom && start === tail && !selected && !el.contains(document.activeElement?.closest('button')) ? null : start)
  }
  function jump() {
    inspect(null)
    setAnchor(null)
    scroller.current.focus({ preventScroll: true })
    scroller.current.scrollTop = scroller.current.scrollHeight
  }
  const goTo = useCallback(index => {
    const next = results[index]
    if (!next) return
    target.current = next.event.seq
    if (index < start) setAnchor(Math.min(index, Math.max(0, start - WINDOW)))
    else if (index >= start + WINDOW) setAnchor(Math.min(tail, index))
    else setAnchor(start)
  }, [start, tail, results])
  const open = useCallback(item => {
    setAnchor(visibleStart.current)
    inspect(item.event.seq)
  }, [])
  const close = useCallback(() => {
    restore.current = '[data-seq="' + selectedSeq + '"] .rg-live-inspect'
    inspect(null)
  }, [selectedSeq])
  const toggle = useCallback(seq => {
    setFold(prev => {
      const exceptions = new Set(prev.exceptions)
      if (exceptions.has(seq)) exceptions.delete(seq)
      else exceptions.add(seq)
      return { ...prev, exceptions }
    })
  }, [])

  const keydown = useEffectEvent(e => {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if ([e.target, document.activeElement].some(el => el?.closest?.('input,textarea,select,[contenteditable],[role="textbox"]'))) return
    const overlays = document.querySelectorAll('dialog[open], [aria-modal="true"], [data-el="tour"]')
    for (const overlay of overlays) {
      if (!selected || !overlay.matches('[data-el="live-inspector"]')) return
    }
    if (e.key === '/') {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (selected) {
        restore.current = 'input[type=search]'
        inspect(null)
      } else scroller.current.closest('.rg-live-activity').querySelector('input[type=search]').focus()
    }
    if (e.key === 'Escape' && selected) {
      e.stopImmediatePropagation()
      e.preventDefault()
      close()
    }
    if (e.key !== 'j' && e.key !== 'k') return
    const index = selected ? results.indexOf(selected) + (e.key === 'j' ? 1 : -1) : e.key === 'j' ? 0 : results.length - 1
    if (!results[index]) return
    e.preventDefault()
    goTo(index)
    inspect(results[index].event.seq)
  })
  useEffect(() => {
    if (!focused) return
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [focused])

  function reset() {
    inspect(null)
    setAnchor(null)
  }
  return (
    <div className="rg-live-activity">
      <div className="rg-live-tools">
        <div className="rg-live-line">
          <h3>Activity</h3>
          <span className="rg-live-keys"><Kbd>j</Kbd><Kbd>k</Kbd> Step</span>
          <SearchBox value={query} onChange={text => { reset(); setQuery(text) }} placeholder="Search events" />
          <button type="button" className="rg-btn sm" onClick={() => setFold({ all: !fold.all, exceptions: new Set() })}>
            <Icon name={fold.all ? 'max' : 'unmax'} />{fold.all ? 'Expand all' : 'Collapse all'}
          </button>
        </div>
        <Filters counts={counts} total={items.length} filter={filter} choose={key => { reset(); setFilter(key) }} />
      </div>
      <div className="rg-live-feed">
        <div className="rg-live-scroll" ref={scroller} onScroll={scroll} tabIndex={0}
          onFocus={e => { if (e.target.closest('button')) setAnchor(start) }} role="region" aria-label="Activity timeline">
          {start > 0 && <button type="button" className="rg-btn sm" onClick={() => goTo(Math.max(0, start - WINDOW))}>Earlier events</button>}
          {page.map(item => <EventCard key={item.event.seq} item={item} inspect={open} toggle={toggle}
            selected={item === selected} collapsed={fold.all !== fold.exceptions.has(item.event.seq)} />)}
          {start < tail && <button type="button" className="rg-btn sm" onClick={() => goTo(start + WINDOW)}>Later events</button>}
          {!items.length ? <p className="rg-live-message" data-el="live-waiting">{row.status === 'active' ? 'Waiting for the first event…' : 'No events recorded.'}</p>
            : !results.length && <div className="rg-live-message">No matching events <button type="button" className="rg-btn sm"
              onClick={() => { restore.current = 'input[type=search]'; reset(); setQuery(''); setFilter('') }}>Clear filters</button></div>}
        </div>
        {!following && !selected && <button className="rg-btn pri rg-live-jump" type="button" onClick={jump}><Icon name="chevd" />Jump to latest</button>}
      </div>
      {selected && <Inspector item={selected} close={close} />}
    </div>
  )
})
