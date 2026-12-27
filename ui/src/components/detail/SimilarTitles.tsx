import { useQuery } from "@tanstack/react-query"
import { MoreLikeThis } from "@/components/discovery/MoreLikeThis"
import { api, type ItemDetail } from "@/lib/api"
import { isTitleKind, seerrMediaType } from "@/lib/kinds"
import { optionalIdQuery, queryKeys } from "@/lib/query-client"

export function SimilarTitles({ item }: { item: ItemDetail }) {
  const similar = useQuery({
    ...optionalIdQuery(item.id, queryKeys.similar(item.id), (id) => api.similar(id), isTitleKind(item.kind)),
    staleTime: 30 * 60_000,
    retry: false,
  })
  if (!isTitleKind(item.kind)) return null
  return (
    <MoreLikeThis
      key={item.id}
      mediaType={seerrMediaType(item.kind)}
      tmdbId={Number(item.providerIds.tmdb) || null}
      owned={similar.data?.items}
      titleName={item.name}
    />
  )
}
