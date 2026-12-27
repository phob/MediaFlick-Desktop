import { SearchX, Sparkles, X } from "lucide-react"
import { useState } from "react"
import { PageEmptyState, PageErrorState } from "@/components/PageHeader"
import { SeerrCard } from "@/components/seerr/SeerrCard"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { useAsk, useDismissTitle } from "@/lib/discovery-queries"
import { useI18n } from "@/lib/i18n"
import { useSeerrStatus } from "@/lib/seerr-queries"

const MAX_PROMPTS = 12

export function AskResults({ prompts, onPromptsChange, onClose }: {
  prompts: string[]
  onClose: () => void
  onPromptsChange: (prompts: string[]) => void
}) {
  const { t } = useI18n()
  const [change, setChange] = useState("")
  const answer = useAsk(prompts)
  const status = useSeerrStatus()
  const dismiss = useDismissTitle()

  let content
  if (answer.isPending) {
    content = (
      <>
        <p role="status" className="text-sm text-muted-foreground">{t("discover.ask.thinking")}</p>
        <div aria-hidden className="flex flex-wrap gap-[var(--card-gap)]">
          {Array.from({ length: 12 }, (_, index) => (
            <Skeleton key={index} className="h-poster-h w-poster-w shrink-0 rounded-lg" />
          ))}
        </div>
      </>
    )
  } else if (answer.error) {
    content = (
      <PageErrorState
        title={t("discover.ask.errorTitle")}
        description={answer.error.message}
        action={<Button variant="outline" onClick={() => void answer.refetch()}>{t("common.tryAgain")}</Button>}
      />
    )
  } else if (!answer.data.titles.length) {
    content = <PageEmptyState icon={<SearchX className="size-6" />} title={t("common.nothingFound")} />
  } else {
    content = (
      <div className="flex flex-wrap gap-x-[var(--card-gap)] gap-y-6">
        {answer.data.titles.map((title) => (
          <SeerrCard
            key={`${title.mediaType}-${title.tmdbId}`}
            result={title}
            note={title.reason}
            capabilities={status.data?.capabilities}
            onDismiss={dismiss}
          />
        ))}
      </div>
    )
  }

  return (
    <section className="flex flex-col gap-5" aria-labelledby="ask-results">
      <div className="flex flex-col gap-1">
        <div className="flex items-start gap-2">
          <h2 id="ask-results" className="section-title">{t("browse.resultsFor", { search: prompts[0] })}</h2>
          <Button variant="ghost" size="icon-sm" aria-label={t("common.close")} onClick={onClose}>
            <X />
          </Button>
        </div>
        {prompts.slice(1).map((prompt, index) => (
          <p key={index} className="text-sm text-muted-foreground">{prompt}</p>
        ))}
      </div>
      {prompts.length < MAX_PROMPTS ? (
        <form
          className="flex max-w-2xl gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const next = change.trim()
            if (!next || answer.isFetching) return
            onPromptsChange([...prompts, next])
            setChange("")
          }}
        >
          <Input
            value={change}
            onChange={(event) => setChange(event.target.value)}
            placeholder={t("discover.ask.changePlaceholder")}
            aria-label={t("discover.ask.changeAria")}
            maxLength={500}
            className="border-edge bg-field"
          />
          <Button type="submit" variant="secondary" disabled={!change.trim() || answer.isFetching}>
            <Sparkles /> {t("discover.ask.change")}
          </Button>
        </form>
      ) : null}
      {content}
    </section>
  )
}
