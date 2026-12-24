import { useQuery } from "@tanstack/react-query"
import { Check, ChevronsUpDown } from "lucide-react"
import { useState } from "react"
import { api, type SeerrCompany } from "@/lib/api"
import { useI18n } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import { cn } from "@/lib/utils"
import { useLiveSearch } from "@/hooks/use-live-search"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export function StudioCombobox({ value, onValueChange }: {
  value: SeerrCompany | undefined
  onValueChange: (studio: SeerrCompany) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState("")
  const [search, setSearch] = useLiveSearch(term, setTerm)
  const settled = search.trim() === term
  const results = useQuery({
    queryKey: queryKeys.seerrCompanies(term),
    queryFn: ({ signal }) => api.seerr.companies(term, signal),
    enabled: open && settled && term.length >= 2,
    staleTime: 10 * 60_000,
    retry: false,
  })
  const page = settled ? results.data : undefined
  const message = search.trim().length < 2 ? t("publicList.typeMore")
    : !settled || results.isFetching ? t("publicList.searching")
    : results.error ? t("seerr.studio.error")
    : t("libraryFilters.facet.studio.empty")
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-label={t("seerr.studio.filterAria")}
          aria-expanded={open}
          aria-haspopup="listbox"
          className="h-10 w-52 justify-between border-edge bg-field font-normal"
        >
          <span className="truncate">{value?.name ?? t("libraryFilters.facet.studio.any")}</span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] p-0">
        <Command shouldFilter={false} label={t("libraryFilters.facet.studio.search")}>
          <CommandInput aria-label={t("libraryFilters.facet.studio.search")} placeholder={t("libraryFilters.facet.studio.search")} value={search} onValueChange={setSearch} />
          <CommandList label={t("libraryFilters.facet.studio.listLabel")} aria-busy={results.isFetching}>
            <CommandEmpty>{message}</CommandEmpty>
            {page && (
              <CommandGroup>
                {page.results.map((studio) => (
                  <CommandItem
                    key={studio.id}
                    value={String(studio.id)}
                    onSelect={() => {
                      onValueChange(studio)
                      setOpen(false)
                    }}
                  >
                    <Check aria-hidden className={cn("size-4", value?.id === studio.id ? "opacity-100" : "opacity-0")} />
                    <span className="min-w-0 break-words">{studio.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
          {results.error && settled && (
            <Button type="button" variant="ghost" disabled={results.isFetching} onClick={() => void results.refetch()}>
              {t("common.tryAgain")}
            </Button>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  )
}
