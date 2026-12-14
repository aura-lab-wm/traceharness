/* Rig · TopBar.jsx — the console's navigation (navTree.js topModel):
     * the top bar: the logo, My Workspaces · New workspace (its ▾ lists the ways in) · Harnesses · Machines · Live · Learn, and at
       the right the status dot, search, Tour, Help, More and Settings; under 768 px the places fold into Menu;
     * under 768 px, the strip under the workspace tabs: a workspace's sections (Overview · Data · Analysis · My work),
       or the Harnesses groups, as tabs over the pages of one (wider windows have the sidebar, WorkspaceSidebar.jsx);
     * a page of a workspace opened without one says so in one quiet line, with Save as a workspace.
   A place that would open the page in view is inert and says "you are here". */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRig } from './context'
import './topbar.css'
import { Icon, Kbd, MOD, Menu } from './ui'
import { MachineBadge } from './remote/MachineBadge'
import { NEW_MENU } from './navTree'
import { makeSpec } from './route'
import { pagesOpened } from './machine/machineApi'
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

/** One place of the bar, the strip or the sidebar. `head` marks a section's own name in the strip; with `icon`, `text`
 *  is the word drawn beside it (the label by default; the folded sidebar's short word). A section's name whose own
 *  page is one of its pages (Data opens Tasks) is only where you are: that page carries the mark. */
export function Place({ s, onGo, className, head = false, icon = null, text = s.label, iconOnly = false }) {
  const { isHere } = useRig()
  const here = !!s.spec && isHere(s.spec)
  const kidHere = (s.children || []).some((c) => !!c.spec && isHere(c.spec))
  const cur = s.on || s.has
  return (
    <button type="button" className={cx('rg-nav-it', className, cur && 'on', head && 'rg-strip-head')} aria-label={s.label} data-el={s.el} data-tour={s.tour || lastEl(s.el)}
      aria-current={cur ? (here && !kidHere ? 'page' : 'location') : undefined} aria-disabled={here || undefined} data-here={here ? '' : undefined}
      data-hint={here ? `${s.label} · you are here` : iconOnly ? s.label : s.hint} disabled={s.wait || undefined}
      onClick={(e) => { const side = e.metaKey || e.ctrlKey; if (here && !side) return; onGo(s.spec, { side }) }}>
      {iconOnly ? <Icon name={icon || 'list'} size={18} /> : icon ? <><Icon name={icon} size={16} /><span className="rg-top-lbl">{text}</span></> : s.label}
    </button>
  )
}

/** The bar across the top. `end` is the console's own controls (status, search, Tour, Help, More). */
/** How much the bar gives up to fit: 0 as drawn, 1 the compact bar a small laptop gets, 2 also the places as icons
 *  (their names on hover). It measures itself, so large text (Settings › Text size) or a narrow window both fit. */
function useBarFit(isMobile, textSize) {
  const bar = useRef(null)
  const [fit, setFit] = useState(0)
  const full = () => {
    const el = bar.current
    const nav = el && el.querySelector('[data-el="main-nav"]')
    return !!el && ((nav && nav.scrollWidth > nav.clientWidth + 1) || el.scrollWidth > el.clientWidth + 1)
  }
  // after every drawing: one step more while the bar is full
  useLayoutEffect(() => { if (!isMobile && fit < 2 && full()) setFit(fit + 1) })
  // a new text size or window width starts again from the bar as drawn
  useEffect(() => { setFit(0) }, [textSize])
  useEffect(() => {
    const again = () => setFit(0)
    window.addEventListener('resize', again)
    return () => window.removeEventListener('resize', again)
  }, [])
  return [bar, fit]
}

export function TopBar({ model, onGo, onHome, onMenu, end, homeHere }) {
  const rig = useRig()
  const [bar, fit] = useBarFit(rig.isMobile, rig.textSize)
  const iconOnly = fit === 2
  const { places, settings } = model
  const [mine, add, harnesses, machines, live, learn] = places
  // Machines opens the machine looked at last, else this computer's page
  const last = pagesOpened()[0]
  const machinesAt = last && !machines.on ? { ...machines, spec: makeSpec('machine', last) } : machines
  return (
    <header ref={bar} className={cx('rg-top', fit > 0 && `fit-${fit}`)} data-el="topbar" data-tour="topbar">
      <button type="button" className="rg-top-brand" data-el="brand" aria-label="TraceHarness: My Workspaces" aria-disabled={homeHere || undefined}
        data-here={homeHere ? '' : undefined} data-hint={homeHere ? 'My Workspaces · you are here' : 'My Workspaces'} onClick={() => { if (!homeHere) onHome() }}>
        <BrandMark />
      </button>
      {!rig.isMobile && (
        <nav className="rg-top-nav" aria-label="Main" data-el="main-nav">
          <Place s={mine} onGo={onGo} className="rg-top-it" icon={iconOnly ? mine.icon : null} iconOnly={iconOnly} />
          <span className={cx('rg-top-new', (add.on || add.has) && 'on')}>
            <Place s={add} onGo={onGo} className="rg-top-it" icon={iconOnly ? add.icon : null} iconOnly={iconOnly} />
            <Menu el="nav-new-menu" align="start" caret={false} buttonClassName="rg-top-caret" buttonLabel="Ways to start a workspace"
              label={<Icon name="chevd" size={12} />}
              items={NEW_MENU.map((m) => ({ label: m.label, el: m.el, onClick: () => onGo(m.spec, {}) }))} />
          </span>
          <Place s={harnesses} onGo={onGo} className="rg-top-it" icon={iconOnly ? harnesses.icon : null} iconOnly={iconOnly} />
          <Place s={machinesAt} onGo={onGo} className="rg-top-it" icon={iconOnly ? machinesAt.icon : null} iconOnly={iconOnly} />
          <Place s={live} onGo={onGo} className="rg-top-it" icon={iconOnly ? live.icon : null} iconOnly={iconOnly} />
          <Place s={learn} onGo={onGo} className="rg-top-it" icon={iconOnly ? learn.icon : null} iconOnly={iconOnly} />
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

/** A phone's row of grouped pages: the groups are tabs, and only the pages of one are drawn. A group is a section
 *  with a page of its own (Overview, Data, Analysis, My work: it has an `el`) or a name (Run, Make a harness). */
function Strip({ groups, label, el, onGo }) {
  const cur = groups.find((g) => g.has || g.on) || groups[0]
  const [shown, setShown] = useState(null)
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

/** Overview, Data, Analysis and My work of the workspace in focus (a phone). */
export function SectionBar({ sections, onGo }) {
  if (!sections.length) return null
  return <Strip groups={sections} label="Workspace sections" el="workspace-sections" onGo={onGo} />
}

/** The Harnesses pages as groups by their `group` name (Run, Make a harness). */
export function harnessGroups(strip) {
  const groups = []
  for (const c of strip.children) {
    const g = c.group || strip.label
    if (!groups.length || groups[groups.length - 1].label !== g) groups.push({ id: `${strip.id}-${groups.length}`, label: g, children: [], has: false })
    const last = groups[groups.length - 1]
    last.children.push(c)
    if (c.on) last.has = true
  }
  return groups
}

/** The Harnesses pages, in their groups (a phone). */
export function HarnessStrip({ strip, onGo }) {
  if (!strip) return null
  return <Strip groups={harnessGroups(strip)} label="Harnesses pages" el="harness-pages" onGo={onGo} />
}

/** A workspace's page opened with no workspace (an old link): one quiet line, and a way to keep it as one. `compact`
 *  (the folded sidebar): the button alone, the words its name. */
export function NoWorkspace({ dir, onSaved, compact = false }) {
  const { toast } = useRig()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { const doc = await createWorkspace(dir); onSaved(doc.id) } catch (e) { toast(`Could not save a workspace: ${e.message}`) } finally { setBusy(false) }
  }
  if (compact) {
    return (
      <p className="rg-nows compact" data-el="not-in-workspace" role="note">
        {dir ? <button type="button" className="rg-nows-b" data-el="nav-save-workspace" disabled={busy} aria-busy={busy || undefined} onClick={save}
          aria-label="Not in a workspace: save as a workspace" data-hint="Not in a workspace · Save as a workspace"><Icon name="plus" size={14} /><span>Save</span></button>
          : <span>No workspace</span>}
      </p>
    )
  }
  return (
    <p className="rg-nows" data-el="not-in-workspace" role="note">
      <span>Not in a workspace</span>
      {dir && <><span aria-hidden="true">·</span>
        <button type="button" className="rg-nows-b" data-el="nav-save-workspace" disabled={busy} aria-busy={busy || undefined} onClick={save}>{busy ? 'Saving…' : 'Save as a workspace'}</button></>}
    </p>
  )
}
