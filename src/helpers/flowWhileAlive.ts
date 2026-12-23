import { flow, isAlive, type IAnyStateTreeNode } from 'mobx-state-tree'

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
export function flowWhileAlive<Args extends unknown[], R>(
    target: IAnyStateTreeNode,
    generator: (...args: Args) => Generator<PromiseLike<unknown>, R, unknown>,
): (...args: Args) => Promise<R | undefined> {
    return flow(function* whileAlive(...args: Args): Generator<PromiseLike<unknown>, R | undefined, unknown> {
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
    }) as (...args: Args) => Promise<R | undefined>
}
