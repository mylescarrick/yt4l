import { useEffect, useState } from "react"
import { Copy, Check, ShieldCheck } from "lucide-react"
import { MediaFullscreenButton } from "media-chrome/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Notice } from "@/components/dashboard"
import {
  VideoPlayer,
  VideoPlayerContent,
  VideoPlayerControlBar,
  VideoPlayerMuteButton,
  VideoPlayerPlayButton,
  VideoPlayerSeekBackwardButton,
  VideoPlayerTimeDisplay,
  VideoPlayerTimeRange,
} from "@/components/kibo-ui/video-player"
import type { LibraryVideo } from "@/library"
import { api } from "@/lib/api"

export function Playback({
  id,
  notice,
  onClose,
}: {
  id: string
  notice?: string
  onClose: () => void
}) {
  const [video, setVideo] = useState<LibraryVideo | null>(null)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const link = `${location.origin}/?video=${id}`
  useEffect(() => {
    const controller = new AbortController()
    api<LibraryVideo>(`/api/videos/${id}`, { signal: controller.signal })
      .then(setVideo)
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message)
      })
    return () => controller.abort()
  }, [id])
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setError("Couldn’t copy automatically. Select and copy the playback link below.")
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-4xl sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle className="leading-snug">{video?.title ?? "Classroom playback"}</DialogTitle>
          <DialogDescription>
            {video?.creator ?? (error ? "Video unavailable" : "Loading your private video…")}
          </DialogDescription>
        </DialogHeader>
        {notice && <Notice>{notice}</Notice>}
        {video ? (
          <VideoPlayer
            className="w-full overflow-hidden rounded-xl border bg-black"
            onError={() =>
              setError("Playback failed. Reload the page to check your session, then try again.")
            }
          >
            <VideoPlayerContent
              slot="media"
              src={video.media}
              className="w-full aspect-video"
              playsInline
              preload="metadata"
              aria-label={video.title}
            />
            <VideoPlayerControlBar>
              <VideoPlayerPlayButton />
              <VideoPlayerSeekBackwardButton seekOffset={10} className="hidden sm:block" />
              <VideoPlayerTimeRange />
              <VideoPlayerTimeDisplay showDuration className="hidden sm:block" />
              <VideoPlayerMuteButton />
              <MediaFullscreenButton className="p-2.5" />
            </VideoPlayerControlBar>
          </VideoPlayer>
        ) : (
          !error && <Skeleton className="aspect-video w-full" />
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2 items-center">
          <Input
            aria-label="Private playback link"
            value={link}
            readOnly
            onFocus={(event) => event.target.select()}
            className="font-mono text-xs"
          />
          <Button onClick={copyLink} variant="outline" className="shrink-0">
            {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
            {copied ? "Copied" : "Copy link"}
          </Button>
        </div>
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0" /> This link still requires school access. It
          does not make the video public.
        </p>
      </DialogContent>
    </Dialog>
  )
}
