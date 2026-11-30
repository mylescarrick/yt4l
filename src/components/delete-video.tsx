import { useState } from "react"
import { LoaderCircle, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import type { LibraryVideo } from "@/library"
import { api } from "@/lib/api"

export function DeleteVideo({
  video,
  onClose,
  onDeleted,
}: {
  video: LibraryVideo
  onClose: () => void
  onDeleted: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  async function remove() {
    setPending(true)
    setError("")
    try {
      await api(`/api/videos/${video.id}`, { method: "DELETE" })
      onDeleted()
    } catch (error) {
      setError(
        error instanceof TypeError
          ? "Couldn’t reach the server. Check your connection and try again."
          : (error as Error).message,
      )
      setPending(false)
    }
  }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this saved copy?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the saved video for everyone and stops its playback link working. Other
            saved copies are not affected. You can prepare this source again later.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <p className="break-words">{video.title}</p>
          <p className="font-mono text-xs text-muted-foreground">
            {(video.size / 1024 / 1024).toFixed(1)} MiB · Copy {video.id.slice(0, 8)}
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending} autoFocus>
            Cancel
          </AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={() => void remove()}>
            {pending ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : (
              <Trash2 data-icon="inline-start" />
            )}
            {pending ? "Deleting…" : "Delete saved copy"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
