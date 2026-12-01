import { useEffect, useRef, useState } from "react"
import { CircleCheck, LoaderCircle, Play, RefreshCw, TriangleAlert, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { CardHead, IconTile, StatusPill } from "@/components/dashboard"
import { LivePreparation } from "@/components/live-preparation"
import type { ActivePreparation } from "@/library"
import type { Progress, SourceState } from "@/video-source"
import { api, ApiError } from "@/lib/api"
import { cn } from "@/lib/utils"

// The stages a live job reports, in order. Each bar fills only once its stage is done; the
// current one shows the downloader's real share of bytes, or a pulse when there is none.
const STAGES = [
  ["queued", "Queued"],
  ["starting", "Starting"],
  ["checking", "Checking link"],
  ["downloading", "Downloading"],
  ["uploading", "Saving"],
] as const
const TERMINAL = ["complete", "errored", "terminated", "deleted"]
// A job counts against the staff limit until admission releases it.
export const isActive = (status?: string) => !status || !TERMINAL.includes(status)

const FAILURES: Record<string, string> = {
  drm: "This video is DRM-protected by its publisher, so it can’t be saved. Ask the owner for a copy without DRM, or try another link.",
  restricted:
    "This video’s owner only lets it play on their own website or account, so yt4l can’t save it. Ask them to make it unlisted or public, or share a download.",
  private:
    "Vimeo only shares this video through its full link. If it’s unlisted, paste the share link with the code after the video number, like vimeo.com/123456789/abcdef1234. If it’s private, ask its owner to make it unlisted.",
  unavailable: "This video is unavailable. It may be private or removed. Check the link.",
  blocked:
    "The video site refused yt4l’s request. Try again later; if it keeps happening, tell your yt4l administrator.",
  live: "This is a live stream or premiere. Prepare it once it has finished and its recording is ready.",
  too_long: "This video is longer than 30 minutes, yt4l’s limit. Try a shorter video.",
  too_large: "This video is larger than 500 MiB at 720p, yt4l’s limit. Try a shorter video.",
}
const GENERIC =
  "We couldn’t prepare this video. It may be restricted, unavailable or outside yt4l’s limits. Try another link."

type Snapshot = Pick<SourceState, "title" | "progress"> & {
  status: string
  reason?: string
  since?: number
  live?: boolean
}

const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
const left = (seconds: number) =>
  seconds < 60 ? `${seconds} s left` : `${Math.ceil(seconds / 60)} min left`

export function Preparations({
  jobs,
  limit,
  running,
  onStatus,
  onDismiss,
  onPlay,
}: {
  jobs: ActivePreparation[]
  limit: number
  running: number
  onStatus: (id: string, status: string) => void
  onDismiss: (id: string) => void
  onPlay: (id: string) => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  if (!jobs.length) return null
  return (
    <Card role="region" aria-labelledby="preparations-heading" className="gap-0 py-0">
      <CardHead
        id="preparations-heading"
        title="Preparing videos"
        description="These keep going if you close this tab."
      >
        {running > 0 && (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {running} of {limit} running
          </span>
        )}
      </CardHead>
      <ul className="divide-y border-t">
        {jobs.map((job) => (
          <PreparationRow
            key={job.id}
            job={job}
            now={now}
            onStatus={(status) => onStatus(job.id, status)}
            onDismiss={() => onDismiss(job.id)}
            onPlay={() => onPlay(job.id)}
          />
        ))}
      </ul>
    </Card>
  )
}

function PreparationRow({
  job,
  now,
  onStatus,
  onDismiss,
  onPlay,
}: {
  job: ActivePreparation
  now: number
  onStatus: (status: string) => void
  onDismiss: () => void
  onPlay: () => void
}) {
  const { id, link } = job
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [live, setLive] = useState(false)
  const [connection, setConnection] = useState<"connecting" | "open" | "reconnecting">("connecting")
  // Set only once a failure is confirmed: the server refused the check, or three HTTP checks
  // in a row failed. A dropped socket alone is just reconnecting.
  const [failure, setFailure] = useState("")
  const [version, setVersion] = useState(0)
  const opened = useRef(false)
  const failures = useRef(0)
  const checking = useRef(false)
  const report = useRef(onStatus)
  report.current = onStatus

  async function check(signal?: AbortSignal): Promise<Snapshot | "retry" | null> {
    try {
      const result = await api<Snapshot>(`/api/jobs/${id}`, { signal })
      failures.current = 0
      setFailure("")
      // Keep a title the live state already gave, if this answer has none.
      setSnapshot((previous) => ({ ...result, title: result.title || previous?.title }))
      return result
    } catch (error) {
      if (signal?.aborted) return null
      // Signed out, forbidden or gone is certain at once; a network error or a proxy's
      // 5xx during a deploy is not, until it repeats.
      const certain = error instanceof ApiError && [401, 403, 404].includes(error.status)
      if (certain || ++failures.current >= 3) {
        setFailure(
          certain
            ? (error as Error).message
            : "Can’t reach yt4l to check this preparation. Check your connection.",
        )
        setLive(false)
        return null
      }
      return "retry"
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    opened.current = false
    failures.current = 0
    setFailure("")
    setLive(false)
    setConnection("connecting")
    async function poll() {
      const result = await check(controller.signal)
      if (controller.signal.aborted || !result) return
      if (result === "retry") timer = setTimeout(poll, 2000)
      else if (isActive(result.status)) {
        if (result.live) setLive(true)
        // Compatibility only: pre-Agent job links have no live mapping or callbacks.
        else timer = setTimeout(poll, 4000)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, version])

  const status = snapshot?.status
  useEffect(() => {
    if (status) report.current(status)
  }, [status])

  const active = !failure && isActive(status)
  const stage = STAGES.findIndex(([name]) => name === status)
  const progress = snapshot?.progress
  const fraction = progress?.total ? Math.min(1, progress.bytes / progress.total) : null
  const elapsed = snapshot?.since && active ? clock(Math.max(0, now - snapshot.since) / 1000) : ""
  const message = failure
    ? failure
    : status === "complete"
      ? "Ready in the library."
      : status === "deleted"
        ? "This saved copy was deleted. You can prepare the source again."
        : status && TERMINAL.includes(status)
          ? (FAILURES[snapshot?.reason ?? ""] ?? GENERIC)
          : null
  const label =
    status === "queued"
      ? "Queued for a download slot"
      : status === "starting"
        ? "Starting the downloader"
        : status === "checking"
          ? "Checking the link"
          : status === "downloading"
            ? progress?.processing
              ? "Joining video and audio"
              : "Downloading"
            : status === "uploading"
              ? "Saving your private copy"
              : "Preparing"

  return (
    <li className="flex items-start gap-3 px-5 py-3">
      {live && (
        <LivePreparation
          key={version}
          id={id}
          onState={(state) => {
            setSnapshot((previous) => ({
              status: state.status,
              reason: state.reason,
              title: state.title || previous?.title,
              progress: state.progress,
              since: state.job?.since,
            }))
            if (!isActive(state.status)) setLive(false)
          }}
          onOpen={() => {
            opened.current = true
            failures.current = 0
            setFailure("")
            setConnection("open")
          }}
          onDrop={() => {
            setConnection(opened.current ? "reconnecting" : "connecting")
            // Confirm with one HTTP check at a time: it also keeps the stage honest meanwhile.
            if (checking.current) return
            checking.current = true
            void check().then((result) => {
              checking.current = false
              if (result && result !== "retry" && !isActive(result.status)) setLive(false)
            })
          }}
          onReconcile={() => setVersion((value) => value + 1)}
        />
      )}
      <span className="hidden sm:contents">
        <IconTile
          icon={
            status === "complete" && !failure ? CircleCheck : active ? LoaderCircle : TriangleAlert
          }
          tone={status === "complete" && !failure ? "success" : active ? "info" : "warning"}
          className={cn(active && "animate-spin")}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div
            className={cn(
              "min-w-0 text-sm break-words sm:truncate",
              !snapshot?.title && "truncate font-mono text-xs sm:leading-5",
            )}
            title={snapshot?.title || link}
          >
            {snapshot?.title || sourceLabel(link) || "Video preparation"}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {elapsed && (
              <span
                className="font-mono text-xs text-muted-foreground tabular-nums"
                title="Time since you prepared it"
              >
                {elapsed}
              </span>
            )}
            {active &&
              (connection === "open" ? (
                <StatusPill tone="info">Live</StatusPill>
              ) : snapshot && !live && isActive(status) ? (
                <StatusPill tone="neutral">Checking</StatusPill>
              ) : (
                <StatusPill tone="neutral">
                  {connection === "reconnecting" ? "Reconnecting…" : "Connecting…"}
                </StatusPill>
              ))}
          </div>
        </div>
        {active && (
          <>
            <ol aria-label="Preparation stages" className="grid grid-cols-5 gap-1">
              {STAGES.map(([name, stageLabel], index) => (
                <li
                  key={name}
                  aria-current={index === stage ? "step" : undefined}
                  className="relative h-1.5 overflow-hidden rounded-full bg-muted"
                >
                  <span className="sr-only">
                    {stageLabel}
                    {index < stage ? ", done" : ""}
                  </span>
                  {index < stage ? (
                    <span className="absolute inset-0 bg-info" />
                  ) : index === stage && fraction !== null && !progress?.processing ? (
                    <span
                      className="absolute inset-y-0 left-0 bg-info transition-[width] duration-700"
                      style={{ width: `${fraction * 100}%` }}
                    />
                  ) : index === stage ? (
                    <span className="absolute inset-0 animate-pulse bg-info/30" />
                  ) : null}
                </li>
              ))}
            </ol>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span aria-live="polite">
                {snapshot ? label : "Checking status…"}
                {stage >= 0 && (
                  <span className="sr-only">
                    , step {stage + 1} of {STAGES.length}
                  </span>
                )}
              </span>
              {progress && !progress.processing && <Numbers progress={progress} />}
            </p>
          </>
        )}
        {message && (
          <p
            role={failure || (status !== "complete" && status !== "deleted") ? "alert" : undefined}
            className="text-sm text-muted-foreground"
          >
            {message}
          </p>
        )}
      </div>
      {!active && (
        <div className="flex shrink-0 items-center gap-1">
          {failure ? (
            <Button
              variant="outline"
              size="sm"
              aria-label="Check again"
              onClick={() => setVersion((value) => value + 1)}
            >
              <RefreshCw data-icon="inline-start" />
              <span className="hidden sm:inline">Check again</span>
            </Button>
          ) : (
            status === "complete" && (
              <Button variant="outline" size="sm" aria-label="Play" onClick={onPlay}>
                <Play data-icon="inline-start" />
                <span className="hidden sm:inline">Play</span>
              </Button>
            )
          )}
          <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={onDismiss}>
            <X />
          </Button>
        </div>
      )}
    </li>
  )
}

function Numbers({ progress }: { progress: Progress }) {
  const { bytes, total, speed, eta } = progress
  return (
    <span className="font-mono tabular-nums">
      {total
        ? `${Math.floor((bytes / total) * 100)}% · ${mib(bytes)} of ${mib(total)} MiB`
        : `${mib(bytes)} MiB`}
      {speed ? ` · ${mib(speed)} MiB/s` : ""}
      {eta !== null && speed ? ` · ${left(eta)}` : ""}
    </span>
  )
}

// Until the title arrives, name the source by its site and video ID: a full link wraps badly on phones.
function sourceLabel(link?: string) {
  if (!link) return ""
  const youtube = /[?&]v=([\w-]{11})/.exec(link)
  if (youtube) return `YouTube · ${youtube[1]}`
  const vimeo = /vimeo\.com\/video\/(\d+)/.exec(link)
  return vimeo ? `Vimeo · ${vimeo[1]}` : link
}
