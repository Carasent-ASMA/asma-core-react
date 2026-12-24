import { flow, isAlive, type IAnyStateTreeNode } from 'mobx-state-tree'

/** MST's own `FlowReturn`, which the package does not export. */
type FlowReturn<R> = R extends Promise<infer T> ? T : R

/**
 * MST's `flow`, stopped once `target` is no longer alive.
 *
 * A widget's store is destroyed when the widget unmounts (`_useInstanceMst$`, ASMA-9722). A flow that is still waiting for
 * a request then resumes on a dead node: MST only warns ("no longer part of a state tree") and carries on, and the first
 * write that creates nodes (`applySnapshot`, `push`, assigning an object) throws
 * `Cannot read properties of undefined (reading 'addNodeToCache')`, which the flow's own `catch` usually shows as an error
 * snackbar. This wrapper checks `target` after every `yield` and, once it is dead, drops the rest of the generator: nothing
 * is written, nothing is reported, and the returned promise resolves to `undefined`.
 *
 * While `target` is alive it behaves exactly like `flow`: every step runs as an action, a rejected promise is thrown into the
 * generator at its `yield`, and the generator's value is returned.
 *
 * An abandoned generator does not run its `finally` blocks; whatever they would reset belongs to the dead store.
 *
 * Typed exactly like MST's `flow` (`Args extends any[]`, yielded values `any`, `Promise<FlowReturn<R>>`), so replacing
 * `flow(function* …)` with `flowWhileAlive(self, function* …)` needs no other change. The promise is typed as the
 * generator's result, but resolves `undefined` once `target` has died: a caller still running after its store is gone
 * must not read the result blindly.
 *
 * @param target the node the flow writes to, usually `self`; a flow on a child store stops when that child is replaced
 * @param generator the flow body, as for `flow`
 * @returns the flow, resolving to the generator's value, or to `undefined` when `target` died on the way
 *
 * @example
 *      .actions((self) => ({
 *          fetchLastChats: flowWhileAlive(self, function* (recipient_id: string) {
 *              const res = yield* toGenerator(fetchLastChats(recipient_id))
 *              applySnapshot(self.tickets, res.tickets) // never reached on a destroyed store
 *          }),
 *      }))
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the same `any`s as MST's `flow`, so this is a drop-in replacement */
export function flowWhileAlive<R, Args extends any[]>(
    target: IAnyStateTreeNode,
    generator: (...args: Args) => Generator<PromiseLike<any>, R, any>,
): (...args: Args) => Promise<FlowReturn<R>> {
    return flow(function* whileAlive(...args: Args): Generator<PromiseLike<any>, R | undefined, any> {
        if (!isAlive(target)) return undefined

        const steps = generator(...args)
        let step = steps.next()

        while (!step.done) {
            let resumed: { value: unknown } | { error: unknown }

            try {
                resumed = { value: yield step.value }
            } catch (error) {
                resumed = { error }
            }

            if (!isAlive(target)) return undefined

            step = 'error' in resumed ? steps.throw(resumed.error) : steps.next(resumed.value)
        }

        return step.value
    }) as (...args: Args) => Promise<FlowReturn<R>>
}
/* eslint-enable @typescript-eslint/no-explicit-any */
