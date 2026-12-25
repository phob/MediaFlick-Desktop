import { useQuery } from "@tanstack/react-query"
import { Check, ChevronsUpDown } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useLiveSearch } from "@/hooks/use-live-search"
import { api, type PublicCollectionList } from "@/lib/api"
import { useT } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"
import { cn } from "@/lib/utils"

export default function PublicListCombobox({ account, value, disabled, onValueChange }: {
  account: string
  value: string
  disabled: boolean
  onValueChange: (value: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [term, setTerm] = useState("")
  const [search, setSearch] = useLiveSearch(term, setTerm)
  const [selected, setSelected] = useState<PublicCollectionList | null>(null)
  const settled = search.trim() === term
  const results = useQuery({
    queryKey: queryKeys.collectionPublicListSearch(account, term),
    queryFn: ({ signal }) => api.collections.searchPublicLists(term, signal),
    enabled: open && !disabled && settled && term.length >= 2,
    staleTime: 60_000,
  })
  const lists = settled ? results.data?.lists ?? [] : []
  const current = selected?.id === value ? selected : lists.find((list) => list.id === value)
  const message = search.trim().length < 2 ? t("publicList.typeMore")
    : !settled || results.isFetching ? t("publicList.searching")
    : results.error ? t("common.listFailed")
    : t("common.nothingFound")
  const formatListLabel = (list: PublicCollectionList) =>
    list.owner ? t("publicList.byOwner", { name: list.name, owner: list.owner }) : list.name
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="outline" role="combobox" aria-label={t("publicList.chooseAria")} aria-expanded={open} aria-haspopup="listbox" disabled={disabled} className="h-auto min-h-9 w-full justify-between whitespace-normal text-left">
        <span className="min-w-0 break-words">{current ? formatListLabel(current) : value ? t("publicList.valueLabel", { value }) : t("publicList.searchPlaceholder")}</span>
        <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] p-0">
      <Command shouldFilter={false} label={t("publicList.searchPlaceholder")}>
        <CommandInput aria-label={t("publicList.searchPlaceholder")} placeholder={t("publicList.searchPlaceholder")} value={search} onValueChange={setSearch} disabled={disabled} />
        <CommandList label={t("publicList.chooseAria")} aria-busy={results.isFetching}>
          <CommandEmpty>{message}</CommandEmpty>
          <CommandGroup>
            {lists.map((list) => {
              const label = formatListLabel(list)
              return <CommandItem key={list.id} value={list.id} aria-label={value === list.id ? t("publicList.selectedSuffix", { label }) : label} disabled={disabled} onSelect={() => {
                setSelected(list)
                onValueChange(list.id)
                setOpen(false)
              }}>
                <Check aria-hidden className={cn("size-4", value === list.id ? "opacity-100" : "opacity-0")} />
                <span className="min-w-0 break-words">{list.name}{list.owner && <span className="ml-2 text-muted-foreground"> {t("publicList.byOwnerSuffix", { owner: list.owner })}</span>}{value === list.id && <span className="sr-only"> {t("libraryFilters.facet.selectedSrOnly")}</span>}</span>
              </CommandItem>
            })}
          </CommandGroup>
        </CommandList>
        {results.error && settled && <Button type="button" variant="ghost" disabled={disabled || results.isFetching} onClick={() => void results.refetch()}>{t("common.tryAgain")}</Button>}
      </Command>
    </PopoverContent>
  </Popover>
}
