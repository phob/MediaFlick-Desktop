import { fireEvent, render, waitFor } from "@testing-library/react"
import { useState } from "react"
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router-dom"
import { afterEach, describe, expect, test, vi } from "vitest"
import { useScrollRestoration } from "@/lib/scroll-restoration"

function ScrollShell() {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  useScrollRestoration(viewport, "route")
  return (
    <div ref={setViewport} data-testid="viewport">
      <Outlet />
    </div>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("scroll restoration", () => {
  test("skips forced layout reads on fresh top=0 mount and restores non-zero position on POP", async () => {
    let scrollHeightReads = 0
    let clientHeightReads = 0
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => {
      scrollHeightReads += 1
      return 2400
    })
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => {
      clientHeightReads += 1
      return 600
    })
    const scrollToSpy = vi.fn(function (this: HTMLElement, options: ScrollToOptions) {
      this.scrollTop = options.top ?? 0
    })
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: scrollToSpy,
    })

    const router = createMemoryRouter(
      [
        {
          element: <ScrollShell />,
          children: [
            { path: "/", element: <Link to="/detail">Open Detail</Link> },
            { path: "/detail", element: <div>Detail View</div> },
          ],
        },
      ],
      { initialEntries: [{ pathname: "/", key: "home-key" }] },
    )

    const view = render(<RouterProvider router={router} />)
    const viewport = view.getByTestId("viewport")

    expect(scrollHeightReads).toBe(0)
    expect(clientHeightReads).toBe(0)
    expect(scrollToSpy).not.toHaveBeenCalled()

    viewport.scrollTop = 720
    fireEvent.scroll(viewport)
    fireEvent.click(view.getByRole("link", { name: "Open Detail" }))
    await view.findByText("Detail View")
    expect(viewport.scrollTop).toBe(0)

    await router.navigate(-1)
    await view.findByRole("link", { name: "Open Detail" })
    await waitFor(() => expect(viewport.scrollTop).toBe(720))
    expect(scrollHeightReads).toBeGreaterThan(0)
  })
})
