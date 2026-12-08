/* Rig · TopBar.jsx — the console's navigation (navTree.js topModel):
     * the top bar: the logo, My Workspaces · New workspace (its ▾ lists the ways in) · Harnesses · Learn, and at
       the right the status dot, search, Tour, Help, More and Settings; under 768 px the places fold into Menu;
     * the strip under the workspace tabs: inside a workspace its sections, Overview · Data · Analysis · My work, as
       tabs, and beside them the pages of the section in view only; on a Harnesses page the Harnesses pages, every
       group with its pages; under 768 px the groups are tabs over the pages of one;
     * a page of a workspace opened without one says so in one quiet line, with Save as a workspace.
   A place that would open the page in view is inert and says "you are here". */
import { useLayoutEffect, useRef, useState } from 'react'
import { useRig } from './context'
import './topbar.css'
import { Icon, Kbd, MOD, Menu } from './ui'
import { MachineBadge } from './remote/MachineBadge'
import { NEW_MENU } from './navTree'
import { createWorkspace } from './workspaces'

const cx = (...a) => a.filter(Boolean).join(' ')

/** The logo: two pins on a thread and the "TraceHarness" word, or the pins alone where only a square fits. */
export function BrandMark({ short: sq }) {
  return (
    <span className="rg-mark" aria-hidden="true">
      <svg className="rg-mark-svg" viewBox="0 0 30 24" width="26" height="21" focusable="false">
        <path className="rg-mark-th" d="M5 18.5C12 18.5 13 5.5 24.5 5.5" />
        <circle className="rg-mark-a" cx="5" cy="18.5" r="3.6" />
        <circle className="rg-mark-b" cx="24.5" cy="5.5" r="4.4" />
      </svg>
      {sq ? null : <span className="rg-mark-w">TraceHarness</span>}
    </span>
  )
}

const lastEl = (el) => String(el || '').split(' ').pop()

/** One place of the bar or the strip. `head` marks a section's own name in the strip. */
function Place({ s, onGo, className, head = false, icon = null }) {
  const { isHere } = useRig()
  const here = !!s.spec && isHere(s.spec)
  const cur = s.on || s.has
  return (
    <button type="button" className={cx('rg-nav-it', className, cur && 'on', head && 'rg-strip-head')} aria-label={s.label} data-el={s.el} data-tour={s.tour || lastEl(s.el)}
      aria-current={cur ? (here ? 'page' : 'location') : undefined} aria-disabled={here || undefined} data-here={here ? '' : undefined}
      data-hint={here ? `${s.label} · you are here` : undefined} disabled={s.wait || undefined}
      onClick={(e) => { const side = e.metaKey || e.ctrlKey; if (here && !side) return; onGo(s.spec, { side }) }}>
      {icon ? <><Icon name={icon} size={16} /><span className="rg-top-lbl">{s.label}</span></> : s.label}
    </button>
  )
}

/** The bar across the top. `end` is the console's own controls (status, search, Tour, Help, More). */
export function TopBar({ model, onGo, onHome, onMenu, end, homeHere }) {
  const rig = useRig()
  const { places, settings } = model
  const [mine, add, harnesses, learn] = places
  return (
    <header className="rg-top" data-el="topbar" data-tour="topbar">
      <button type="button" className="rg-top-brand" data-el="brand" aria-label="TraceHarness: My Workspaces" aria-disabled={homeHere || undefined}
        data-here={homeHere ? '' : undefined} data-hint={homeHere ? 'My Workspaces · you are here' : 'My Workspaces'} onClick={() => { if (!homeHere) onHome() }}>
        <BrandMark />
      </button>
      {!rig.isMobile && (
        <nav className="rg-top-nav" aria-label="Main" data-el="main-nav">
          <Place s={mine} onGo={onGo} className="rg-top-it" />
          <span className={cx('rg-top-new', (add.on || add.has) && 'on')}>
            <Place s={add} onGo={onGo} className="rg-top-it" />
            <Menu el="nav-new-menu" align="start" caret={false} buttonClassName="rg-top-caret" buttonLabel="Ways to start a workspace"
              label={<Icon name="chevd" size={12} />}
              items={NEW_MENU.map((m) => ({ label: m.label, el: m.el, onClick: () => onGo(m.spec, {}) }))} />
          </span>
          <Place s={harnesses} onGo={onGo} className="rg-top-it" />
          <Place s={learn} onGo={onGo} className="rg-top-it" />
        </nav>
      )}
      <div className="rg-top-end">
        <MachineBadge />
        {end}
        {!rig.isMobile && <Place s={settings} onGo={onGo} className="rg-top-it rg-top-set" icon="gear" />}
        {rig.isMobile && (
          <button type="button" className="rg-top-menu" data-el="topbar-menu" aria-haspopup="dialog" onClick={onMenu}>
            <Icon name="list" size={16} /><span>Menu</span>
          </button>
        )}
      </div>
    </header>
  )
}

/** The search field of the bar: the command palette. Under 1280 px it is the icon and the key alone. */
export function SearchButton() {
  const rig = useRig()
  return (
    <button type="button" className="rg-cmd" data-tour="palette" aria-label="Open command palette" data-hint={`Search runs, tasks, models and pages (${MOD === '⌘' ? '⌘K' : 'Ctrl K'})`} onClick={() => rig.setPalette(true)}>
      <Icon name="search" size={14} /><span className="rg-cmd-ph">Search</span><span className="rg-cmd-k"><Kbd>{MOD === '⌘' ? '⌘K' : 'Ctrl K'}</Kbd></span>
    </button>
  )
}

/** A row of grouped pages. Each group is a section with a page of its own (Overview, Data, Analysis, My work: it has an
 *  `el`) or a name (Run, Make a harness). With `tabs`, and on a phone, the groups are tabs and only the pages of one
 *  are drawn. */
function Strip({ groups, label, el, onGo, tabs = false }) {
  const rig = useRig()
  const cur = groups.find((g) => g.has || g.on) || groups[0]
  const [shown, setShown] = useState(null)
  if (rig.isMobile) {
    const open = groups.find((g) => g.id === shown) || cur
    return (
      <nav className="rg-strip rg-strip-m" aria-label={label} data-el={el}>
        <div className="rg-strip-tabs" role="group" aria-label={`${label}: groups`}>
          {groups.map((g) => (g.el
            ? <Place key={g.id} s={g} onGo={onGo} head className="rg-strip-tab" />
            : <button key={g.id} type="button" className={cx('rg-nav-it rg-strip-tab rg-strip-head', g.id === open.id && 'on')} aria-pressed={g.id === open.id} onClick={() => setShown(g.id)}>{g.label}</button>))}
        </div>
        {open.children.length > 0 && <div className="rg-strip-g" role="group" aria-label={open.label} data-section={open.id} data-kids={open.id}>
          {open.children.map((c) => <Place key={c.id} s={c} onGo={onGo} className="rg-strip-it" />)}
        </div>}
      </nav>
    )
  }
  if (tabs) return <SectionTabs groups={groups} cur={cur} label={label} el={el} onGo={onGo} />
  return (
    <nav className="rg-strip" aria-label={label} data-el={el}>
      {groups.map((g) => (
        <div key={g.id} className={cx('rg-strip-g', (g.has || g.on) && 'has')} role="group" aria-label={g.label} data-section={g.id} data-kids={g.id}>
          {g.el ? <Place s={g} onGo={onGo} head /> : <span className="rg-strip-name">{g.label}</span>}
          {g.children.map((c) => <Place key={c.id} s={c} onGo={onGo} className="rg-strip-it" />)}
        </div>
      ))}
    </nav>
  )
}

/** The sections as tabs, and under them a second row with the pages of the section in view, starting under its tab,
 *  so Tasks and Runs read as Data's own. The row moves left only as far as it must to fit. */
function SectionTabs({ groups, cur, label, el, onGo }) {
  const nav = useRef(null)
  const [x, setX] = useState(0)
  useLayoutEffect(() => {
    const place = () => {
      const box = nav.current
      const tab = box && box.querySelector('.rg-strip-tab.on')
      const kids = box && box.querySelector('.rg-strip-sub')
      if (!tab || !kids) { setX(0); return }
      const pad = parseFloat(getComputedStyle(box).paddingLeft) || 0
      const at = tab.getBoundingClientRect().left - box.getBoundingClientRect().left - pad
      // the row's own width without the shift: its items, not the band it fills
      const gap = parseFloat(getComputedStyle(kids).columnGap) || 0
      const items = [...kids.children].reduce((w, k) => w + k.getBoundingClientRect().width, 0) + (kids.children.length - 1) * gap
      setX(Math.round(Math.max(0, Math.min(at, box.clientWidth - pad * 2 - items))))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [cur.id, cur.children.length])
  return (
    <nav className="rg-strip rg-strip-t" aria-label={label} data-el={el} ref={nav}>
      <div className="rg-strip-tabs" role="group" aria-label={`${label}: sections`}>
        {groups.map((g) => <Place key={g.id} s={g} onGo={onGo} head className="rg-strip-tab" />)}
      </div>
      {cur.children.length > 0 && <div className="rg-strip-g rg-strip-sub" role="group" aria-label={`${cur.label} pages`} data-section={cur.id} data-kids={cur.id}
        style={{ '--rg-sub-x': `${x}px` }}>
        {cur.children.map((c) => <Place key={c.id} s={c} onGo={onGo} className="rg-strip-it" />)}
      </div>}
    </nav>
  )
}

/** Overview, Data, Analysis and My work of the workspace in focus. */
export function SectionBar({ sections, onGo }) {
  if (!sections.length) return null
  return <Strip groups={sections} label="Workspace sections" el="workspace-sections" onGo={onGo} tabs />
}

/** The Harnesses pages, in their groups. */
export function HarnessStrip({ strip, onGo }) {
  if (!strip) return null
  const groups = []
  for (const c of strip.children) {
    const g = c.group || strip.label
    if (!groups.length || groups[groups.length - 1].label !== g) groups.push({ id: `${strip.id}-${groups.length}`, label: g, children: [], has: false })
    const last = groups[groups.length - 1]
    last.children.push(c)
    if (c.on) last.has = true
  }
  return <Strip groups={groups} label="Harnesses pages" el="harness-pages" onGo={onGo} />
}

/** A workspace's page opened with no workspace (an old link): one quiet line, and a way to keep it as one. */
export function NoWorkspace({ dir, onSaved }) {
  const { toast } = useRig()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { const doc = await createWorkspace(dir); onSaved(doc.id) } catch (e) { toast(`Could not save a workspace: ${e.message}`) } finally { setBusy(false) }
  }
  return (
    <p className="rg-nows" data-el="not-in-workspace" role="note">
      <span>Not in a workspace</span>
      {dir && <><span aria-hidden="true">·</span>
        <button type="button" className="rg-nows-b" data-el="nav-save-workspace" disabled={busy} aria-busy={busy || undefined} onClick={save}>{busy ? 'Saving…' : 'Save as a workspace'}</button></>}
    </p>
  )
}
