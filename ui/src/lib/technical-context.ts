import { createContext, useCallback, useContext, useEffect, useSyncExternalStore, type RefObject } from "react"
import type { MediaStream } from "./api"
import { isIntersectionObserverSupported, observeIntersection } from "./intersection"

const TECHNICAL_PREFETCH_MARGIN = "160px"
const NOOP = () => {}

export type TechnicalContextValue = {
  get: (id: string) => MediaStream[] | undefined
  subscribe: (id: string, listener: () => void) => () => void
  register: (id: string) => () => void
}

export function createStaticTechnicalContext(
  items: ReadonlyMap<string, MediaStream[]>,
  register: (id: string) => () => void = () => NOOP,
): TechnicalContextValue {
  return {
    get: (id) => items.get(id),
    subscribe: () => NOOP,
    register,
  }
}

export const TechnicalContext = createContext<TechnicalContextValue | null>(null)

export function useCardTechnical(
  itemId: string,
  visible = true,
  targetRef?: RefObject<HTMLElement | null>,
) {
  const context = useContext(TechnicalContext)
  const register = context?.register

  const subscribe = useCallback(
    (listener: () => void) => (context ? context.subscribe(itemId, listener) : NOOP),
    [context, itemId],
  )
  const getSnapshot = useCallback(
    () => context?.get(itemId),
    [context, itemId],
  )
  const streams = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!visible || !register) return
    const node = targetRef?.current
    if (!node || !isIntersectionObserverSupported()) {
      return register(itemId)
    }
    let unregister: (() => void) | undefined
    const stopObserving = observeIntersection(node, TECHNICAL_PREFETCH_MARGIN, (isIntersecting) => {
      if (isIntersecting) {
        unregister ??= register(itemId)
      } else if (unregister) {
        unregister()
        unregister = undefined
      }
    })
    if (!stopObserving) return register(itemId)
    return () => {
      stopObserving()
      unregister?.()
    }
  }, [itemId, register, visible, targetRef])

  return streams
}
