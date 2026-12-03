import { DetailPeopleRail } from "@/components/detail/DetailPrimitives"
import { personImageUrl, type Person } from "@/lib/api"
import { castSearchPath } from "@/lib/cast-search"
import { castOf, crewOf } from "@/lib/credits"
import { useI18n } from "@/lib/i18n"

export function CastRow({ people }: { people: Person[] }) {
  const { t } = useI18n()
  const cast = castOf(people)
  const entries = cast.map((person, index) => {
    const name = person.name ?? t("detail.castMemberFallback")
    return {
      key: `${person.id ?? person.name}-${index}`,
      name,
      role: person.role,
      imageUrl: personImageUrl(person),
      to: castSearchPath({ jellyfinId: person.id, name }),
    }
  })
  return <DetailPeopleRail heading={t("detail.cast")} entries={entries} />
}

export function CrewRow({ people }: { people: Person[] }) {
  const { t } = useI18n()
  const entries = crewOf(people).map(({ person, jobs }, index) => {
    const name = person.name ?? t("detail.crewMemberFallback")
    return {
      key: `${person.id ?? person.name}-${index}`,
      name,
      role: jobs.join(", "),
      imageUrl: personImageUrl(person),
      to: castSearchPath({ jellyfinId: person.id, name }),
    }
  })
  return <DetailPeopleRail heading={t("detail.crew")} entries={entries} />
}
