import { QueryClientProvider } from "@tanstack/react-query"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { createBrowserRouter, RouterProvider } from "react-router-dom"
import App from "./App"
import { NavigationHistory } from "./components/NavigationHistory"
import "./app.css"
import { Toaster } from "./components/ui/sonner"
import { installAppSurfaceGuard } from "./lib/app-surface"
import { I18nProvider, primeLocaleOverride } from "./lib/i18n"
import { listenForLibrariesChangedBeforeBridge } from "./lib/library-events"
import { listenForOpenSettingsBeforeBridge } from "./lib/shell-navigation"
import { primeStartupQueries } from "./lib/startup-queries"
import { createQueryClient } from "./lib/query-client"
import { createAppRoutes } from "./router"

installAppSurfaceGuard()
const router = createBrowserRouter(createAppRoutes(<NavigationHistory><App /></NavigationHistory>))
const queryClient = createQueryClient()
listenForLibrariesChangedBeforeBridge()
listenForOpenSettingsBeforeBridge()
const root = document.getElementById("root")
if (!root) throw new Error("index.html has no #root element")
void Promise.allSettled([
  primeStartupQueries(queryClient, window.location.pathname),
  primeLocaleOverride(queryClient),
]).finally(() => {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <RouterProvider router={router} />
          <Toaster position="bottom-right" />
        </I18nProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
})
