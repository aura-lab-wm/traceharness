/* A run waiting for a person's answer is said in the top bar at every width. The bar folds its other notices away
   when it runs short of room; it never folds this one, or nobody sees that a run has stopped to ask. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const sheet = (name) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

it('no rule that hides the top bar notices hides the waiting button', () => {
  const hiding = ['topbar.css', 'rig.css'].flatMap((name) => [...sheet(name).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /display:\s*none/.test(body))
    .flatMap(([, selectors]) => selectors.split(',').map((s) => s.trim()).filter((s) => s.includes('.rg-pill-a')).map((s) => `${name}: ${s}`)))
  expect(hiding.length).toBeGreaterThan(0)
  expect(hiding.filter((s) => !s.includes(':not([data-el="waiting-for-you"])'))).toEqual([])
})
