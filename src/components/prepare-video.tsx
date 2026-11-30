import { useState, type FormEvent } from "react"
import { LoaderCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { api } from "@/lib/api"
import type { Preparation } from "@/library"

export function PrepareVideo({
  open,
  onOpenChange,
  onSubmitted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmitted: (preparation: Preparation) => void
}) {
  const [url, setUrl] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError("")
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
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg p-6">
        <DialogHeader>
          <DialogTitle className="text-2xl tracking-tight">Prepare a video</DialogTitle>
          <DialogDescription className="leading-relaxed">
            Save a private copy for your next lesson. Playback here never loads YouTube or Vimeo.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-5 mt-3">
          <div className="space-y-2">
            <label htmlFor="video-url" className="text-sm text-muted-foreground">
              <span className="keep-case">YouTube</span> or <span className="keep-case">Vimeo</span>{" "}
              video link
            </label>
            <Input
              id="video-url"
              type="url"
              placeholder="https://www.youtube.com/watch?v=…"
              required
              autoComplete="off"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              disabled={pending}
              className="h-11"
            />
          </div>
          <p className="text-xs leading-6 text-muted-foreground">
            One video · up to 30 minutes · 720p · 500 MiB maximum.
            <br />
            No playlists, live streams or restricted videos.
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={pending} className="prepare-action h-11 w-full">
            {pending && <LoaderCircle className="animate-spin" />}{" "}
            {pending ? "Submitting…" : "Prepare video"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
