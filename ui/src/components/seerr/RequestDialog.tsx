import { useState } from "react"
import { SeerrStatusBadge } from "@/components/seerr/SeerrStatusBadge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import type { SeerrCapability, SeerrResult, SeerrSeason } from "@/lib/api"
import { useCompanionCapabilities } from "@/lib/companion"
import { useI18n, type Translator } from "@/lib/i18n"
import {
  useSeerrMedia,
  useSeerrRequest,
  useSeerrRequestOptions,
  useSeerrStatus,
} from "@/lib/seerr-queries"
import { seerrSeriesContinues } from "@/lib/series-status"

function isRequestable(season: SeerrSeason, is4k: boolean) {
  return season[is4k ? "status4k" : "status"] === "unknown"
}

function seasonLabel(season: SeerrSeason, i18n: Translator) {
  const name = season.name?.trim()
  const defaultName = i18n.t("living.seasonNumber", { number: season.seasonNumber })
  const label =
    name && name !== `Season ${season.seasonNumber}` ? name : defaultName
  return season.episodeCount
    ? i18n.t("seerr.request.seasonEpisodes", {
        label,
        episodes: i18n.tPlural("detail.episodeCount", season.episodeCount),
      })
    : label
}

function SeasonPicker({
  seasons,
  selected,
  is4k,
  onToggle,
}: {
  seasons: SeerrSeason[]
  selected: Set<number>
  is4k: boolean
  onToggle: (seasonNumber: number) => void
}) {
  const i18n = useI18n()
  return (
    <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-md border p-2">
      {seasons.map((season) => (
        <Label
          key={season.seasonNumber}
          className="flex items-center justify-between gap-3 rounded-sm px-2 py-1.5 font-normal hover:bg-accent has-[button:disabled]:opacity-60"
        >
          <span className="flex items-center gap-2">
            <Checkbox
              checked={selected.has(season.seasonNumber)}
              disabled={!isRequestable(season, is4k)}
              onCheckedChange={() => onToggle(season.seasonNumber)}
            />
            <span className="text-sm">{seasonLabel(season, i18n)}</span>
          </span>
          <SeerrStatusBadge
            status={season[is4k ? "status4k" : "status"]}
            activity={season[is4k ? "activity4k" : "activity"]}
          />
        </Label>
      ))}
    </div>
  )
}

export function RequestDialog({
  result,
  onClose,
  initialSeasons,
}: {
  result: SeerrResult
  onClose: () => void
  initialSeasons?: readonly number[]
}) {
  const { t } = useI18n()
  const status = useSeerrStatus()
  const isSeries = result.mediaType === "tv"
  const detail = useSeerrMedia(result.mediaType, result.tmdbId, isSeries)
  const request = useSeerrRequest()
  const companion = useCompanionCapabilities()
  const [is4k, setIs4k] = useState(false)
  const [chosen, setChosen] = useState<Set<number> | null>(initialSeasons ? new Set(initialSeasons) : null)
  const [futureChoice, setFutureChoice] = useState<boolean | null>(null)
  const [qualityChoice, setQualityChoice] = useState<string | null>(null)

  const capability: SeerrCapability | undefined = status.data?.capabilities?.[result.mediaType]
  const capability4k: SeerrCapability | undefined =
    status.data?.capabilities?.[isSeries ? "tv4k" : "movie4k"]
  const selectedCapability = is4k ? capability4k : capability
  const permitted = Boolean(selectedCapability?.request)
  const advancedRequest = Boolean(status.data?.capabilities?.advancedRequest)
  const requestOptions = useSeerrRequestOptions(
    result.mediaType,
    is4k,
    advancedRequest && permitted,
  )
  const partialRequests = status.data?.instance.partialRequestsEnabled ?? false

  const seasons = detail.data?.seasons ?? []
  const requestable = seasons.filter((season) => isRequestable(season, is4k))
  const selected = chosen ?? new Set(requestable.map((season) => season.seasonNumber))
  const newest = seasons.at(-1)
  const newestLeftOut =
    partialRequests &&
    newest !== undefined &&
    isRequestable(newest, is4k) &&
    !selected.has(newest.seasonNumber)
  const futureSeasons = futureChoice ?? !newestLeftOut

  const quota = is4k ? null : status.data?.quota?.[result.mediaType]
  const overQuota = Boolean(quota?.restricted)
  const mediaStatus = is4k ? result.status4k : result.status
  const nothingLeft = isSeries
    ? detail.isSuccess && requestable.length === 0
    : mediaStatus !== "unknown"
  const qualityLoading = advancedRequest && permitted && requestOptions.isPending
  const canSubmit =
    permitted &&
    !overQuota &&
    !nothingLeft &&
    !qualityLoading &&
    (!isSeries || !partialRequests || selected.size > 0)
  const qualityChoices =
    requestOptions.data?.destinations.flatMap((destination) =>
      destination.profiles.map((profile) => ({
        value: `${destination.id}:${profile.id}`,
        destination,
        profile,
      })),
    ) ?? []
  const defaultQuality =
    qualityChoices.find(
      (choice) => choice.destination.isDefault && choice.profile.isDefault,
    ) ??
    qualityChoices.find((choice) => choice.destination.isDefault) ??
    qualityChoices.find((choice) => choice.profile.isDefault) ??
    qualityChoices[0]
  const qualityValue = qualityChoices.some((choice) => choice.value === qualityChoice)
    ? qualityChoice!
    : defaultQuality?.value
  const selectedQuality = qualityChoices.find((choice) => choice.value === qualityValue)
  const offersFutureSeasons =
    isSeries &&
    !is4k &&
    !nothingLeft &&
    companion.has("seerr-future-seasons-v1") &&
    Boolean(capability?.autoApprove) &&
    seerrSeriesContinues(detail.data?.productionStatus) &&
    (selectedQuality?.destination.isDefault ?? true)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {result.year
              ? t("seerr.request.titleWithYear", { title: result.title, year: result.year })
              : t("seerr.request.title", { title: result.title })}
          </DialogTitle>
          <DialogDescription>
            {selectedCapability?.autoApprove
              ? t("seerr.request.autoApproveDescription")
              : t("seerr.request.manualApproveDescription")}
          </DialogDescription>
        </DialogHeader>

        {isSeries && detail.isPending && <Skeleton className="h-24" />}
        {isSeries && detail.error && (
          <p className="text-sm text-destructive">{detail.error.message}</p>
        )}
        {isSeries && detail.isSuccess && partialRequests && requestable.length > 0 && (
          <SeasonPicker
            seasons={seasons}
            selected={selected}
            is4k={is4k}
            onToggle={(seasonNumber) =>
              setChosen(() => {
                const next = new Set(selected)
                if (!next.delete(seasonNumber)) next.add(seasonNumber)
                return next
              })
            }
          />
        )}
        {offersFutureSeasons && (
          <Label className="font-normal">
            <Checkbox
              checked={futureSeasons}
              onCheckedChange={(checked) => setFutureChoice(checked === true)}
            />
            {t("seerr.request.futureSeasons")}
          </Label>
        )}
        {nothingLeft && (
          <p className="text-sm text-muted-foreground">
            {t("seerr.request.versionPresent")}
          </p>
        )}

        {capability4k?.request && (
          <Label className="font-normal">
            <Checkbox
              checked={is4k}
              onCheckedChange={(checked) => {
                setIs4k(checked === true)
                setChosen(null)
                setQualityChoice(null)
              }}
            />
            {t("seerr.request.in4k")}
          </Label>
        )}

        {advancedRequest && qualityChoices.length > 0 && (
          <div className="space-y-2">
            <Label>{t("seerr.request.downloadQuality")}</Label>
            <Select value={qualityValue} onValueChange={setQualityChoice}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder={t("seerr.request.defaultProfilePlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {requestOptions.data?.destinations.map((destination) => (
                  <SelectGroup key={destination.id}>
                    <SelectLabel>
                      {destination.isDefault
                        ? t("seerr.request.defaultDestinationSuffix", { name: destination.name })
                        : destination.name}
                    </SelectLabel>
                    {destination.profiles.map((profile) => (
                      <SelectItem
                        key={`${destination.id}:${profile.id}`}
                        value={`${destination.id}:${profile.id}`}
                      >
                        {profile.isDefault
                          ? t("seerr.request.defaultProfileSuffix", { name: profile.name })
                          : profile.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {qualityLoading && <Skeleton className="h-16" />}
        {advancedRequest && requestOptions.error && (
          <p className="text-xs text-muted-foreground">
            {t("seerr.request.profilesLoadFailed")}
          </p>
        )}

        {quota?.limit != null && (
          <p className="text-xs text-muted-foreground">
            {quota.days
              ? t("seerr.request.quotaLeftDays", {
                  remaining: quota.remaining ?? 0,
                  limit: quota.limit,
                  days: quota.days,
                })
              : t("seerr.request.quotaLeft", {
                  remaining: quota.remaining ?? 0,
                  limit: quota.limit,
                })}
          </p>
        )}
        {overQuota && (
          <p className="text-sm text-destructive">{t("seerr.request.overQuota")}</p>
        )}
        {!permitted && (
          <p className="text-sm text-destructive">
            {t("seerr.request.notPermitted")}
          </p>
        )}

        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!canSubmit || request.isPending}
            onClick={() =>
              request.mutate(
                {
                  mediaType: result.mediaType,
                  tmdbId: result.tmdbId,
                  seasons:
                    isSeries && partialRequests ? [...selected].sort((a, b) => a - b) : undefined,
                  futureSeasons: offersFutureSeasons ? futureSeasons : undefined,
                  is4k,
                  serverId: selectedQuality?.destination.id,
                  profileId: selectedQuality?.profile.id,
                },
                { onSuccess: onClose },
              )
            }
          >
            {request.isPending ? t("seerr.request.submitting") : t("seerr.request.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
