/* Rig · WorkspaceSidebar.jsx — the left sidebar of a workspace's pages: Overview · Data · Analysis · My work, each
   with all its pages; on a Harnesses page the Harnesses pages in their groups. Folded, it is the 76 px rail: one icon
   for every page, its name on hover. ⌘B folds it or opens it (RigApp); its
   right edge drags it wider or narrower, and past the narrowest into the rail (sideWidth.js). */
import { Icon, MOD, Wb } from './ui'
import { NoWorkspace, Place, harnessGroups } from './TopBar'
import { RAIL_W, SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, SIDE_SNAP, SIDE_STEP } from './sideWidth'
import './sidebar.css'

const cx = (...a) => a.filter(Boolean).join(' ')

function OpenGroup({ g, onGo }) {
  return (
    <div className={cx('rg-wsnav-g', (g.has || g.on) && 'has')} role="group" aria-label={g.label} data-section={g.id} data-kids={g.id}>
      {g.el && g.children.length
        // a section with pages is their name, not a link: as a link it only repeated its first page
        ? <span className={cx('rg-wsnav-sec', (g.has || g.on) && 'on')} role="heading" aria-level={2} aria-label={g.label}
          aria-current={g.has || g.on ? 'location' : undefined} data-tour={g.tour || undefined}><Icon name={g.icon} size={16} />{g.label}</span>
        : g.el ? <Place s={g} onGo={onGo} className="rg-wsnav-head" icon={g.icon} />
          : <span className="rg-wsnav-gname">{g.label}</span>}
      {g.children.map((c) => <Place key={c.id} s={c} onGo={onGo} className="rg-wsnav-it" />)}
    </div>
  )
}

/** Folded: every page is its own icon, its name on hover, as in an editor's side bar; a section that is a page itself
 *  comes first, and a line parts the groups. */
function FoldedGroup({ g, onGo }) {
  const head = g.el && !g.children.length ? [g] : []
  return (
    <div className={cx('rg-wsnav-g', (g.has || g.on) && 'has')} role="group" aria-label={g.label} data-section={g.id} data-kids={g.id}
      data-tour={g.tour || undefined}>
      {[...head, ...g.children].map((c) => <Place key={c.id} s={c} onGo={onGo} className="rg-wsnav-rail" icon={c.icon} iconOnly />)}
    </div>
  )
}

/** What every page in the list shows: the dataset, and the model and harness its pages are narrowed to. */
function About({ about, folded }) {
  const cond = [about.model, about.harness].filter(Boolean).join(' · ')
  const hint = `Every page in this list shows ${about.dir}${cond ? `, for ${cond}` : ''}.`
  if (folded) {
    return <p className="rg-wsnav-about compact" data-el="nav-about" role="note" tabIndex={0} aria-label={hint} data-hint={hint}>
      <Icon name="database" size={18} /></p>
  }
  return (
    <div className="rg-wsnav-about" data-el="nav-about" role="note" data-hint={hint}>
      <span className="rg-wsnav-about-k">Dataset</span>
      <b className="rg-wsnav-about-n"><Wb>{about.dir}</Wb></b>
      {cond && <span className="rg-wsnav-about-c">{cond}</span>}
    </div>
  )
}

/** The right edge: drag it, or use the arrows; a double-click puts the usual width back. */
function Edge({ folded, width, onWidth, onFoldTo }) {
  if (!onWidth || !onFoldTo) return null
  const startDrag = (e) => {
    if (e.button) return
    e.preventDefault()
    const x0 = e.clientX
    const w0 = folded ? (e.currentTarget.parentElement.getBoundingClientRect().width || RAIL_W) : width
    let isFolded = folded
    const move = (ev) => {
      const w = w0 + ev.clientX - x0
      if (w < SIDE_SNAP) { if (!isFolded) { isFolded = true; onFoldTo(true) } return }
      if (isFolded) { isFolded = false; onFoldTo(false) }
      onWidth(w)
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('rg-resizing') }
    document.body.classList.add('rg-resizing')
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
  }
  const onKeyDown = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); if (folded) onFoldTo(false); else onWidth(width + SIDE_STEP) }
    else if (e.key === 'ArrowLeft' && !folded) { e.preventDefault(); if (width <= SIDE_MIN) onFoldTo(true); else onWidth(width - SIDE_STEP) }
  }
  return <div className="rg-wsnav-edge" role="separator" aria-orientation="vertical" aria-label="Resize the sidebar" tabIndex={0}
    aria-valuenow={folded ? 0 : width} aria-valuemin={SIDE_MIN} aria-valuemax={SIDE_MAX} data-el="nav-resize"
    data-hint="Drag to resize; double-click for the usual width" onPointerDown={startDrag} onKeyDown={onKeyDown}
    onDoubleClick={() => { onFoldTo(false); onWidth(SIDE_DEFAULT) }} />
}

/** `sections` of the workspace in focus, else `strip` (the Harnesses section) on a Harnesses page. `loose` says the
 *  page is a workspace's, opened with none (NoWorkspace at the top). */
export function WorkspaceSidebar({ sections, strip, loose, dir, onSaved, onGo, folded, onFold, width, onWidth, onFoldTo, about }) {
  const harness = !sections.length && !!strip
  const groups = harness ? harnessGroups(strip) : sections
  if (!groups.length) return null
  const Group = folded ? FoldedGroup : OpenGroup
  const fold = folded ? 'Open the sidebar' : 'Fold the sidebar'
  return (
    <nav className={cx('rg-wsnav', folded && 'folded')} data-el={harness ? 'harness-pages' : 'workspace-sections'}
      aria-label={harness ? 'Harnesses pages' : 'Workspace sections'}>
      {(loose || (!harness && about && about.dir)) && <div className="rg-wsnav-top">
        {!harness && about && about.dir && <About about={about} folded={folded} />}
        {loose && <NoWorkspace dir={dir} onSaved={onSaved} compact={folded} />}
      </div>}
      <div className="rg-wsnav-list">
        {groups.map((g) => <Group key={g.id} g={g} onGo={onGo} />)}
      </div>
      <button type="button" className="rg-wsnav-fold" data-el="nav-fold" aria-expanded={!folded} aria-label={fold}
        data-hint={`${fold} (${MOD === '⌘' ? '⌘B' : 'Ctrl B'})`} onClick={onFold}>
        <Icon name={folded ? 'right' : 'chevl'} size={14} />{!folded && <span>Fold</span>}
      </button>
      <Edge folded={folded} width={width} onWidth={onWidth} onFoldTo={onFoldTo} />
    </nav>
  )
}
