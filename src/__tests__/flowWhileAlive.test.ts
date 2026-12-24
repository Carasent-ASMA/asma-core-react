import { applySnapshot, destroy, flow, toGenerator, types } from 'mobx-state-tree'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

import { flowWhileAlive } from '../helpers/flowWhileAlive.js'

/*
 * ASMA-9722 follow-up: a widget's store is destroyed when the widget unmounts, but a flow that is still waiting for its
 * request resumes on the dead store. On dev this showed as "Cannot read properties of undefined (reading 'addNodeToCache')"
 * and an error snackbar when leaving Overview before the last chats, the active pathfinders or the chat tickets had loaded.
 */

const Ticket = types.model('Ticket', { id: types.identifier, title: '' })

function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })

    return { promise, resolve, reject }
}

let request = deferred<{ id: string; title: string }[]>()
let caught: unknown[] = []
let after: string[] = []

const WidgetStore = types
    .model('WidgetStore', { tickets: types.array(Ticket), loading: false })
    .actions((self) => ({
        /** The pattern the widgets used: plain `flow`, catch reported, flag reset in `finally`. */
        fetchWithFlow: flow(function* () {
            try {
                self.loading = true
                const rows = yield* toGenerator(request.promise)
                applySnapshot(self.tickets, rows)
            } catch (error) {
                caught.push(error)
            } finally {
                self.loading = false
            }
        }),
        fetch: flowWhileAlive(self, function* (prefix: string) {
            try {
                self.loading = true
                const rows = yield* toGenerator(request.promise)
                applySnapshot(
                    self.tickets,
                    rows.map((row) => ({ ...row, title: `${prefix}${row.title}` })),
                )
                after.push('applied')
                return self.tickets.length
            } catch (error) {
                caught.push(error)
                return -1
            } finally {
                self.loading = false
            }
        }),
    }))

const Parent = types
    .model('Parent', { widget: WidgetStore })
    .actions((self) => ({
        replaceWidget() {
            self.widget = WidgetStore.create()
        },
    }))

let warn: MockInstance<typeof console.warn>

beforeEach(() => {
    request = deferred()
    caught = []
    after = []
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
    warn.mockRestore()
})

describe('flowWhileAlive', () => {
    it('reproduces the bug with plain flow: a store destroyed during the request throws addNodeToCache', async () => {
        const store = WidgetStore.create()
        const running = store.fetchWithFlow()

        destroy(store)
        request.resolve([{ id: 't1', title: 'One' }])
        await running

        // The production build fails reading `addNodeToCache`; the development build fails its own assertion first.
        expect(String(caught[0])).toMatch(/addNodeToCache|creation of the observable instance must be done on the initializing phase/)
        expect(warn.mock.calls.some(([message]) => /no longer part of a state tree/.test(String(message)))).toBe(true)
    })

    it('writes and returns as flow does while the store is alive', async () => {
        const store = WidgetStore.create()
        const running = store.fetch('#')

        expect(store.loading).toBe(true)
        request.resolve([{ id: 't1', title: 'One' }])

        await expect(running).resolves.toBe(1)
        expect(store.tickets.map((ticket) => ticket.title)).toEqual(['#One'])
        expect(store.loading).toBe(false)
        expect(caught).toEqual([])
    })

    it('stops without writing, reporting or warning when the store is destroyed during the request', async () => {
        const store = WidgetStore.create()
        const running = store.fetch('#')

        destroy(store)
        request.resolve([{ id: 't1', title: 'One' }])

        await expect(running).resolves.toBeUndefined()
        expect(after).toEqual([])
        expect(caught).toEqual([])
        expect(warn).not.toHaveBeenCalled()
    })

    it('stops when the request fails after the store was destroyed, instead of reporting the failure', async () => {
        const store = WidgetStore.create()
        const running = store.fetch('#')

        destroy(store)
        request.reject(new Error('network'))

        await expect(running).resolves.toBeUndefined()
        expect(caught).toEqual([])
    })

    it('throws a failed request into the generator while the store is alive', async () => {
        const store = WidgetStore.create()
        const running = store.fetch('#')

        request.reject(new Error('network'))

        await expect(running).resolves.toBe(-1)
        expect(caught).toEqual([new Error('network')])
        expect(store.loading).toBe(false)
    })

    it('stops a child store that was replaced in its parent during the request', async () => {
        const parent = Parent.create({ widget: {} })
        const oldWidget = parent.widget
        const running = oldWidget.fetch('#')

        parent.replaceWidget()
        request.resolve([{ id: 't1', title: 'One' }])

        await expect(running).resolves.toBeUndefined()
        expect(parent.widget.tickets).toHaveLength(0)
        expect(caught).toEqual([])
        expect(warn).not.toHaveBeenCalled()
    })

    // Typed like MST's `flow`: replacing `flow(function* …)` needs no other change. Each line below fails `tsc` with a
    // signature that types the result `R | undefined`, yielded values `unknown` or `Args` as `unknown[]`.
    it('is typed exactly like flow, so it replaces it without other changes', async () => {
        const Counter = types.model('Counter', { n: 0 }).actions((self) => ({
            bump: flowWhileAlive(self, function* (by = 1) {
                const step: number = yield Promise.resolve(by)
                self.n += step
                return self.n
            }),
        }))
        const counter = Counter.create()

        const n: number = await counter.bump(2)

        expect(n).toBe(2)
    })

    // MST itself warns about calling an action on a dead store; the body must not run.
    it('does not run its body on a store that is already destroyed', async () => {
        const store = WidgetStore.create()
        const { fetch } = store

        destroy(store)

        await expect(fetch('#')).resolves.toBeUndefined()
        request.resolve([{ id: 't1', title: 'One' }])
        await Promise.resolve()
        expect(after).toEqual([])
        expect(caught).toEqual([])
    })
})
