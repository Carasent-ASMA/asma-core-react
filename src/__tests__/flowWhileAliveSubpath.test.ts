/** @vitest-environment node */
import { describe, expect, it } from 'vitest'

/*
 * ASMA-9722 sweep: every MST store imports `flowWhileAlive`, and many stores' unit tests run in the node environment.
 * The package root also loads the hooks, which read `localStorage` and `window` on import, and asma-core-helpers, which
 * reads `window`; so a store importing from the root broke all those tests with "localStorage is not defined". The
 * `asma-core-react/flowWhileAlive` subpath (package.json `exports`) points at this module, which loads only the helper
 * and mobx-state-tree.
 */
describe('asma-core-react/flowWhileAlive', () => {
    it('loads without a DOM', async () => {
        expect(typeof globalThis.window).toBe('undefined')

        const { flowWhileAlive } = await import('../helpers/flowWhileAlive.js')

        expect(typeof flowWhileAlive).toBe('function')
    })
})
