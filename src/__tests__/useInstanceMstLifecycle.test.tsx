import { render, renderHook } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { destroy, isAlive, types, type Instance } from 'mobx-state-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { _useInstanceMst$ } from '../hooks/_useInstanceMst$.js'

/*
 * ASMA-9722: the store a component gets from _useInstanceMst$ must not outlive the component.
 * The leak on dev was the Min oversikt last chats widget: its messages hold references to a
 * TicketUser that lives for the whole session, MST registers invalidation hooks on that user, and
 * without destroy() those hooks kept every unmounted widget store in memory.
 */

const User = types.model('User', { id: types.identifier, name: '' })
const Directory = types.model('Directory', { users: types.array(User) }).actions((self) => ({
    removeUser(id: string) {
        const user = self.users.find((candidate) => candidate.id === id)

        if (user) destroy(user)
    },
}))

/** Lives for the whole session, like the chat's TicketUser. */
let directory: Instance<typeof Directory>
let onInvalidated: (event: unknown) => void

const WidgetStore = types.model('WidgetStore', {
    author: types.maybe(
        types.reference(User, {
            get: (id) => directory.users.find((user) => user.id === id) as Instance<typeof User>,
            set: (user) => user.id,
            onInvalidated: (event) => onInvalidated(event),
        }),
    ),
    count: 0,
})

const Parent = types.model('Parent', { widget: WidgetStore }).actions((self) => ({
    bump() {
        self.widget.count += 1
    },
}))

const noIdb = () => ({ unregisterAll: () => undefined, idb_check_promise: Promise.resolve() })

const setup = (mobxObserver?: (ev: unknown) => void) => ({
    unique_index: 'asma-core-react-test',
    do_not_persist: true,
    inspectable: false,
    mobxDevtoolsMst: () => Promise.resolve({}),
    getOpenReplayObject: () => ({ mobxObserver }),
})

function createWidgetStore() {
    return WidgetStore.create({ author: 'u1' })
}

beforeEach(() => {
    vi.useFakeTimers()
    directory = Directory.create({ users: [{ id: 'u1', name: 'Kari' }] })
    onInvalidated = vi.fn<(event: unknown) => void>()
})

afterEach(() => {
    vi.useRealTimers()
})

describe('_useInstanceMst$ store lifecycle (ASMA-9722)', () => {
    it('destroys the store after the component unmounts', () => {
        const { result, unmount } = renderHook(() => _useInstanceMst$(createWidgetStore, noIdb, setup()))
        const store = result.current

        vi.runAllTimers()
        expect(isAlive(store)).toBe(true)

        unmount()
        vi.runAllTimers()

        expect(isAlive(store)).toBe(false)
    })

    it('releases the hooks a reference put on a longer-lived target, so the old store is not called back', () => {
        const { result, unmount } = renderHook(() => _useInstanceMst$(createWidgetStore, noIdb, setup()))

        // Resolving the reference is what registers the invalidation hooks on the user.
        expect(result.current.author?.name).toBe('Kari')

        unmount()
        vi.runAllTimers()
        directory.removeUser('u1')

        expect(onInvalidated).not.toHaveBeenCalled()
    })

    it("keeps the store alive through React's development double mount", () => {
        let store: ReturnType<typeof createWidgetStore> | undefined

        function Widget(): ReactNode {
            store = _useInstanceMst$(createWidgetStore, noIdb, setup())
            return null
        }

        const { unmount } = render(
            <StrictMode>
                <Widget />
            </StrictMode>,
        )
        vi.runAllTimers()

        expect(store && isAlive(store)).toBe(true)

        unmount()
        vi.runAllTimers()

        expect(store && isAlive(store)).toBe(false)
    })

    it('keeps the store alive when an effect re-runs with new options', () => {
        const { result, rerender } = renderHook(
            ({ index }: { index: string }) =>
                _useInstanceMst$(createWidgetStore, noIdb, { ...setup(), unique_index: index }),
            { initialProps: { index: 'first' } },
        )

        rerender({ index: 'second' })
        vi.runAllTimers()

        expect(isAlive(result.current)).toBe(true)
    })

    it('leaves a store that belongs to another tree alone', () => {
        const parent = Parent.create({ widget: {} })
        const { unmount } = renderHook(() => _useInstanceMst$(() => parent.widget, noIdb, setup()))

        unmount()
        vi.runAllTimers()

        expect(isAlive(parent.widget)).toBe(true)
    })

    it('stops the OpenReplay snapshot listener on unmount when the store is not persisted', () => {
        // A store inside another tree survives the unmount, so it can still change afterwards.
        const parent = Parent.create({ widget: {} })
        const mobxObserver = vi.fn()
        const { unmount } = renderHook(() =>
            _useInstanceMst$(() => parent.widget, noIdb, setup(mobxObserver)),
        )

        parent.bump()
        expect(mobxObserver).toHaveBeenCalledTimes(1)

        unmount()
        vi.runAllTimers()
        parent.bump()

        expect(mobxObserver).toHaveBeenCalledTimes(1)
    })
})
