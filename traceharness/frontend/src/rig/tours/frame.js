/* Rig · tours/frame.js — the page tours of Learn (Learn, an article, the Glossary, the Reading guide, Reference
   materials). PURE. The old Add data pages are doors of New workspace, toured in tours/new.js.
   Each walks its page top to bottom (pageTours.js says how a step is written). */
import { HEAD } from './words'

const LEARN_NAV = { id: 'nav', title: 'All of Learn', spots: [['[data-el="learn-nav"]']], body: 'Every article, the glossary and the guides, one click away.' }

export const FRAME_TOURS = {
  learn: [
    { id: 'hero', title: 'Learn', spots: [['[data-el="learn-hero"]']], body: 'The articles in five parts, from reading one run to reporting a comparison. The button starts or continues the reading path; the count is what you have read here.' },
    { id: 'index', title: 'The reading path', spots: [['[data-el="learn-part"]:first-of-type']], body: 'One part: what it covers, its articles and the minutes they take. The other parts follow.' },
    { id: 'datasets', title: 'Example datasets', spots: [['[data-el="learn-datasets"]']], body: 'The datasets the articles draw their examples from, and where they are.' },
  ],
  article: [
    { id: 'hero', title: 'An article', spots: [['[data-el="learn-picker"], [data-el="learn-hero"]']], body: 'Its part and place among the articles, and the question it answers. All articles and the arrows beside it move between articles.' },
    { id: 'short', title: 'In short', spots: [['[data-el="learn-in-short"], [data-el="learn-toc"]']], body: 'The answer in a few lines; On this page lists its sections.' },
    { id: 'figure', title: 'Figures', loaded: '[data-el="learn-in-short"]', spots: [['[data-el="learn-figure"]']],
      body: ({ q }) => `Figures drawn from recorded runs.${/Table/.test(q.text('[data-el="learn-figure"]')) ? ' Chart or Table switches each one.' : ''}` },
    { id: 'practice', title: 'Try it', loaded: '[data-el="learn-in-short"]', spots: [['[data-el="learn-example"], [data-el="learn-try"]']], body: 'A worked example on real data, then steps to try in TraceHarness, each opening its page.' },
    { id: 'quiz', title: 'Check yourself', loaded: '[data-el="learn-in-short"]', spots: [['[data-el="learn-quiz"]']], body: 'A short quiz, one question at a time, with the reason for each answer.' },
    { id: 'end', title: 'Sources and next', loaded: '[data-el="learn-in-short"]', spots: [['[data-el="learn-sources"], [data-el="learn-terms"], [data-el="learn-see-also"], [data-el="learn-next"]']], body: 'Its sources, the glossary terms it uses, related articles, and the next article.' },
  ],
  glossary: [
    { id: 'head', title: 'Glossary', spots: [[HEAD]], body: 'Every term the articles and pages use, one plain sentence each.' },
    { id: 'filter', title: 'Find a term', spots: [['[data-tour="glossary-filter"]']], body: 'The filter narrows the list as you type; the count follows.' },
    { id: 'term', title: 'One term', spots: [['[data-el="glossary-row"]:first-of-type']], body: 'The word, its other names, what it means, and the articles that explain it.' },
    { id: 'names', title: 'Page names, old and new', spots: [['[data-el="glossary-names"]']], body: 'Every old page name with the page it is now, and a link to it.' },
    LEARN_NAV,
  ],
  readingGuide: [
    { id: 'head', title: 'Reading guide', spots: [[HEAD]], body: 'A guided path through one dataset, from the big picture to the recorded action that changed an outcome.' },
    { id: 'lab', title: 'Student Lab', spots: [['[data-el="outside-guided-state"]']],
      body: ({ q }) => (/is off/.test(q.text('[data-el="outside-guided-state"]')) ? 'Student Lab is off: the guide reads the same, and lessons beside each run appear once it is on.' : 'Whether the lessons beside each run are on.') },
    { id: 'steps', title: 'Start here', spots: [['[data-el="start-here"]']], body: 'The steps in order; each opens its page as a document beside the guide.' },
    { id: 'more', title: 'Reference and datasets', spots: [['[data-el="next-steps"], [data-el="included-datasets"]']], body: 'The reference materials, and the datasets that come with the lab.' },
    LEARN_NAV,
  ],
  package: [
    { id: 'head', title: 'Reference materials', spots: [[HEAD]], body: 'The school replication package: what it holds and how to reproduce it from this folder.' },
    { id: 'contents', title: 'What it contains', spots: [['[data-tour="package-contents"]']], body: 'Every part of the package, from the guides to the data.' },
    { id: 'datasets', title: 'Included datasets', spots: [['[data-el="included-datasets"]']], body: 'Each dataset in the package with its runs and how it was collected.' },
    { id: 'parts', title: 'Tasks and harnesses', spots: [['[data-tour="package-tasks"], [data-tour="package-harnesses"]']], body: 'The issue of each task, and the definition of each harness.' },
    { id: 'reproduce', title: 'Reproduce', spots: [['[data-tour="package-reproduce"], [data-tour="package-excluded"]']], body: 'The commands that rebuild every number from this folder, and what was left out of the handoff.' },
    LEARN_NAV,
  ],
}
