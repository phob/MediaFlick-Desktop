import { api } from "./api/client.ts"
import type { BrowsingPage } from "./api/types/libraries.ts"

export type LatestSaveEntry<T> = {
  value: T
  onSettled?: () => void
  onError?: (error: Error) => void
}

export function createLatestSaveQueue<T>(save: (value: T) => Promise<void>) {
  let active = false
  let pending: LatestSaveEntry<T> | null = null

  const drain = async () => {
    if (active) return
    active = true
    try {
      while (pending !== null) {
        const entry = pending
        pending = null
        try {
          await save(entry.value)
          if (pending === null) entry.onSettled?.()
        } catch (caught) {
          if (pending === null) {
            const error = caught instanceof Error ? caught : new Error("Could not save change")
            entry.onError?.(error)
          }
        }
      }
    } finally {
      active = false
    }
  }

  return (entry: LatestSaveEntry<T>) => {
    pending = entry
    void drain()
  }
}

export function createAccountBrowsingSaver(
  save: (account: string, page: BrowsingPage, route: string) => Promise<void>,
) {
  const queues = new Map<string, (entry: LatestSaveEntry<string>) => void>()
  const accounts = new Map<string, { active: Set<BrowsingPage>; sync: Set<() => void> }>()

  const accountState = (account: string) => {
    let state = accounts.get(account)
    if (!state) {
      state = { active: new Set(), sync: new Set() }
      accounts.set(account, state)
    }
    return state
  }

  const finishPage = (account: string, page: BrowsingPage, sync?: () => void) => {
    const state = accounts.get(account)
    if (!state) {
      sync?.()
      return
    }
    state.active.delete(page)
    if (sync) state.sync.add(sync)
    if (state.active.size === 0) {
      accounts.delete(account)
      for (const run of state.sync) run()
    }
  }

  return (
    account: string,
    page: BrowsingPage,
    route: string,
    callbacks: { onSettled?: () => void; onError?: (error: Error) => void } = {},
  ) => {
    const key = `${account}\0${page}`
    let enqueue = queues.get(key)
    if (!enqueue) {
      enqueue = createLatestSaveQueue<string>((nextRoute) => save(account, page, nextRoute))
      queues.set(key, enqueue)
    }
    accountState(account).active.add(page)
    enqueue({
      value: route,
      onSettled: () => finishPage(account, page, callbacks.onSettled),
      onError: (error) => {
        callbacks.onError?.(error)
        finishPage(account, page, callbacks.onSettled)
      },
    })
  }
}

export const saveBrowsingOrdered = createAccountBrowsingSaver(async (account, page, route) => {
  await api.saveBrowsing(page, route, account)
})
