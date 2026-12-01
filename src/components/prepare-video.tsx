import { useState, type FormEvent } from "react"
import { LoaderCircle, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { api, ApiError } from "@/lib/api"
import type { Preparation } from "@/library"

export function PrepareVideo({
  open,
  limit,
  onOpenChange,
  onSubmitted,
}: {
  open: boolean
  // How many preparations one staff member may run at once.
  limit: number
  onOpenChange: (open: boolean) => void
  onSubmitted: (preparation: Preparation) => void
}) {
  const [url, setUrl] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  // HTTP 429: a preparation limit refused the job, which isn't a problem with the link.
  const [limited, setLimited] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError("")
    setLimited(false)
    try {
      const preparation = await api<Preparation>("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      })
      setUrl("")
      onSubmitted(preparation)
      onOpenChange(false)
    } catch (error) {
      setError((error as Error).message)
      setLimited(error instanceof ApiError && error.status === 429)
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Prepare a video</DialogTitle>
          <DialogDescription>
            Save a private copy for your next lesson. Playback here never loads YouTube or Vimeo.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="video-url">YouTube or Vimeo video link</Label>
            <Input
              id="video-url"
              type="url"
              placeholder="https://www.youtube.com/watch?v=…"
              required
              autoComplete="off"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              disabled={pending}
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">
              One video · up to 30 minutes · 720p · 500 MiB maximum. No playlists, live streams or
              restricted videos. You can prepare up to {limit} at once.
            </p>
          </div>
          {error &&
            (limited ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm"
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                <p>
                  <span className="font-medium">Preparation limit reached.</span> {error}
                </p>
              </div>
            ) : (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ))}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <LoaderCircle data-icon="inline-start" className="animate-spin" />}
              {pending ? "Submitting…" : "Prepare video"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
