import { useState } from "react"
import { LoaderCircle, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg p-7" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle className="text-2xl">Delete this saved copy?</DialogTitle>
          <DialogDescription>
            This removes the saved video for everyone and stops its playback link working. Other
            saved copies are not affected. You can prepare this source again later.
          </DialogDescription>
        </DialogHeader>
        <p className="font-medium break-words">{video.title}</p>
        <p className="text-xs text-muted-foreground">
          {(video.size / 1024 / 1024).toFixed(1)} MiB · Copy {video.id.slice(0, 8)}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={pending} onClick={onClose} autoFocus>
            Cancel
          </Button>
          <Button variant="destructive" disabled={pending} onClick={() => void remove()}>
            {pending ? <LoaderCircle className="animate-spin" /> : <Trash2 />}
            {pending ? "Deleting…" : "Delete saved copy"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
