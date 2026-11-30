import { useCallback, useEffect, useState } from "react"
import {
  ArrowDown,
  ArrowUpRight,
  LoaderCircle,
  LockKeyhole,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { PrepareVideo } from "@/components/prepare-video"
import { Playback } from "@/components/playback"
import { DeleteVideo } from "@/components/delete-video"
import { LivePreparation } from "@/components/live-preparation"
import { Collections } from "@/components/collections"
import { SchoolSettings } from "@/components/school-settings"
import type { StaffUser } from "@/collections"
import type { LibraryPage, LibraryVideo } from "@/library"
import { api } from "@/lib/api"

const validId = (value: string | null) => (value && /^[a-f0-9-]{36}$/.test(value) ? value : null)
function setLocation(key?: "job" | "video", id?: string) {
  history.replaceState(null, "", key && id ? `/?${key}=${id}` : "/")
}
function durationLabel(seconds: number | null) {
  if (!seconds) return "MP4"
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
}

export function App() {
  const [videos, setVideos] = useState<LibraryVideo[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [libraryError, setLibraryError] = useState("")
  const [search, setSearch] = useState("")
  const [prepareOpen, setPrepareOpen] = useState(false)
  const [selected, setSelected] = useState(() =>
    validId(new URLSearchParams(location.search).get("video")),
  )
  const [job, setJob] = useState(() => validId(new URLSearchParams(location.search).get("job")))
  const [jobError, setJobError] = useState("")
  const [pollVersion, setPollVersion] = useState(0)
  const [live, setLive] = useState(false)
  const [phase, setPhase] = useState("")
  const [deleting, setDeleting] = useState<LibraryVideo | null>(null)
  const [notice, setNotice] = useState("")
  const [user, setUser] = useState<StaffUser | null>(null)
  const [identityError, setIdentityError] = useState("")

  useEffect(() => {
    void api<StaffUser>("/api/me")
      .then(setUser)
      .catch((error: Error) => setIdentityError(error.message))
  }, [])

  const loadLibrary = useCallback(async (next?: string) => {
    setLoading(true)
    setLibraryError("")
    try {
      const page = await api<LibraryPage>(
        `/api/videos${next ? `?cursor=${encodeURIComponent(next)}` : ""}`,
      )
      setVideos((previous) =>
        [
          ...new Map(
            [...(next ? previous : []), ...page.videos].map((video) => [video.id, video]),
          ).values(),
        ].sort((a, b) => b.savedAt.localeCompare(a.savedAt)),
      )
      setCursor(page.cursor)
    } catch (error) {
      setLibraryError((error as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadLibrary()
  }, [loadLibrary])
  const handleJobStatus = useCallback(
    (status: string, reason?: string) => {
      setJobError("")
      setPhase(status)
      if (status === "complete") {
        setSelected(job)
        setLocation("video", job!)
        setJob(null)
        void loadLibrary()
      } else if (status === "deleted") {
        setJobError("This saved copy was deleted. You can prepare the source again.")
      } else if (reason === "drm") {
        setJobError(
          "This video is DRM-protected by its publisher, so it can’t be saved. Ask the owner for a copy without DRM, or try another link.",
        )
      } else if (reason === "restricted") {
        setJobError(
          "This video’s owner only lets it play on their own website or Vimeo account, so yt4l can’t save it. Ask them to make it unlisted or public, or share a download.",
        )
      } else if (["errored", "terminated"].includes(status)) {
        setJobError(
          "We couldn’t prepare this video. It may be restricted, unavailable or outside the pilot limits. Try another link.",
        )
      }
    },
    [job, loadLibrary],
  )

  useEffect(() => {
    if (!job) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    setJobError("")
    setLive(false)
    setPhase("")
    async function poll() {
      try {
        const result = await api<{ status: string; live?: boolean; reason?: string }>(
          `/api/jobs/${job}`,
          {
            signal: controller.signal,
          },
        )
        if (controller.signal.aborted) return
        handleJobStatus(result.status, result.reason)
        if (!["complete", "deleted", "errored", "terminated"].includes(result.status)) {
          if (result.live) setLive(true)
          // Compatibility only: pre-Agent job links have no live mapping or callbacks.
          else timer = setTimeout(poll, 4000)
        }
      } catch (error) {
        if (!controller.signal.aborted) setJobError((error as Error).message)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [job, pollVersion, handleJobStatus])

  const matches = videos.filter((video) =>
    `${video.title} ${video.creator} ${video.source ?? ""}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  )
  const preparing = Boolean(job && !jobError)
  const copies = new Map<string, number>()
  for (const video of videos) {
    if (video.source) copies.set(video.source, (copies.get(video.source) ?? 0) + 1)
  }
  function openVideo(id: string) {
    setNotice("")
    setSelected(id)
    // Keep an in-flight job's resumable URL until it finishes.
    if (!job) setLocation("video", id)
  }

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="site-shell site-header flex items-center justify-between gap-4">
          <a href="/" className="flex flex-col gap-2" aria-label="YT4L library">
            <span className="wordmark" aria-hidden="true">
              yt<span className="wordmark-four">4</span>l
            </span>
            <span className="brand-caption">private classroom video</span>
          </a>
          <span className="ui-label">private pilot</span>
        </div>
      </header>
      <main className="site-shell page-main">
        <section className="library-intro flex flex-col sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[32px] leading-tight tracking-tight font-medium">
              your video library
            </h1>
            <p className="mt-3 max-w-lg text-sm text-muted-foreground">
              Save for a lesson. Organise with your team. Play without YouTube.
            </p>
          </div>
          <Button
            size="lg"
            onClick={() => setPrepareOpen(true)}
            disabled={preparing || !user}
            className="prepare-action h-11 px-4 self-start shrink-0"
          >
            Prepare a video
          </Button>
        </section>

        <p className="privacy-note">
          No embeds, ads or tracking scripts. Every video stays behind school access.
        </p>

        {notice && (
          <p role="status" className="mb-6 text-sm text-primary">
            {notice}
          </p>
        )}
        {job && (
          <section
            aria-live="polite"
            className={`mb-8 rounded-xl border bg-card p-5 ${jobError ? "border-destructive/30" : ""}`}
          >
            {live && (
              <LivePreparation
                key={`${job}-${pollVersion}`}
                id={job}
                onStatus={handleJobStatus}
                onError={setJobError}
                onReconcile={() => setPollVersion((value) => value + 1)}
              />
            )}
            <div className="flex items-center gap-3">
              <LoaderCircle
                className={`size-5 ${preparing ? "animate-spin text-primary" : "text-muted-foreground"}`}
              />
              <h2 className="font-medium">
                {jobError
                  ? "Video needs attention"
                  : phase === "uploading"
                    ? "Saving your private copy…"
                    : phase === "downloading"
                      ? "Downloading your video…"
                      : phase === "queued"
                        ? "Queued — waiting for a download slot…"
                        : phase === "starting"
                          ? "Starting your download…"
                          : "Preparing your video…"}
              </h2>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {jobError ||
                `${live ? "Status updates live. " : ""}This can take a few minutes. You can close this tab and return to this link.`}
            </p>
            <a
              className="mt-3 inline-block text-sm underline underline-offset-4 text-primary"
              href={`/?job=${job}`}
            >
              Reopen this preparation
            </a>
            {jobError && (
              <div className="mt-3 flex gap-2">
                <Button variant="outline" onClick={() => setPollVersion((value) => value + 1)}>
                  Check again
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setJob(null)
                    setJobError("")
                    setLocation()
                  }}
                >
                  Dismiss
                </Button>
              </div>
            )}
          </section>
        )}

        {identityError && (
          <p role="alert" className="mb-6 text-sm text-destructive">
            {identityError} School video playback is still available.
          </p>
        )}
        {user?.schoolId && user.role === "admin" && <SchoolSettings />}
        {user?.noAdministrator && (
          <section
            aria-labelledby="no-admin-heading"
            className="collections-panel rounded-lg border"
          >
            <h2 id="no-admin-heading" className="text-base font-medium">
              no school administrator yet
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Nobody has finished setting up yt4l for your school. If that should be you, open the
              setup link from yt4l's email and sign in from there.
            </p>
          </section>
        )}
        {user && <Collections videos={videos} onPlay={openVideo} />}

        <section aria-labelledby="library-heading">
          <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5">
              <h2 id="library-heading" className="font-medium">
                Saved videos
              </h2>
              <span className="rounded-md border bg-card px-2 py-0.5 text-xs tabular-nums text-muted-foreground">
                {videos.length}
                {cursor ? "+" : ""}
              </span>
            </div>
            <div className="flex gap-2">
              <div className="relative sm:w-72">
                <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
                <Input
                  aria-label="Search loaded videos"
                  placeholder="Search loaded videos…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="h-10 pl-9 bg-card"
                />
              </div>
              <Button
                variant="outline"
                size="icon"
                aria-label="Refresh library"
                disabled={loading}
                onClick={() => void loadLibrary()}
                className="size-10 bg-card"
              >
                <RefreshCw className={loading ? "animate-spin" : ""} />
              </Button>
            </div>
          </div>
          {libraryError && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-destructive/25 bg-card p-5 text-sm"
            >
              <p className="text-destructive">{libraryError}</p>
              <Button variant="outline" className="mt-3" onClick={() => void loadLibrary()}>
                Try again
              </Button>
            </div>
          )}
          {loading && videos.length === 0 ? (
            <div aria-label="Loading videos" className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-64" />
              ))}
            </div>
          ) : matches.length ? (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {matches.map((video) => (
                <article
                  key={video.id}
                  className="video-card overflow-hidden rounded-2xl border bg-card"
                >
                  <button
                    onClick={() => openVideo(video.id)}
                    className="keep-case group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-ring"
                    aria-label={`Play ${video.title}`}
                  >
                    <div className="video-poster relative flex aspect-[16/9] items-center justify-center overflow-hidden">
                      <span className="video-play absolute grid size-12 place-content-center">
                        <Play className="size-5 fill-current ml-0.5" aria-hidden="true" />
                      </span>
                      <span className="video-duration absolute bottom-3 right-3 tabular-nums">
                        {durationLabel(video.duration)}
                      </span>
                    </div>
                    <div className="p-5">
                      <h3 className="keep-case line-clamp-2 font-medium leading-snug">
                        {video.title}
                      </h3>
                      <p className="mt-2 truncate text-xs text-muted-foreground">{video.creator}</p>
                      <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                        <span>
                          {new Date(video.savedAt).toLocaleDateString(undefined, {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}{" "}
                          · {(video.size / 1024 / 1024).toFixed(1)} MiB
                        </span>
                        <ArrowUpRight className="size-4 text-primary" />
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center justify-between gap-2 border-t px-4 py-3">
                    {video.source && (copies.get(video.source) ?? 0) > 1 ? (
                      <Badge variant="secondary">{copies.get(video.source)} loaded copies</Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">Private copy</span>
                    )}
                    {user?.role === "admin" && (
                      <Button
                        variant="ghost"
                        className="text-muted-foreground"
                        onClick={() => setDeleting(video)}
                        aria-label={`Delete ${video.title}`}
                      >
                        <Trash2 /> Delete
                      </Button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            !libraryError && (
              <div className="rounded-lg border bg-card p-8">
                <h3 className="text-base font-medium">
                  {search ? "No matching videos" : "No saved videos yet"}
                </h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  {search
                    ? "Try another title or creator, or load more videos below."
                    : "Prepare your first video and it will appear in this library."}
                </p>
                <Button
                  variant="outline"
                  className="mt-6 h-10"
                  onClick={() => (search ? setSearch("") : setPrepareOpen(true))}
                  disabled={!search && (preparing || !user)}
                >
                  {search ? "Clear search" : "Prepare your first video"}
                </Button>
              </div>
            )
          )}
          {cursor && (
            <div className="mt-7 text-center">
              <Button
                variant="outline"
                onClick={() => void loadLibrary(cursor)}
                disabled={loading}
                className="h-10"
              >
                {loading ? <LoaderCircle className="animate-spin" /> : <ArrowDown />} Load more
                videos
              </Button>
              <p className="mt-2 text-xs text-muted-foreground">
                Search and newest-first ordering apply to loaded videos.
              </p>
            </div>
          )}
        </section>
        <footer className="mt-12 border-t pt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between text-xs text-muted-foreground">
          <span className="flex items-center gap-2">
            <LockKeyhole className="size-3.5 shrink-0" /> Private storage · School access only
          </span>
          {user ? (
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              <span className="min-w-0 break-all">Signed in as {user.email}</span>
              {user.schoolId ? (
                // School sessions belong to yt4l, not Cloudflare Access.
                <form method="post" action="/auth/sign-out" className="contents">
                  <button
                    type="submit"
                    className="shrink-0 rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                  >
                    Sign out
                  </button>
                </form>
              ) : import.meta.env.DEV ? (
                <span>Simulated local session</span>
              ) : (
                <a
                  href="/cdn-cgi/access/logout"
                  title="Sign out of all Cloudflare Access applications"
                  aria-label="Sign out of Cloudflare Access"
                  className="shrink-0 rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
                >
                  Sign out
                </a>
              )}
            </span>
          ) : (
            <span>Made for the classroom, not the feed.</span>
          )}
        </footer>
      </main>
      <PrepareVideo
        open={prepareOpen}
        onOpenChange={setPrepareOpen}
        onSubmitted={({ id, status, reused }) => {
          setJobError("")
          setNotice(
            reused
              ? status === "saved"
                ? "Already saved — opened the existing copy. No new download."
                : "Already preparing — joined the existing preparation."
              : "",
          )
          if (status === "saved") {
            setSelected(id)
            setLocation("video", id)
            setJob(null)
            void loadLibrary()
          } else {
            setJob(id)
            setLocation("job", id)
            setPollVersion((value) => value + 1)
          }
        }}
      />
      {deleting && (
        <DeleteVideo
          key={deleting.id}
          video={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            if (selected === deleting.id) setSelected(null)
            if (job === deleting.id) {
              setJob(null)
              setJobError("")
            }
            setVideos((previous) => previous.filter((video) => video.id !== deleting.id))
            setNotice("Saved copy deleted. Its playback link no longer works.")
            setLocation(job && job !== deleting.id ? "job" : undefined, job ?? undefined)
            setDeleting(null)
            void loadLibrary()
          }}
        />
      )}
      {selected && (
        <Playback
          key={selected}
          id={selected}
          notice={notice}
          onClose={() => {
            setSelected(null)
            setLocation(job ? "job" : undefined, job ?? undefined)
          }}
        />
      )}
    </div>
  )
}
