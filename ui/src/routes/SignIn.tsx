import { Check, Copy, Settings2 } from "lucide-react"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import appIcon from "../../../distribution/app-icon.svg"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ApiError } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import {
  useLogin,
  useQuickConnectPoll,
  useQuickConnectStart,
  useServerInfo,
} from "@/lib/session-queries"
import { useSettings } from "@/lib/settings-queries"
import { looksLikeServerAddress } from "@/lib/server-address"
import { cn } from "@/lib/utils"

const PROBE_DEBOUNCE_MS = 400
const COPIED_FEEDBACK_MS = 2000

export default function SignIn() {
  const { t } = useI18n()
  const settings = useSettings()
  const login = useLogin()
  const [server, setServer] = useState<string | null>(null)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")

  const serverValue = server ?? settings.data?.serverUrl ?? ""
  const serverAddress = serverValue.trim()
  const addressComplete = looksLikeServerAddress(serverAddress)
  const [settled, setSettled] = useState("")
  const probeTarget = server === null
    ? settings.data?.serverUrl ?? ""
    : settled === serverAddress ? settled : ""
  const info = useServerInfo(probeTarget)
  const signInServer = info.data?.serverUrl ?? serverAddress
  const unencrypted = /^http:\/\/./i.test(signInServer)
  const schemeUnknown = !/^https?:\/\//i.test(serverAddress) && !info.data
  const choosingScheme = schemeUnknown && !info.error

  useEffect(() => {
    if (!addressComplete) return
    const timer = window.setTimeout(() => setSettled(serverAddress), PROBE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [addressComplete, serverAddress])

  const quickConnect = useQuickConnectStart()
  const [quickConnectError, setQuickConnectError] = useState<string | null>(null)
  const poll = useQuickConnectPoll(quickConnect.data, (error) => {
    setQuickConnectError(
      error instanceof ApiError && error.status === 404
        ? t("signIn.quickConnect.expired")
        : error.message,
    )
    quickConnect.reset()
  })

  const quickErrorMessage = quickConnect.error?.message ?? poll.error?.message ?? quickConnectError
  const quickConnectAvailable = Boolean(serverAddress && info.data?.quickConnect)
  const tooOld = info.data?.tooOld
  let quickConnectHelp = t("signIn.quickConnect.enterServerFirst")
  if (serverAddress && (probeTarget || addressComplete)) {
    if (!probeTarget || info.isPending) {
      quickConnectHelp = t("signIn.quickConnect.checking")
    } else if (info.error) {
      quickConnectHelp = info.error.message
    } else if (tooOld) {
      quickConnectHelp = t("signIn.quickConnect.serverUpdateRequired")
    } else if (!info.data?.quickConnect) {
      quickConnectHelp = t("signIn.quickConnect.disabled")
    } else {
      quickConnectHelp = t("signIn.quickConnect.approveHelp")
    }
  }

  return (
    <div className="signin-page relative grid h-full place-items-center overflow-x-hidden overflow-y-auto p-6">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_18%_18%,rgba(229,9,20,0.16),transparent_32rem),radial-gradient(circle_at_85%_80%,rgba(255,255,255,0.05),transparent_30rem)]" />
      <div className="relative z-10 flex w-full max-w-md flex-col gap-7">
        <img
          src={appIcon}
          alt="MediaFlick"
          className="mx-auto size-28 drop-shadow-[0_1.25rem_2rem_rgb(0_0_0/45%)]"
        />

      <Card className="cinematic-panel w-full gap-5 rounded-2xl py-7">
        <CardHeader className="gap-2">
          <CardTitle className="text-xl">{t("signIn.submit")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (schemeUnknown) {
                void info.refetch()
                return
              }
              login.mutate({ server: signInServer, username, password }, {
                onError: () => {
                  if (info.error) void info.refetch()
                },
              })
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="server">{t("signIn.serverLabel")}</Label>
              <Input
                id="server"
                value={serverValue}
                onChange={(event) => {
                  setServer(event.target.value)
                  if (event.target.value.trim() === serverAddress) return
                  setQuickConnectError(null)
                  quickConnect.reset()
                }}
                onBlur={() => setSettled(serverAddress)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") setSettled(serverAddress)
                }}
                placeholder={t("signIn.serverPlaceholder")}
                autoComplete="url"
                className="h-11 border-edge bg-field"
              />
              {unencrypted && (
                <p role="status" className="text-sm text-warning">{t("signIn.unencrypted")}</p>
              )}
              {tooOld && (
                <p role="alert" className="text-sm text-destructive">
                  {t("signIn.serverTooOld", { version: tooOld.version, minimum: tooOld.minimum })}
                </p>
              )}
            </div>
            <div className="flex flex-col gap-3 border-b border-white/8 pb-4">
              <p id="quick-connect-help" className={cn("text-sm", info.error ? "text-destructive" : "text-muted-foreground")} role="status">
                {quickConnectHelp}
              </p>
              {quickConnect.data ? (
                <div className="flex flex-col items-center gap-1">
                  <p className="text-sm text-muted-foreground">{t("signIn.quickConnect.instructions")}</p>
                  <div className="relative">
                    <p className="text-2xl font-medium tracking-[0.3em]">{quickConnect.data.code}</p>
                    <CopyCodeButton code={quickConnect.data.code} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {poll.data?.authenticated ? t("signIn.quickConnect.approved") : t("signIn.quickConnect.waiting")}
                  </p>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  aria-describedby="quick-connect-help"
                  disabled={quickConnect.isPending || !quickConnectAvailable}
                  onClick={() => {
                    setQuickConnectError(null)
                    quickConnect.mutate(signInServer)
                  }}
                >
                  {quickConnect.isPending ? t("signIn.quickConnect.starting") : t("signIn.quickConnect.button")}
                </Button>
              )}
              {quickErrorMessage && <p className="text-sm text-destructive">{quickErrorMessage}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="username">{t("signIn.usernameLabel")}</Label>
              <Input
                id="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="username"
                className="h-11 border-edge bg-field"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">{t("signIn.passwordLabel")}</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                className="h-11 border-edge bg-field"
              />
            </div>
            {login.error && <p className="text-sm text-destructive">{login.error.message}</p>}
            <Button type="submit" size="lg" disabled={login.isPending || !serverAddress || choosingScheme || Boolean(tooOld)}>
              {login.isPending ? t("signIn.signingIn") : t("signIn.submit")}
            </Button>
          </form>

          {info.data && (
            <p className="text-center text-xs text-muted-foreground">
              {[info.data.serverName ?? t("signIn.serverNameFallback"), info.data.version].filter(Boolean).join(" · ")}
            </p>
          )}
        </CardContent>
      </Card>
      <Button asChild variant="link" className="mx-auto text-muted-foreground hover:text-foreground">
        <Link to="/settings/playback">
          <Settings2 />
          {t("signIn.settingsLink")}
        </Link>
      </Button>
      </div>
    </div>
  )
}

function CopyCodeButton({ code }: { code: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    return () => window.clearTimeout(timer)
  }, [copied])

  const Icon = copied ? Check : Copy
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={copied ? t("signIn.copied") : t("signIn.copyCode")}
      className="absolute top-1/2 left-full ml-1 -translate-y-1/2 text-muted-foreground hover:text-foreground"
      onClick={() => {
        navigator.clipboard.writeText(code).then(
          () => setCopied(true),
          () => toast.error(t("signIn.copyFailed")),
        )
      }}
    >
      <Icon />
    </Button>
  )
}
