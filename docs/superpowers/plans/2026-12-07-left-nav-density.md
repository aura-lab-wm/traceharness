# Workspace sidebar, Analysis, tour pace and page fit — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the workspace tab strip with a left sidebar, rename Results to Analysis, slow the tour, tighten
control heights, make the run page fit the window, and show a recorded harness once per harness instead of on every run.

**Architecture:** All front-end, in `traceharness/frontend/src/rig`. `navTree.js` stays the one source of places; a new
`WorkspaceSidebar.jsx` draws its sections where `TopBar.jsx`'s strip was. CSS tokens in `rig.css` carry the density.
The run page's flex column gets a definite height so its step list and step detail scroll on their own. The width
check script gains a `--fit` mode for the targets jsdom cannot measure.

**Tech Stack:** React 18, Vite, vitest + jsdom + Testing Library, CSS custom properties; Python Playwright for the
layout check.

**Spec:** `docs/superpowers/specs/2026-12-07-left-nav-density-design.md`

## Global Constraints

- Body text stays 15px; font, colours and every computed number unchanged.
- With a mouse, controls are 32px (`--rig-h-ctl`); touch and phone keep 44 (`(max-width:767px),(pointer:coarse)` rule).
- Width queries use only `displayClasses.js` boundaries (`up()`, `below()`, `isUp()`, `isBelow()`); 1280 = `laptop`.
- Old links (`#/rig/an:…`, every route kind) and every name in `NAV_ALIASES` keep working, except the three the spec
  retires (`Analysis` → My work, `Analysis › Trajectory features`, `Analysis › Report`).
- Public repository: no local paths, host names, user names or private dataset names in code, tests, docs or commits.
- Comments: few, terse, lower case, the file's own style. Commits `type: description`, no assistant trailers.
- Test command for one file: `cd traceharness/frontend && npx vitest run <path>`; whole suite: `npm test` there.

## Review Focus

1. A page reachable today that the sidebar hides (folded, or a Harnesses page): every page must stay ≤ 2 clicks.
2. ⌘B typed inside a text field, the palette or a code box must not fold the sidebar.
3. A run with no ledger yet (loading, error, NoLedger gate) must still fit the window and show no harness block.
4. The `sel=cell:` link from a run whose model or harness is no longer in the Analysis grid (filtered out) must open
   the page without a broken inspector.
5. A browser click whose code holds no element id (`click()` with a selector string, `mouse_click(x, y)`) keeps the
   generic caption.

Each is pinned by a test in the task that owns it (Task 2: 1–2, Task 5: 3 and 5, Task 6: 4).

---

### Task 1: Results becomes Analysis

**Files:**
- Modify: `navTree.js` (NAV `results` label; header comment; `NAV_ALIASES`), `canvas/board.js` (`LANES` labels),
  `tours/workspaces.js`, `Tour.jsx` (step `analysis` title/body), `TourOffer.jsx`, `PaletteDialog.jsx:43`,
  `learn/glossary.js`, `learn/articles/*.json` ("Click Results" lines), `views/start/lists.jsx`, `views/start/hero.jsx`,
  `views/dataset.jsx`, `views/analysis.jsx` (visible "Results ›" link words), `RigApp.jsx`/`TopBar.jsx` header comments.
- Test: `navTree.test.js`, `old-names.dom.test.jsx`, `canvas/CanvasPage.dom.test.jsx`, plus every test listed by
  `grep -rln "'Results'\|Results ›\|nav-results" src` that pins the old label.

**Interfaces:**
- Produces: NAV entry `{ id: 'results', label: 'Analysis', … }` — the id, `el: 'nav-results'` and `tour: 'nav-results'`
  stay, so selectors in later tasks are unchanged.

- [ ] **Step 1: Write the failing tests** in `navTree.test.js`:

```js
it('the numbers section is called Analysis, and Results finds it', () => {
  expect(NAV.find((s) => s.id === 'results').label).toBe('Analysis')
  const a = NAV_ALIASES.find((x) => x.old === 'Results')
  expect(a).toMatchObject({ now: 'Analysis', an: 'family' })
  expect(NAV_ALIASES.some((x) => x.old === 'Analysis')).toBe(false)
  expect(NAV_ALIASES.map((x) => x.old)).toEqual(expect.arrayContaining(['Analysis › Questions', 'Analysis › Sentinel']))
  expect(NAV_ALIASES.some((x) => /^Results ›/.test(x.now))).toBe(false)
})
it('no Learn article or tour says Results as a place', () => {
  // read every articles/*.json and tours/*.js as text
  expect(texts.filter((t) => /Results ›|Click Results/.test(t))).toEqual([])
})
```

  and in `canvas/CanvasPage.dom.test.jsx` (or a `board.test.js` beside `board.js`):
  `expect(LANES.map((l) => [l.id, l.label])).toEqual([['data', 'Data'], ['results', 'Analysis'], ['analysis', 'Notes']])`.

- [ ] **Step 2: Run** `npx vitest run src/rig/navTree.test.js src/rig/canvas` — Expected: FAIL on the label and lanes.

- [ ] **Step 3: Implement.** Label `'Analysis'`; aliases: add
  `{ old: 'Results', now: 'Analysis', an: 'family', why: 'the section of numbers was called Results before' }`, delete
  the three retired ones, change `now` texts `Results › X` to `Analysis › X`. Lanes: labels only. Replace the visible
  word in every file listed; "Results directory" (an import field) and `ResultsMatrix` are other things — leave them.

- [ ] **Step 4: Run the suite** `npm test` — update only assertions that pinned the old visible word (e.g. `topbar`
  expects `['Overview', 'Data', 'Analysis', 'My work']`). Expected: all pass.

- [ ] **Step 5: Commit** `git commit -m "Rename the Results section to Analysis"`

---

### Task 2: The workspace sidebar

**Files:**
- Create: `WorkspaceSidebar.jsx`, `sidebar.css`, `sidebar.dom.test.jsx`
- Modify: `RigApp.jsx:813-820` (layout; ⌘B), `TopBar.jsx` (keep `Strip` for phones only; export `NoWorkspace`
  unchanged), `topbar.css` (drop desktop strip rules), `rig.css` (`--rig-nav-w` follows the sidebar).
- Test: rewrite the strip expectations in `topbar.dom.test.jsx`, `nav-group.dom.test.jsx`,
  `no-workspace-strip.dom.test.jsx`, `Tour.dom.test.jsx`, `tour-targets.dom.test.jsx` to the sidebar.

**Interfaces:**
- Consumes: `topModel()` → `{ sections, strip }` (navTree.js:202), `NoWorkspace`, `Place`-like marking via `useRig().isHere`.
- Produces: `export function WorkspaceSidebar({ sections, strip, loose, dir, onSaved, onGo, folded, onFold })`;
  root `<nav className="rg-wsnav" data-el="workspace-sections" aria-label="Workspace sections">` (or
  `data-el="harness-pages"` / `aria-label="Harnesses pages"` on a Harnesses page); each section is a group with
  `data-section`/`data-kids` = its id; items keep their `el`/`tour` attributes and `aria-current` ('page' | 'location').
  Fold state: `localStorage['rig.nav']` = `'open' | 'folded'`, absent = by width.

- [ ] **Step 1: Write the failing tests** in `sidebar.dom.test.jsx` (use `inWorkspace()` from topbar.dom.test as a
  shared helper in `test/rig-testing` if needed):

```js
it('lists every section with all its pages, the page in view marked', async () => {
  inWorkspace(`an:${MINI}:outcomes`)
  const s = await waitFor(() => side())
  expect(groups(s)).toEqual([['overview', ['Overview']], ['data', ['Data', 'Tasks', 'Runs']],
    ['results', ['Analysis', 'Model × harness', 'Outcomes', 'Tokens', 'Judge & integrity', 'Trajectory features', 'Report']],
    ['work', ['My work']]])
  expect(marked(s)).toEqual(['Analysis:location', 'Outcomes:page'])
  expect(document.querySelector('.rg-strip-t')).toBeNull()
})
it('a Harnesses page lists the Harnesses pages in their two groups', () => { /* blocks → 10 pages, Build a harness:page */ })
it('Not in a workspace sits at the top of the sidebar', () => { /* ds:mini → first child is [data-el="not-in-workspace"] */ })
it('folds below 1280 and opens with ⌘B; the choice is remembered', () => {
  // innerWidth 1100 → .rg-wsnav.folded; keyDown {key:'b', metaKey:true} → not folded; localStorage['rig.nav'] === 'open'
})
it('⌘B typed in a text field does nothing', () => { /* focus palette input, keyDown b+meta → fold state unchanged */ })
it('folded, a section with pages opens a menu of them: every page two clicks away', () => {
  // folded; click [data-el~="nav-results"] → menu items = the six Analysis pages; click Tokens → shown() an:mini:tokens
})
```

- [ ] **Step 2: Run** `npx vitest run src/rig/sidebar.dom.test.jsx` — Expected: FAIL (`WorkspaceSidebar` missing).

- [ ] **Step 3: Implement.**
  - `WorkspaceSidebar`: top block = workspace name (or `NoWorkspace` when `loose`), then each section's head (icon +
    label) and its children as indented items; on a Harnesses page, the `strip` children grouped by `group` as in
    `HarnessStrip`. Folded: icons with the `short` word under each (old 76px rail, `--rig-rail-w`), and a section or
    group with pages is a `Menu` button listing them. Open width `--rig-side-w` (224px).
  - `RigApp`: `<main className="rg-work">` keeps `WorkspaceTabs` on top; below it a row
    `<div className="rg-work-row">{sidebar}<div className="rg-panes">…</div></div>`. The sidebar renders when
    `sections.length || top.strip`, and not on a phone (`isMobile`), where `SectionBar`/`HarnessStrip`/`NoWorkspace`
    stay as now.
  - Fold: open by default when `isUp('laptop')`, folded otherwise; ⌘B / Ctrl-B toggles when focus is not in an input,
    textarea, select, `[contenteditable]` or the palette; the toggle writes `rig.nav`; a stored value wins over width.
    Add the key to `KeySheet`.
  - Set `--rig-nav-w` on `.rig` to the sidebar's current width (0 on a page without it) so the dock width calc holds.

- [ ] **Step 4: Run** `npm test`. Rewrite the old strip assertions to the sidebar (same labels, same marking, same
  clicks). Expected: all pass.

- [ ] **Step 5: Commit** `git commit -m "Put a workspace's sections in a left sidebar"`

---

### Task 3: Density

**Files:**
- Modify: `rig.css` (tokens near :782-801; `.rg-btn` rules :218, :408, :664, :807; h1 rules :170, :391, :722),
  `topbar.css` (`.rg-top` 56→48, `.rg-top-it`/`.rg-top-brand`/`.rg-top-caret` 40→`var(--rig-h-ctl)`),
  `primitives.jsx` `PageHelp` (Learn menu), stat strip CSS of Overview/Runs (`views/dataset.css`, `views/start.css`),
  Model × harness grid cells (`views/analysis.jsx`/`analysis.css`).
- Test: `rig-css.test.js`, `page-help.dom.test.jsx`.

**Interfaces:**
- Produces: token `--rig-fs-title:20px` used by every page h1 (`.rig h1`, `.rg-dh h1`, `.rg-run-h1`).
- `PageHelp`: `<Menu el="page-learn" label="Learn" items={articles}>`; the "Also called …" text stays visible as
  `[data-el="also-called"]`.

- [ ] **Step 1: Write the failing tests:**
  - `rig-css.test.js`: parse rig.css + topbar.css text:
    `expect(token('--rig-h-btn')).toBe('32px')`; `.rg-top` min-height `48px`; `.rg-top-it` height `var(--rig-h-ctl)`;
    no `height:44px` / `height:40px` left in `topbar.css` outside the phone block; `--rig-fs-title` is `20px` and the
    three h1 rules use it; the comment line above the tokens says 32px with a mouse.
  - `page-help.dom.test.jsx`: on a page with articles, `[data-el="page-learn"]` is a menu button labelled "Learn";
    opening it lists the same article titles as before, and a click opens `guide:<id>`.
- [ ] **Step 2: Run** both files — Expected: FAIL.
- [ ] **Step 3: Implement** the token and rule changes; `PageHelp` as a `Menu`; stat cards `flex-wrap:nowrap` in one
  row from `tablet-wide` up (wrap below); grid cells one line (`white-space:nowrap; text-overflow:ellipsis`, the
  detail stays in the cell's `data-hint` and the inspector).
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Controls 32px with a mouse, 20px page titles, Learn in one menu"`

---

### Task 4: The tour

**Files:**
- Modify: `tourPlay.js` (constants and header comment), `TourOffer.jsx`, `Tour.jsx` (`TOUR_STEPS` sidebar + analysis
  steps, `listWords`).
- Test: `tourPlay.test.js` (create if absent), `Tour.dom.test.jsx`.

**Interfaces:**
- Produces: `READ_BASE_MS = 5000`, `READ_CAP_MS = 30000`, `MS_PER_WORD = 250`; `readingMs(text)` unchanged in shape.

- [ ] **Step 1: Write the failing tests:**

```js
it('a step stays up 5 s plus 250 ms a word, at most 30 s', () => {
  expect(readingMs('')).toBe(5000)
  expect(readingMs('one two three four')).toBe(6000)
  expect(readingMs(Array(200).fill('w').join(' '))).toBe(30000)
})
it('the general tour takes 90 to 150 seconds to read', () => {
  const total = TOUR_STEPS.reduce((ms, s) => ms + readingMs(`${s.title} ${s.body(ctx)}`), 0)
  expect(total).toBeGreaterThanOrEqual(90000); expect(total).toBeLessThanOrEqual(150000)
})
```

  and in `Tour.dom.test.jsx`: the offer reads "Seven short steps, about two minutes: your workspaces, the top bar, the
  sidebar, and a workspace's Data and Analysis. Pause or go back any time." with a button "Take the tour"; the
  top-bar step spots `[data-tour="topbar"]` then `[data-el="workspace-sections"]`; the analysis step is titled
  "Analysis" and its body has under 60 words.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the constants, offer text, and the rewritten steps (plain style, the sidebar described).
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Slow the tour to a readable pace and describe the sidebar"`

---

### Task 5: The run page fits the window

**Files:**
- Modify: `RunPage.css` (`.rg-run`, `.rg-run-body`, header), `RunPage.jsx` (header rows; `WhyFailed` props),
  `views/trajectory.jsx` `WhyFailed` (one line + Why toggle), `views/console.css` (`.rg-cx-rowb` padding for 32px),
  `views/console.jsx` `StepDetail` (order), `StepScreen.jsx`/`StepScreen.css` (fit, thumbnail close-up, caption).
- Test: `views/console.dom.test.jsx` or a new `run-fit.dom.test.jsx`; `StepScreen.test.jsx` (create if absent).

**Interfaces:**
- Produces: `export function elementCaption(name, code)` in `StepScreen.jsx` → `'Clicked element 149; the recording
  gives no screen position for it.'` for `click`/`dblclick` whose first argument is a quoted id, else `null`.
  `StepScreen` gains a `call` prop `{ name, args }`.

- [ ] **Step 1: Write the failing tests:**

```js
it('names the element a browser click hit', () => {
  expect(elementCaption('click', "click('149')")).toBe('Clicked element 149; the recording gives no screen position for it.')
  expect(elementCaption('dblclick', 'dblclick("a12")')).toMatch(/^Clicked element a12;/)
  expect(elementCaption('click', "click('#submit > span')")).toBe(null)  // a selector, not an element id
  expect(elementCaption('mouse_click', 'mouse_click(10, 20)')).toBe(null)
  expect(elementCaption('fill', "fill('149', 'x')")).toBe(null)
})
it('the step detail reads the action first, then the reply, then the picture', () => {
  // order of [data-el="tool-call"], [data-el="step-reply"], [data-el="step-screen"] by DOM position
})
it('How it failed is one line; Why opens the finding and its evidence', () => {
  // [data-el="failure-finding"] shows no .rg-traj-why-t until [data-el="why-toggle"] is pressed (aria-expanded)
})
it('the close-up is a thumbnail that opens full size on click', () => { /* [data-el="step-screen-zoom"] button, aria-expanded */ })
it('a run still loading or without a ledger has no harness block and no page-level extras', () => { /* gate states */ })
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
  - CSS: `.rg-run{height:100%;min-height:0}` (drop `max(560px,100%)`), `.rg-run-body{min-height:0;overflow:hidden}`,
    `.rg-run-gate{min-height:0}`; the step column and detail already scroll (`.rg-cx-col{overflow:auto}`).
  - Header: row 1 title + outcome + id + actions; row 2 meta (model, harness, run n of N, oracle) and figures and
    Run facts in one wrapping row; `PageHelp` moves into row 1's actions as the Learn menu.
  - `WhyFailed`: heading + `FailureChip` + Why toggle (`data-el="why-toggle"`, `aria-expanded`) + Show step n; the text
    and evidence render only when open.
  - Step rows: `.rg-cx-rowb` padding so a one-line row is 32px.
  - `StepDetail` (console.jsx:896-930): tool calls block first, then Reply (with thinking), then the `StepScreen`s.
  - `StepScreen`: picture `max-width:100%; max-height:<detail height minus 120px>`; never scaled past natural size
    (`width:auto` with `max-width:min(100%, naturalWidth px)`); close-up = 160px-wide button, opens a full-size figure.
    Caption: `elementCaption(call.name, call.args.code)` before the generic one.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Fit the run page to the window; action, reply, then the picture"`

---

### Task 6: The recorded harness, once per harness

**Files:**
- Modify: `RunPage.jsx:419` and `views/trajectory.jsx:971` (drop `HarnessSection`), `views/trajectory.jsx:461`
  (delete `HarnessSection` if unused), `RunPage.jsx:375` (harness name → link), `RigApp.jsx` `openTab` (`opt.sel`),
  `FamilyConfigurations.jsx` (Fork), `RecordingFork.jsx` (fork from a snapshot), `learn/articles/09-what-a-harness-is.json`
  (the "shown on the run page beside the recorded harness" sentence), `guidance.js` if it points at the run's block.
- Test: `views/family-configurations.dom.test.jsx`, `views/trajectory.dom.test.jsx`, a new `run-harness.dom.test.jsx`.

**Interfaces:**
- Produces: `openTab(spec, { sel })` sets the opened tab's `sel` (default `null` as now).
  `export function harnessDiffers(cohort, runId)` in `FamilyConfigurations.jsx` → true only when the run's variant has
  `source === 'ledger'` and the cohort has more than one `ledger` variant.
  `ForkRecordedHarness({ snapshot: { config, source, hash }, model, task, title })`.

- [ ] **Step 1: Write the failing tests:**

```js
it('a run page has no recorded harness block', () => { /* run:<id> → no [aria-label="Recorded harness"], no "Fork recorded harness" */ })
it('the harness name opens Analysis with the run\'s cell selected', () => {
  // click [data-el="run-harness-link"] → shown() an:<ds>:family…, parseHash(location.hash).sel === `cell:${model}:${harness}`
})
it('a link to a cell no longer in the grid opens the page without an inspector error', () => { /* filtered model */ })
it('harnessDiffers: only TraceHarness-recorded snapshots count', () => {
  expect(harnessDiffers({ variants: [{ source: 'ledger', runIds: ['a'] }, { source: 'ledger', runIds: ['b'] }] }, 'a')).toBe(true)
  expect(harnessDiffers({ variants: [{ source: 'importer-reconstructed', runIds: ['a'] }, { source: 'importer-reconstructed', runIds: ['b'] }] }, 'a')).toBe(false)
  expect(harnessDiffers({ variants: [{ source: 'ledger', runIds: ['a', 'b'] }] }, 'a')).toBe(false)
})
it('the configuration panel forks the snapshot in view', () => {
  // ledger snapshot → button "Fork this harness" enabled; click → openTab harnesses:fork:<id>; reconstructed → disabled with today's reason
})
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** as the interfaces say; the differs line on the run page reads "This run's recorded harness
  differs from other runs of {harness} under {model}." with the same link.
- [ ] **Step 4: Run** `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Show a recorded harness once, in Analysis, not on every run"`

---

### Task 7: The fit check, and fixing what it finds

**Files:**
- Modify: `scripts/console_width_check.py` (`--fit`, `--run ID` repeatable, `--channel`), its docstring.
- Test: the script itself against a running console (no unit test; it is the test).

**Interfaces:**
- Produces: `python3 scripts/console_width_check.py --url URL --fit --run ID --run ID [--channel chrome] [--shots DIR]`,
  exit 0 when every target passes. Targets, each printed `PASS|FAIL name value limit`:
  - 1440×900: first data row top ≤ 360 on Overview, Tasks, Runs, Analysis › Model × harness of the first dataset.
  - 1280×800: Runs rows fully visible ≥ 8.
  - Each `--run` at 1024×768, 1280×800, 1440×900, 1512×982: the pane scroller (parent of `#rig-doc-main`) has
    `scrollHeight - clientHeight ≤ 1` unless the page has `.rg-run-below`; at 1280×800 ≥ 12 step rows visible; with a
    step open, a menu open and the sidebar folded (⌘B): no horizontal overflow and nothing overlapping the sidebar.
  - Every page at the four sizes: `document.scrollingElement.scrollWidth ≤ innerWidth`.

- [ ] **Step 1:** Add the mode. Build the frontend (`npm run build`) and restart the local console on the branch.
- [ ] **Step 2: Run** it with a desktop computer-use run and a browser run from the local data. Expected first run:
  some FAIL lines — fix each in the owning task's files, with a DOM test where jsdom can see the cause.
- [ ] **Step 3: Run** again until every line is PASS; open the screenshots at 1024, 1280, 1440 and 1512 and look at
  each (sidebar open and folded, a step open, a menu open).
- [ ] **Step 4: Run** `npm test` and `python -m unittest discover -s tests_agentlab` — Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Check page fit and density in a real browser"`
