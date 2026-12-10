type IntersectionCallback = (isIntersecting: boolean) => void

interface ObserverBucket {
  ctor: typeof IntersectionObserver
  observer: IntersectionObserver
  callbacks: Map<Element, IntersectionCallback>
}

const buckets = new Map<string, ObserverBucket>()

function bucketFor(rootMargin: string): ObserverBucket | null {
  const ctor = globalThis.IntersectionObserver
  if (!ctor) return null
  const existing = buckets.get(rootMargin)
  if (existing && existing.ctor === ctor) return existing
  const callbacks = new Map<Element, IntersectionCallback>()
  const observer = new ctor(
    (entries) => {
      for (const entry of entries) {
        const notify = callbacks.get(entry.target)
        if (notify) notify(entry.isIntersecting)
      }
    },
    { rootMargin },
  )
  const bucket: ObserverBucket = { ctor, observer, callbacks }
  buckets.set(rootMargin, bucket)
  return bucket
}

export function isIntersectionObserverSupported() {
  return globalThis.IntersectionObserver !== undefined
}

export function observeIntersection(
  element: Element,
  rootMargin: string,
  callback: IntersectionCallback,
): (() => void) | null {
  const bucket = bucketFor(rootMargin)
  if (!bucket) return null
  bucket.callbacks.set(element, callback)
  bucket.observer.observe(element)
  return () => {
    bucket.callbacks.delete(element)
    bucket.observer.unobserve(element)
  }
}
