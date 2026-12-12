import { useLayoutEffect, useRef } from "react"
import { useLocation, useNavigationType } from "react-router-dom"

const positions = new Map<string, number>()
const scrolledElements = new WeakSet<HTMLElement>()

export function useScrollRestoration(element: HTMLElement | null, scope: string, ready = true) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const key = JSON.stringify([location.key, scope])
  const resetKey = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (!element) return
    const top = navigationType === "POP" ? positions.get(key) ?? 0 : 0
    if (top === 0) {
      if (resetKey.current !== key) {
        resetKey.current = key
        if (scrolledElements.has(element)) {
          element.scrollTo({ top: 0, behavior: "instant" })
          scrolledElements.delete(element)
        }
      }
      const save = () => {
        const current = element.scrollTop
        if (current > 0) scrolledElements.add(element)
        else scrolledElements.delete(element)
        positions.set(key, current)
      }
      element.addEventListener("scroll", save, { passive: true })
      return () => {
        element.removeEventListener("scroll", save)
      }
    }
    if (!ready) return

    let restoring = true
    const targetFits = () => top <= Math.max(0, element.scrollHeight - element.clientHeight) + 1
    const restore = () => {
      if (!targetFits()) return
      scrolledElements.add(element)
      element.scrollTo({ top, behavior: "instant" })
      restoring = Math.abs(element.scrollTop - top) > 1
    }
    if (!targetFits()) {
      element.scrollTo({ top: 0, behavior: "instant" })
    }
    restore()
    const retry = () => {
      if (!restoring) return
      restore()
      if (!restoring) {
        resize.disconnect()
        mutations.disconnect()
      }
    }
    const resize = new ResizeObserver(retry)
    const observeContent = () => {
      if (!restoring) return
      resize.disconnect()
      resize.observe(element)
      for (const child of element.children) resize.observe(child)
      retry()
    }
    const mutations = new MutationObserver(observeContent)
    if (restoring) {
      mutations.observe(element, { childList: true, subtree: true, attributes: true })
      observeContent()
    }
    const save = () => {
      if (restoring) return
      const current = element.scrollTop
      if (current > 0) scrolledElements.add(element)
      else scrolledElements.delete(element)
      positions.set(key, current)
    }
    const takeOver = () => {
      restoring = false
      resize.disconnect()
      mutations.disconnect()
    }
    element.addEventListener("scroll", save, { passive: true })
    element.addEventListener("wheel", takeOver, { passive: true })
    element.addEventListener("pointerdown", takeOver)
    element.addEventListener("keydown", takeOver)
    return () => {
      mutations.disconnect()
      resize.disconnect()
      element.removeEventListener("scroll", save)
      element.removeEventListener("wheel", takeOver)
      element.removeEventListener("pointerdown", takeOver)
      element.removeEventListener("keydown", takeOver)
    }
  }, [element, key, navigationType, ready])
}
