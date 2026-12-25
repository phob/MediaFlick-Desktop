import { act, render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { Toaster } from "@/components/ui/sonner"
import type * as Wire from "@/lib/api/wire.gen.ts"
import { usePlaybackEventsBridge } from "@/lib/playback-events"
import { testQueryClient } from "./test-query-client"
import { TestProviders } from "./test-utils"

function BridgeHost() {
  usePlaybackEventsBridge()
  return <Toaster />
}

it("a failure code this build does not know shows the general message with the player's detail", async () => {
  render(<TestProviders client={testQueryClient()}><BridgeHost /></TestProviders>)
  const failure = JSON.parse('{"code":"from_a_newer_build","detail":"unrecognized file format"}') as Wire.PlaybackFailure

  act(() => window.__mediaFlickDesktopPlaybackFailed?.(failure))

  expect(await screen.findByText("Playback failed")).toBeTruthy()
  expect(screen.getByText("unrecognized file format")).toBeTruthy()
})
