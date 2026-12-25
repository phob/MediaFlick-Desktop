import { QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { describe, expect, test } from "vitest"
import type { ItemGridProps } from "../src/components/ItemGrid"
import type { CastCreditsInput } from "../src/components/seerr/use-cast-credits"
import { queryKeys } from "../src/lib/query-client"
import { seedSignedInLibraries } from "./support/fixtures"
import { testQueryClient } from "./test-query-client"

import Library from "../src/routes/Library"

function QueryProbeGrid({ source }: ItemGridProps) {
  return <output data-library-query>{JSON.stringify(source.scope === "titles" ? source.query : null)}</output>
}

function CastDiscoverProbe({ jellyfinId, tmdbId, resolving }: CastCreditsInput) {
  return (
    <output data-cast-discover>
      {JSON.stringify({ jellyfinId, tmdbId, resolving })}
    </output>
  )
}

function NavigationProbe() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <output data-location>{location.pathname + location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>Back</button>
      <button type="button" onClick={() => navigate(1)}>Forward</button>
    </>
  )
}

function routeQuery() {
  return JSON.parse(document.querySelector("[data-library-query]")?.textContent ?? "{}")
}

function location() {
  return document.querySelector("[data-location]")?.textContent ?? ""
}

function Providers({ children }: { children: ReactNode }) {
  const client = testQueryClient()
  seedSignedInLibraries(client)
  client.setQueryData(queryKeys.genres, { genres: [] })
  client.setQueryData(queryKeys.personResolution("jf-keanu", null, "Keanu Reeves"), {
    person: {
      jellyfinId: "jf-keanu",
      tmdbId: 6384,
      name: "Keanu Reeves",
      imageTag: null,
    },
    candidates: [],
    ambiguous: false,
  })
  client.setQueryData(queryKeys.personResolution("jf-keanu", 6384, "Keanu Reeves"), {
    person: {
      jellyfinId: "jf-keanu",
      tmdbId: 6384,
      name: "Keanu Reeves",
      imageTag: null,
    },
    candidates: [],
    ambiguous: false,
  })
  client.setQueryData(queryKeys.personResolution("", 26085, "Richard Dean Anderson"), {
    person: null,
    candidates: [],
    ambiguous: false,
  })
  client.setQueryData(queryKeys.personResolution("", null, "Alex Smith"), {
    person: null,
    candidates: [
      { jellyfinId: "jf-alex-1", tmdbId: 101, name: "Alex Smith", imageTag: null },
      { jellyfinId: "jf-alex-2", tmdbId: 102, name: "Alex Smith", imageTag: null },
    ],
    ambiguous: true,
  })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function renderLibrary(entry: string) {
  render(
    <Providers>
      <MemoryRouter initialEntries={[entry]}>
        <Library components={{ ItemGrid: QueryProbeGrid, CastDiscover: CastDiscoverProbe }} />
      </MemoryRouter>
    </Providers>,
  )
}

describe("person-mode Search route", () => {
  test("deep links restore exact-person server filtering while back/forward preserves normal search", async () => {
    render(
      <Providers>
        <MemoryRouter
          initialEntries={[
            "/library?search=Matrix&sort=rating",
            "/library?mode=person&personId=jf-keanu&personName=Keanu+Reeves",
          ]}
          initialIndex={1}
        >
          <Routes>
            <Route
              path="/library"
              element={<Library components={{ ItemGrid: QueryProbeGrid, CastDiscover: CastDiscoverProbe }} />}
            />
          </Routes>
          <NavigationProbe />
        </MemoryRouter>
      </Providers>,
    )

    expect(routeQuery()).toEqual({ personId: "jf-keanu" })
    await waitFor(() => expect(location()).toContain("tmdbPersonId=6384"))
    expect(JSON.parse(document.querySelector("[data-cast-discover]")?.textContent ?? "{}")).toMatchObject({
      jellyfinId: "jf-keanu",
      tmdbId: 6384,
    })

    fireEvent.click(screen.getByRole("button", { name: "Back" }))
    await waitFor(() => expect(location()).toContain("search=Matrix"))
    expect(routeQuery()).toMatchObject({ search: "Matrix", sort: "rating" })

    fireEvent.click(screen.getByRole("button", { name: "Forward" }))
    await waitFor(() => expect(routeQuery()).toEqual({ personId: "jf-keanu" }))
  })

  test("a person the server does not have reads Nothing found and keeps Discover", () => {
    renderLibrary("/library?mode=person&tmdbPersonId=26085&personName=Richard+Dean+Anderson")

    expect(screen.getByText("Nothing found")).toBeTruthy()
    expect(screen.queryByText(/could not tell/)).toBeNull()
    expect(document.querySelector("[data-cast-discover]")).toBeTruthy()
  })

  test("several people with the same name still offer the picker", () => {
    renderLibrary("/library?mode=person&personName=Alex+Smith")

    expect(screen.getByText("Several people have this name. Choose one:")).toBeTruthy()
    expect(screen.getAllByRole("listitem")).toHaveLength(2)
    expect(screen.queryByText("Nothing found")).toBeNull()
  })
})
