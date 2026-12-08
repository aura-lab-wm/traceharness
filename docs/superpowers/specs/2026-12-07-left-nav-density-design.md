# Workspace sidebar, Analysis, a slower tour, and pages that fit the window

Agreed with Alvi on 2026-12-07, after Antonio's review of the redesign.

## Why

- Antonio did not like the strip of tabs under the top bar (Overview / Data / Results / My work, and under Data, Tasks /
  Runs). He preferred the earlier left-side navigation, and so does Alvi: it is easier to see where you are.
- Results' pages (Model × harness, Outcomes, Tokens, Judge & integrity, Trajectory features, Report) read as analysis,
  not results. The section is renamed **Analysis**.
- The tour moves on before a step can be read.
- "The platform feels like 125% zoom or more; you need to scroll down in most cases." Opening a computer-use or browser-use
  run feels the same way.
- The run page shows the recorded harness (full JSON, View / Copy / Download, Fork recorded harness) on every run, though
  all the runs of a harness share it.

## What we measured

Headless Chrome against the local console, mouse pointer, 2026-12-07.

| | TraceHarness now | GitHub | Grafana | Hugging Face |
|---|---|---|---|---|
| body text, x-height | 15px, 7.4px | 14px, 7.4px | 14px, 7.6px | 16px, 7.8px |
| tab height | 44 | 28 | 32 | 28 |
| button height | 40 | 28 | 28 | 36 |
| table row height | 40 (Runs), 67 (Results grid) | 40 | 42 | 49 |
| first table row, 1440×900 | Runs 570, Results 797, Overview 1195 | 363 (file list) | 110 | 496 (dataset viewer) |
| rows visible, 1440×900 | Runs 8, Results 1, Overview 0 | 13 | 11 | 8 |

- The letters are not too big: the x-height matches GitHub's. The extra height comes from the controls and the pinned
  bars. Above every workspace page's title there are 188px of bars (top bar 56, section strip 86 with the sub-tabs, the
  "Not in a workspace" line 37), and the controls are 1.25 to 1.5 times the height other tools use. That is the "125%".
- The tokens say a control is 32px with a mouse (`--rig-h-btn`, rig.css), but buttons measure 40 and tabs 44. The
  comment above the tokens says 28.
- Run page, 1440×900: the title at y=235, "How it failed" at 444, the first step at 712 (browser run) or 761 (desktop
  run), with 3 to 4 steps on screen. At 1280×800 a browser run shows 2. In a 450-step desktop run, the step column is
  18,012px tall and scrolls with the page, so the step detail scrolls away. At 1470×830 the Tool call sits 1,410px
  down the detail, and the close-up is drawn 503px wide from a small crop, so it looks pixelated. On a browser click with no
  coordinates, the caption says "typing, a key, a wait, a shell command".
- Tour: a step stays up 4 s plus 50 ms a word, at most 9 s, so the seven steps take about 47 s. The Results step has
  113 words and gets 9 s, which means reading at about 750 words a minute. Adults read non-fiction silently at about
  240 (Brysbaert 2019, a meta-analysis of 190 studies).
- Recorded harness: in the four local datasets with snapshots (54 harness × model conditions, 4,989 runs), every
  condition has exactly one harness hash. On the run page, the block repeats the same JSON for every run of a
  condition.

## Goals

- One left sidebar for a workspace's sections and pages, like before the redesign, at every width from 1024 to 1512.
- Results is called Analysis everywhere: sidebar, titles, tour, Learn, ⌘K. The old name still finds it.
- Each tour step stays up long enough to read at an ordinary pace; the whole tour takes about two minutes.
- Pages fit a laptop window: at 1440×900 a workspace page's first data row is at y ≤ 360. At 1280×800 the Runs
  list shows at least 8 rows.
- A run page fits the window with no page scroll: only the step list and the step detail scroll.
- The recorded harness is shown once per harness, not on every run.

## Non-goals

- No change to the letter size (body 15px stays), the font, the colours, or what any page computes.
- No new pages, sections or features. Nothing is removed except the repeated harness block on runs.
- Touch and phone widths keep their 44px targets.

## Anti-goals

- A denser page that loses the "where am I" marking, or a sidebar that hides a page that is reachable today.
- Text clipped or overlapping at any width from 1024 to 1512, or in any clicked state (a step open, a menu open, the
  inspector open, the sidebar folded).
- A rename that breaks an old link (`#/rig/an:…` stays valid) or an old name typed into ⌘K.

## Approaches

- **A, chosen: a left sidebar for the workspace; the top bar stays.** The top bar keeps the places outside a workspace
  (My Workspaces, New workspace, Harnesses, Learn, Settings, ⌘K, Help). The section strip and its sub-tabs go away, and the
  sidebar lists the workspace's sections with their pages under them. This is the smallest change that gives back the left
  navigation Antonio asked for, and it frees the 123px of strip and status line.
- **B, considered: everything in the sidebar, no top bar.** This is closest to the old rail, but it moves every global
  place as well and changes more than was asked. It also puts workspace pages and global places in one long list.
- Keeping the top strip and only shrinking it was ruled out: it was the layout Antonio objected to.

## The design

### 1. The workspace sidebar

- Order, from the top:
  - the workspace's name. When nothing is saved, the "Not in a workspace · Save as a workspace" line moves here.
  - Overview
  - Data, with Tasks and Runs under it
  - Analysis, with Model × harness, Outcomes, Tokens, Judge & integrity, Trajectory features and Report under it
  - My work

  The `NAV` tree in `navTree.js` stays the one source. The sidebar renders its sections and children; their labels, `el`
  and `tour` hooks are unchanged, except Results.
- On a Harnesses page, the sidebar holds the Harnesses pages in their two groups (Run; Make a harness), in place of the
  harness strip.
- The page you are on is marked, and so is its section. Sections stay expanded; there is no accordion to open.
- It is open from 1280px up (the console's laptop breakpoint), 224px wide (`--rig-side-w`), and folded below it to the
  old 76px rail (`--rig-rail-w`): an icon with its short word under it. ⌘B opens
  or folds it at any width from 768px, and the choice is remembered; open, it pushes the page aside, never over it.
  Under 768px the phone strip stays as it is.
- Folded, it shows the sections' icons and short words. A section that has pages opens a small
  menu of them on click, so every page stays two clicks away. On a Harnesses page the two groups (Run; Make a harness)
  work the same way.
- The model / harness / oracle line under each page title stays where it is.

### 2. Results becomes Analysis

- Change the label in `NAV` and every visible string that names the section: page titles, breadcrumbs, the tour, Learn
  and the glossary.
- Add `Results` to `NAV_ALIASES` so ⌘K finds Analysis by its old name, the way the other old names work
  (old-names.dom.test.jsx).
- "Analysis" was itself an old name, for My work. The current name wins: the alias `Analysis → My work` goes, and
  so do `Analysis › Trajectory features` and `Analysis › Report`, which are now the pages' real paths.
  `Analysis › Questions` (Overview) and `Analysis › Sentinel` (Harnesses) stay.
- The My work canvas's lanes are relabelled Data · Analysis · Notes (they were Data · Results · Analysis), so the lane
  of pinned cells matches the section they come from. Lane ids stay, so saved boards keep their layout.
- Route kinds and hashes do not change (`an:<dir>:family` and the rest).

### 3. The run page fits the window

- The page itself does not scroll at 1024–1512 wide and 800–900 high. The header is two lines: the task title with its
  outcome and actions, then the meta and figures in one row. Below it, the step list and the step detail fill the
  rest, and each scrolls on its own.
- "How it failed" becomes one line: the heading, the failure's short words (the chip it has today, such as "cut off"),
  a "Why" toggle and "Show step n". The full finding and its evidence open under Why, closed at first.
- The Learn links on the page go into one "Learn" menu.
- Step rows are 32px high.
- Step detail order: the action (tool call), then the reply or output, then the screenshot. The screenshot fits
  the panel (never upscaled past its natural size), with Before / After as now.
- The close-up becomes a small thumbnail that opens full size on click. It is never drawn larger than its crop.
- A browser click with an element id and no coordinates is captioned "Clicked element 149; the recording gives no
  screen position for it." The current caption stays for typing, keys, waits and shell commands.
- The recorded harness leaves the run page and the Task investigator, for every dataset. Both drop `HarnessSection`
  (the Full harness JSON and Fork recorded harness). The harness name and hash stay in the run's meta line. The name
  opens Analysis › Model × harness with the run's own cell selected (`sel=cell:<model>:<harness>`). The cell's
  configuration panel (`FamilyConfiguration`) already shows each recorded snapshot's Full harness JSON once, with
  "recorded for N / N runs". It gets "Fork this harness", which drafts from the snapshot in view, taking model and task
  from that snapshot's first run (the draft already asks for a review of both). Fork stays disabled, with today's
  reason, for importer-reconstructed snapshots.
- Imported snapshots differ run to run only by what the run did. Measured on the local imports: Holo4 has 212
  snapshots for 213 runs, WebArena 382 for 398, OSWorld-Verified 1,336 for 2,527. The fields that differ are the tools
  the run used, its step count, the model and the system prompt's hash. That is behaviour, not settings. So the
  run page shows a "this run's harness differs" line only for runs TraceHarness recorded itself (source `ledger`),
  and only when that model × harness has more than one recorded snapshot.
- Container runs keep the broker's Model calls table below the steps. Only that table is reached by scrolling the
  page.

### 4. Density

- With a mouse, controls are 32px (`--rig-h-ctl`): tabs, buttons, inputs, sidebar items. Fix whatever makes them 40 and
  44 today. Make the comment above the tokens match. Touch and phone widths keep 44.
- Table rows stay 40. The Analysis grid's cells drop from 67 to about 44 by keeping each cell to one line, with the
  detail in the inspector.
- The page title (h1) goes from 24px to 20px (Hugging Face uses 20).
- Stat cards that stack (Overview, Runs) sit in one row.
- Targets at 1440×900: the first data row at y ≤ 360 on Overview, Tasks, Runs and Analysis › Model × harness. At
  1280×800: at least 8 rows on Runs, and on a run page at least 12 steps on screen with nothing below the fold
  but list and detail content.

### 5. The tour

- Reading time per step: 5 s plus 250 ms a word (about 240 words a minute), at most 30 s. With today's step texts that
  comes to about 2¼ minutes; the shorter rewritten texts bring it to about two. Pause, back and next stay as they are.
- The offer card reads: "Seven short steps, about two minutes: your workspaces, the top bar, the sidebar, and a
  workspace's Data and Analysis. Pause or go back any time." The button reads "Take the tour".
- Rewrite the steps for the sidebar and for Analysis. "The top bar" step describes the top bar and the sidebar, and
  spots the sidebar. The Analysis step names its pages in fewer words than today's 113.
- A test pins the total reading time of the seven steps to 90–150 s, so a later edit cannot make it fast again.

## How we check it

- The repo has unit and DOM tests (vitest, jsdom), and `scripts/console_width_check.py` checks overflow in a real
  browser with Python Playwright. jsdom cannot measure layout, so the density and fit targets go into that script as a
  `--fit` mode. It runs at 1024×768, 1280×800, 1440×900 and 1512×982, on Overview, Tasks, Runs and Analysis › Model ×
  harness, and on the runs passed with `--run` (a desktop run and a browser run), with a step open, a menu open and
  the sidebar folded. It prints each target with pass or fail and can save screenshots. A `--channel chrome` option
  uses the installed Chrome. It runs by hand before a push, like the rest of the script.
- DOM tests cover the parts jsdom can see: the sidebar's items and marking, the Analysis label and its ⌘K alias, the
  run page without the harness block, the mismatch line, the click caption, and the tour total.

## Calls made after the builder check

The reviewer's eight questions were settled as written above: which "Analysis" wins in ⌘K and the canvas lane names;
the harness block leaving every dataset's runs, and "differs" meaning recorded-by-TraceHarness snapshots only; where
the Model calls table goes; the fold at 1280px with a remembered ⌘B; folded pages in a menu per section; the one-line
"How it failed"; the cell link and the fork's model and task; and extending the existing width check.

## Left to the builder

- The sidebar's exact width, spacing and folded icons, within the 32px control height and the current tokens.
- Where the 40 and 44 heights come from, and the smallest fix.
- How the run page's two scrollers share height with the inspector open.
- Whether the Task investigator needs any other change after the harness block is removed.
- Wording of the rewritten tour steps, in the existing plain style.

## Constraints

- Public repository: no local paths, host names or user names in code, tests, docs or commits.
- Every visible change is checked at widths 1024–1512 and in its clicked states before it is called done.
- Existing links and ⌘K names keep working. The tests in old-names.dom.test.jsx keep passing.
