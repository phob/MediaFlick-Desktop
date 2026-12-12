import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react"
import type {
  ItemRatings,
  NormalizedRating,
  RatingSourceDefinition,
} from "./api"

const NOOP = () => {}
const EMPTY_RATINGS: DisplayRating[] = []
const EMPTY_RESULT: CardRatingsResult = { ratings: EMPTY_RATINGS, item: undefined }

export type RatingsContextValue = {
  get: (id: string) => ItemRatings | undefined
  subscribe: (id: string, listener: () => void) => () => void
  selected: readonly string[]
  definitions: ReadonlyMap<string, RatingSourceDefinition>
  register: (id: string) => () => void
}

export function createStaticRatingsContext(
  items: ReadonlyMap<string, ItemRatings>,
  selected: readonly string[],
  definitions: ReadonlyMap<string, RatingSourceDefinition>,
  register: (id: string) => () => void = () => NOOP,
): RatingsContextValue {
  return {
    get: (id) => items.get(id),
    subscribe: () => NOOP,
    selected,
    definitions,
    register,
  }
}

export const RatingsContext = createContext<RatingsContextValue | null>(null)

export type DisplayRating = {
  rating: NormalizedRating
  definition: RatingSourceDefinition
  formatted: string
  accessibleValue: string
}

interface CardRatingsResult {
  ratings: DisplayRating[]
  item: ItemRatings | undefined
}

export function formatRating(
  rating: NormalizedRating,
  definition: RatingSourceDefinition,
): Pick<DisplayRating, "formatted" | "accessibleValue"> {
  const value = Number(rating.value)
  if (!Number.isFinite(value)) return { formatted: "", accessibleValue: "" }
  switch (definition.format) {
    case "percent": {
      const rounded = Math.round(value)
      return { formatted: `${rounded}%`, accessibleValue: `${rounded} percent` }
    }
    case "integer": {
      const rounded = Math.round(value)
      return {
        formatted: String(rounded),
        accessibleValue: `${rounded} out of ${definition.scaleMax}`,
      }
    }
    case "stars": {
      const decimal = value.toFixed(1)
      return {
        formatted: `★${decimal}`,
        accessibleValue: `${decimal} out of ${definition.scaleMax}`,
      }
    }
    default: {
      const decimal = value.toFixed(1)
      return {
        formatted: decimal,
        accessibleValue: `${decimal} out of ${definition.scaleMax}`,
      }
    }
  }
}

export function useCardRatings(itemId: string): CardRatingsResult {
  const context = useContext(RatingsContext)
  const register = context?.register
  useEffect(() => register?.(itemId), [register, itemId])

  const subscribe = useCallback(
    (listener: () => void) => (context ? context.subscribe(itemId, listener) : NOOP),
    [context, itemId],
  )
  const getSnapshot = useCallback(
    () => context?.get(itemId),
    [context, itemId],
  )
  const item = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const selected = context?.selected
  const definitions = context?.definitions

  return useMemo(() => {
    if (!item || !selected || !definitions || selected.length === 0) {
      return item ? { ratings: EMPTY_RATINGS, item } : EMPTY_RESULT
    }
    const bySource = new Map(item.ratings.map((rating) => [rating.sourceId, rating]))
    const ratings = selected.flatMap((sourceId) => {
      const rating = bySource.get(sourceId)
      const definition = definitions.get(sourceId)
      if (!rating || !definition) return []
      const formatted = formatRating(rating, definition)
      if (!formatted.formatted) return []
      return [{ rating, definition, ...formatted }]
    })
    return { ratings, item }
  }, [item, selected, definitions])
}
