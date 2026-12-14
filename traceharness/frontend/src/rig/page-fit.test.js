/* The spacing and widths that keep workspace pages to a laptop window, read from the style sheets
   (scripts/console_width_check.py --fit measures the pages themselves in a browser). */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sheet = (n) => readFileSync(new URL(n, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const body = (n, sel) => { const m = sheet(n).match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}')); return m ? m[1] : null }

describe('Runs', () => {
  it('has one gap between its header and its filters, not three', () => {
    expect(body('views/trajectory.css', '.rig .rg-dpad.rg-traj-field-doc')).toContain('row-gap:0')
    expect(body('views/trajectory.css', '.rig .rg-traj-field-doc>.rg-traj-stack-s:first-child>.rg-ph')).toContain('margin-bottom:0')
  })
  it('keeps a filter select to its words, so the search and both selects share a line', () => {
    expect(body('primitives.css', '.rg-toolbar-2up>.rg-selc')).toMatch(/max-width:\d+rem/)
  })
  it('lets the outcome chips and the failure modes share a line', () => {
    expect(body('views/trajectory.css', '.rig .rg-traj-frow.rg-cluster')).toMatch(/gap:/)
  })
})

describe('every page header', () => {
  it('keeps no margin under its Asking line (the line is the header\'s own row)', () => {
    expect(body('primitives.css', '.rig .rg-ph-ctx>.rg-asking')).toContain('margin:0')
  })
})

describe('tabs', () => {
  it('are a control\'s height: 32px with a mouse, 44 by touch', () => {
    expect(body('primitives.css', '.rig .rg-tabs-tab')).toContain('min-height:var(--rig-h-ctl);')
  })
  it('stand as close to their panel as a page head\'s own parts do', () => {
    expect(sheet('rig.css')).toMatch(/\.rig \.rg-dpad>:is\([^{]*\.rg-an-gtabs[^{]*\)\+\*\{margin-top:var\(--rig-gap-in\)\}/)
  })
})

describe('the run page', () => {
  it('keeps its header to tight padding: 10px above and below, the dataset line 4px over the title', () => {
    expect(body('RunPage.css', '.rig .rg-run-head')).toContain('padding:10px 20px')
    expect(body('RunPage.css', '.rig .rg-run-head>.rg-wsb')).toContain('margin-bottom:var(--rig-s1)')
  })
  it('sets the step band 8px under the figures', () => {
    expect(body('steprows.css', '.rig .rg-sl-runband')).toContain('margin-top:var(--rig-s2)')
  })
  it('keeps the steps toolbar to 6px padding and gaps', () => {
    expect(body('views/console.css', '.rig .rg-cx-tools')).toMatch(/gap:6px var\(--rig-s2\);padding:6px var\(--rig-s3\)/)
  })
  it('is at least 640px tall, so on a short window the page scrolls a little instead of squeezing the steps', () => {
    expect(body('RunPage.css', '.rig .rg-run-page')).toContain('min-height:640px')
    // a narrow page is as tall as its content, floor or not
    expect(sheet('RunPage.css')).toMatch(/@container rgdoc \(max-width:820px\)\{\s*\.rig \.rg-run-page,\.rig \.rg-run\{height:auto;min-height:0\}/)
  })
  it('grows with a live replay, so the replay pushes the Model calls table down instead of painting over it', () => {
    expect(body('RunPage.css', '.rig .rg-run-page:has(>.rg-run>.rg-run-pad),.rig .rg-run:has(>.rg-run-pad)')).toContain('height:auto')
  })
})

describe('narrow windows', () => {
  it('a grid cell in the snug fit keeps within its 92px column: 4px padding and gap, a band of at least 24px', () => {
    expect(body('views/analysis.css', '.rig .rg-an-cmx.fit button.rg-an-mc')).toMatch(/padding:0 var\(--rig-s1\);gap:var\(--rig-s1\)/)
    expect(body('views/analysis.css', '.rig .rg-an-cmx.fit .rg-an-mc>.rg-an-ci')).toContain('min-width:24px')
  })
  it('the step search gives way first, so the steps toolbar keeps Replay, Find and both (i) on one row at 1024', () => {
    expect(body('views/console.css', '.rig .rg-cx-find')).toContain('flex:1 1 9rem;min-width:8rem')
  })
  it('a header line after the number chips is set apart by space, not a dot that would start a wrapped line', () => {
    expect(body('primitives.css', '.rg-ph-meta-more::before')).toBeNull()
    expect(body('primitives.css', '.rg-ph-meta:has(>.rg-ph-meta-more)')).toContain('column-gap:var(--rig-s5)')
  })
})

describe('the task table from a mid pane up', () => {
  it('keeps a row to one line: the failure chips sit beside the task name and the run-number line is dropped', () => {
    const block = [...sheet('./views/analysis.css').matchAll(/@container \(min-width:901px\)\{([\s\S]*?)\n\}/g)].map((m) => m[1]).find((b) => b.includes('.rg-an-trow{')) || ''
    expect(block).toMatch(/\.rg-an-trow\{min-height:2\.75rem;padding-block:var\(--rig-s2\)\}/)
    expect(block).toMatch(/\.rg-an-trow \.t-name>\[data-el="task-title"\]\{flex-basis:auto\}/)
    expect(block).toMatch(/\.rg-an-trow \.t-rib \.rg-an-rib\.ribn\{display:none\}/)
  })
})

describe('a page says where it is once', () => {
  it('the title drops its section name while the pane head above it shows the breadcrumb', () => {
    expect(sheet('PagePath.css')).toContain('@media (min-width:768px){.rg-pane:has(.rg-panehead .rg-crumb) .rg-ph-title .rg-ph-in{display:none}}')
  })
  it('Harnesses hides its tab row while the open sidebar lists the same pages; folded or on a phone the row stays', () => {
    expect(sheet('views/harness-composer.css')).toContain('.rig:has(.rg-wsnav[data-el="harness-pages"]:not(.folded)) .rg-composer>[data-el=harness-views]{display:none}')
  })
})

describe('a document page on a very wide window', () => {
  it('stops at 1,600 px and sits in the middle; a run, a trajectory and the canvas still take the whole window', () => {
    const rig = sheet('rig.css')
    expect(rig).toContain('--rig-page-max:1600px')
    expect(rig).toContain(':where(.rg-dpad){max-width:var(--rig-page-max);margin-inline:auto}')
    expect(rig).toContain('.rg-dpad.rg-traj-doc,.rg-dpad.rg-traj-main,.rg-dpad.rg-ws-doc,.rg-an-report{max-width:none}')
  })
})

describe('the page header', () => {
  const css = sheet('./primitives.css')
  const blockOf = (w, has) => [...css.matchAll(new RegExp(`@container \\(min-width:${w}px\\)\\{([\\s\\S]*?)\\n\\}`, 'g'))].map((m) => m[1]).find((b) => b.includes(has)) || ''
  it('from a mid pane up puts the title first, on a line of its own, then the badge, the Asking sentence and the counts', () => {
    const block = blockOf(901, '.rg-ph-main{')
    expect(block).toMatch(/\.rg-ph-main\{[^}]*flex-direction:row;flex-wrap:wrap/)
    expect(block).toMatch(/\.rg-ph-main>\.rg-ph-tl,\.rg-ph-main>\.rg-ph-title\{order:0;flex:1 0 100%\}/)
    expect(block).toMatch(/\.rg-ph-main>\.rg-wsb\{order:1[^}]*\}/)
    expect(block).toMatch(/\.rg-ph-main>\.rg-ph-ctx\{order:2[^}]*\}/)
    expect(block).toMatch(/\.rg-ph-main>\.rg-ph-meta\{order:3[^}]*\}/)
  })
  it('on a wide pane puts the badge and the Asking sentence on one line, the counts and where the data came from on the next', () => {
    const block = blockOf(1200, '.rg-wsb-ds{display:contents}')
    // the badge's parts join the header's own line: the badge first, its "imported from" note after the counts
    expect(block).toMatch(/\.rg-ph-main>\.rg-wsb,\.rg-ph-main>\.rg-wsb>\.rg-wsb-ds\{display:contents\}/)
    expect(block).toMatch(/\.rg-ph-main \.rg-wsb-ds>\.rg-wsb-from,\.rg-ph-main \.rg-wsb-ds>\.rg-kind-note\{order:4\}/)
    // the dataset switch's menu hangs from the header, which now stands in for the badge's own box
    expect(block).toMatch(/\.rg-ph-main\{position:relative\}/)
  })
})

describe('the open sidebar', () => {
  it('marks the section page a run, a task or a view sits under: ink words on a soft pill of the mark colour', () => {
    const rule = body('sidebar.css', '.rig .rg-wsnav .rg-wsnav-it.on[aria-current="location"]')
    expect(rule).toContain('color:var(--rig-text)')
    expect(rule).toContain('background:color-mix(in srgb,var(--rig-mark-line) 11%,var(--rig-panel))')
  })
})

describe('the sidebar width', () => {
  // 220, not the spec's 224: at 1440 the 4px more puts Tasks under its 1200px breakpoint and drops two columns
  it('is 220px, 248px from 1920 wide, set once for each: no later rule overrides both', () => {
    const decls = [...sheet('rig.css').matchAll(/--rig-side-w:(\d+)px/g)].map((m) => Number(m[1]))
    expect(decls).toEqual([220, 248])
  })
})

describe('Tasks', () => {
  it('gives the runs column room for the table\'s longest strip, wide or narrow', () => {
    const rows = [...sheet('views/analysis.css').matchAll(/\.rg-an-trow\{[^}]*?grid-template-columns:([^;]*);/g)].map((m) => m[1])
    expect(rows).toHaveLength(4)   // the table, a wide pane, a mid pane, a phone
    for (const cols of rows.slice(0, 3)) expect(cols).toContain('minmax(calc(var(--rig-an-ribn, 1) * (var(--rig-an-cell) + var(--rig-s1)) - var(--rig-s1)),1fr)')
  })
})

describe('a link to a pair with no runs', () => {
  it('is one column at every width: the line, then what was run under it, never side by side', () => {
    expect(body('views/dataset.css', '.rg-ds-cond.rg-ds-none')).toContain('grid-template-columns:minmax(0,1fr);grid-template-areas:none')
  })
})

describe('the benchmark table (Which benchmark? › Why these three)', () => {
  // a rule chip has its own padding and border: cells pinned to the top put the chip's words lower than the score's
  it('lines every cell of a row up on its first line of words', () => {
    expect(body('views/recommend.css', '.rg-rec .rg-tbl td')).toContain('vertical-align:baseline')
  })
})


describe('the left sidebar, dragged narrow', () => {
  it('wraps a long page name onto a second line instead of cutting it', () => {
    const row = body('sidebar.css', '.rig .rg-wsnav:not(.folded) .rg-nav-it')
    expect(row).toContain('white-space:normal')
    expect(row).toContain('height:auto')
    expect(row).toMatch(/min-height:var\(--rig-h-ctl\)/)
  })
})

describe('the top bar from 1440 px', () => {
  it('lets the places\' spacing and the search box give a little back as the bar narrows, so the places never reach the machine badge', () => {
    expect(body('topbar.css', '.rig .rg-top-it')).toMatch(/padding:0 clamp\(var\(--rig-s2\),[^;]*100vw[^;]*,var\(--rig-s3\)\)/)
    expect(body('topbar.css', '.rig .rg-top .rg-cmd')).toMatch(/width:clamp\(8rem,[^;]*100vw[^;]*,11rem\)/)
  })
})

describe('every list or panel beside a page', () => {
  it('keeps a zero-width column for its drag edge and takes the dragged width when there is one', () => {
    for (const [file, sel, want] of [
      ['views/live.css', '.rig .rg-live', /grid-template-columns:var\(--rig-live-rail-w,[^;]*\) 0 minmax\(0,1fr\)/],
      ['RunPage.css', '.rig .rg-run-gate', /grid-template-columns:minmax\(0,1fr\) 0 var\(--rig-run-side-w,300px\)/],
      ['runlanes.css', '.rig .rg-ln-body.with-panel', /grid-template-columns:minmax\(0,1fr\) 0 var\(--rig-ln-panel-w,/],
      ['inspector.css', '.rg-al.rg-al-col', /grid-template-columns:minmax\(0,1fr\) 0 var\(--rig-al-side-w,300px\)/],
      ['machine/machine.css', '.rg-mh-watch', /grid-template-columns:var\(--rig-mh-steps-w,[^;]*\) 0 minmax\(0,2fr\)/],
    ]) expect(body(file, sel), `${file} ${sel}`).toMatch(want)
    expect(sheet('NativePrompts.css')).toMatch(/grid-template-columns:var\(--rig-np-list-w,17\.5rem\) 0 minmax\(0,1fr\)/)
  })
})

describe('a model row on a machine\'s page', () => {
  it('lets its fit label wrap inside its own column, so a long one never runs under Forget and Serve', () => {
    const tag = body('machine/machine.css', '.rg-mh-frow .rg-mh-tag')
    expect(tag).toContain('white-space:normal')
    expect(tag).toMatch(/max-width:100%/)
  })
})

describe('a workspace card', () => {
  it('does not clip what opens from it, so its More menu shows every item', () => {
    expect(body('canvas/canvas.css', '.rig .rg-wsl-card')).not.toMatch(/overflow:hidden/)
  })
})
