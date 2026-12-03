import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { DatabaseBackup, FolderOpen } from "lucide-react"
import { toast } from "sonner"
import { CoverCard } from "@/components/CoverCard"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { api, ApiError, type RefusedLibrary } from "@/lib/api"
import { toastFailure } from "@/lib/failure-toast"
import { useT } from "@/lib/i18n"
import { queryKeys } from "@/lib/query-client"

export function StartupFailure({ reason }: { reason: string }) {
  const t = useT()
  const recovery = useQuery({ queryKey: queryKeys.recovery, queryFn: api.recovery.status })
  const library = recovery.data?.library

  return (
    <CoverCard title={t("startupFailure.title")} description={<span className="break-words select-text">{reason}</span>}>
      {library ? <LibraryRecovery library={library} /> : null}
    </CoverCard>
  )
}

function LibraryRecovery({ library }: { library: RefusedLibrary }) {
  const t = useT()
  const client = useQueryClient()
  const recreate = useMutation({
    mutationFn: api.recovery.recreateLibrary,
    onSuccess: ({ backup }) => {
      toast.success(t("startupFailure.movedToast", { backup }))
      void client.resetQueries()
    },
    onError: (error: Error) => {
      toastFailure(error)
      if (error instanceof ApiError && error.startupFailed) void client.resetQueries()
    },
  })
  const openFolder = useMutation({
    mutationFn: api.recovery.openDataFolder,
    onError: (error: Error) => toastFailure(error),
  })

  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive" className="h-11 sm:flex-1" disabled={recreate.isPending}>
            <DatabaseBackup />
            {recreate.isPending ? t("startupFailure.recreating") : t("startupFailure.recreateLibrary")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("startupFailure.dialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-3">
                <p>{t("startupFailure.dialogIntro")}</p>
                {library.refusal === "newerSchema" ? (
                  <p>{t("startupFailure.dialogNewerSchema")}</p>
                ) : null}
                <div>
                  <p>{t("startupFailure.dialogLoseHeading")}</p>
                  <ul className="mt-1 list-disc pl-5">
                    <li>{t("startupFailure.dialogLoseSignIn")}</li>
                    <li>{t("startupFailure.dialogLoseCatalog")}</li>
                    <li>{t("startupFailure.dialogLoseCaches")}</li>
                  </ul>
                </div>
                <p>{t("startupFailure.dialogKeep")}</p>
                <p className="break-words select-text">
                  {t("startupFailure.dialogBackupNote", {
                    backupName: library.backupName,
                    folder: library.folder,
                  })}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => recreate.mutate()}>
              {t("startupFailure.recreateLibrary")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Button
        variant="outline"
        className="h-11 sm:flex-1"
        disabled={openFolder.isPending}
        onClick={() => openFolder.mutate()}
      >
        <FolderOpen />
        {t("startupFailure.openDataFolder")}
      </Button>
    </div>
  )
}
