export interface KeyedStore<T> {
  get: (id: string) => T | undefined
  subscribe: (id: string, listener: () => void) => () => void
  setMany: (entries: Iterable<readonly [string, T]>) => void
  deleteMany: (ids: readonly string[]) => void
  clear: () => void
}

export function createKeyedStore<T>(initial?: ReadonlyMap<string, T>): KeyedStore<T> {
  const values = new Map<string, T>(initial)
  const listeners = new Map<string, Set<() => void>>()

  const notify = (id: string) => {
    const bucket = listeners.get(id)
    if (!bucket) return
    for (const listener of bucket) listener()
  }

  return {
    get: (id) => values.get(id),
    subscribe: (id, listener) => {
      let bucket = listeners.get(id)
      if (!bucket) {
        bucket = new Set()
        listeners.set(id, bucket)
      }
      bucket.add(listener)
      return () => {
        bucket.delete(listener)
        if (bucket.size === 0) listeners.delete(id)
      }
    },
    setMany: (entries) => {
      for (const [id, value] of entries) {
        if (Object.is(values.get(id), value)) continue
        values.set(id, value)
        notify(id)
      }
    },
    deleteMany: (ids) => {
      for (const id of ids) {
        if (!values.delete(id)) continue
        notify(id)
      }
    },
    clear: () => {
      if (values.size === 0) return
      const affected = [...values.keys()]
      values.clear()
      for (const id of affected) notify(id)
    },
  }
}
