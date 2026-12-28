import type { DiscoveryScope } from "./api"

export interface DiscoveryDraft {
  prompt: string
  seedTitle: string | null
  scope: DiscoveryScope
}

export const EMPTY_DISCOVERY_DRAFT: DiscoveryDraft = {
  prompt: "",
  seedTitle: null,
  scope: "all",
}

let currentDraft: DiscoveryDraft = EMPTY_DISCOVERY_DRAFT
const draftListeners = new Set<() => void>()
const seenRunSequence = new Map<string, number>()
const finishedRuns = new Set<string>()

export function getDiscoveryDraft(): DiscoveryDraft {
  return currentDraft
}

export function setDiscoveryDraft(next: Partial<DiscoveryDraft>) {
  currentDraft = { ...currentDraft, ...next }
  for (const listener of draftListeners) listener()
}

export function subscribeDiscoveryDraft(listener: () => void) {
  draftListeners.add(listener)
  return () => {
    draftListeners.delete(listener)
  }
}

export function recordRunSequence(runId: string, sequence: number, terminal: boolean): boolean {
  if (finishedRuns.has(runId)) return false
  const previous = seenRunSequence.get(runId) ?? 0
  if (sequence <= previous) return false
  seenRunSequence.set(runId, sequence)
  if (seenRunSequence.size > 64) {
    const oldest = seenRunSequence.keys().next().value
    if (oldest) seenRunSequence.delete(oldest)
  }
  if (terminal) {
    finishedRuns.add(runId)
    if (finishedRuns.size > 64) {
      const oldest = finishedRuns.values().next().value
      if (oldest) finishedRuns.delete(oldest)
    }
  }
  return true
}

export function hasRunFinished(runId: string): boolean {
  return finishedRuns.has(runId)
}

export function latestRunSequence(runId: string): number {
  return seenRunSequence.get(runId) ?? 0
}

export function resetDiscoveryState() {
  seenRunSequence.clear()
  finishedRuns.clear()
  if (
    currentDraft.prompt !== EMPTY_DISCOVERY_DRAFT.prompt
    || currentDraft.seedTitle !== EMPTY_DISCOVERY_DRAFT.seedTitle
    || currentDraft.scope !== EMPTY_DISCOVERY_DRAFT.scope
  ) {
    currentDraft = EMPTY_DISCOVERY_DRAFT
    for (const listener of draftListeners) listener()
  }
}
