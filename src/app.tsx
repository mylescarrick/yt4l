import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import {
  ArrowDown,
  CircleUser,
  Library,
  ListVideo,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  School,
  Search,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { PrepareVideo } from "@/components/prepare-video"
import { Playback } from "@/components/playback"
import { DeleteVideo } from "@/components/delete-video"
import { LivePreparation } from "@/components/live-preparation"
import { Collections } from "@/components/collections"
import { SchoolSettings } from "@/components/school-settings"
import {
  IconTile,
  Notice,
  PageHeader,
  Segmented,
  StatusPill,
  day,
  headCell,
} from "@/components/dashboard"
import type { StaffUser } from "@/collections"
import type { LibraryPage, LibraryVideo } from "@/library"
import { api } from "@/lib/api"
import { cn } from "@/lib/utils"

// Design: .agents/skills/designing-yt4l-ui.
type View = "library" | "playlists" | "school"
const VIEWS: Record<View, { label: string; short?: string; icon: LucideIcon }> = {
  library: { label: "Library", icon: Library },
  playlists: { label: "Playlists", icon: ListVideo },
  school: { label: "School settings", short: "School", icon: School },
}
// The preparation stages a live job reports, in order.
const STAGES = [
  ["queued", "Queued"],
  ["starting", "Starting"],
  ["downloading", "Downloading"],
  ["uploading", "Saving"],
] as const

const validId = (value: string | null) => (value && /^[a-f0-9-]{36}$/.test(value) ? value : null)
function setLocation(key?: "job" | "video", id?: string) {
  history.replaceState(null, "", key && id ? `/?${key}=${id}` : "/")
}
function durationLabel(seconds: number | null) {
  if (!seconds) return "—"
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`
}
const mebibytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`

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
  // The delete button that opened the dialog, and a fallback once its row is gone.
  const deleteTrigger = useRef<HTMLElement | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState("")
  const [user, setUser] = useState<StaffUser | null>(null)
  const [identityError, setIdentityError] = useState("")
  const [view, setView] = useState<View>("library")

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
  // The dialog unmounts on close, so focus returns here: to the row's delete button, or to the
  // search box when that row was deleted.
  function closeDelete() {
    setDeleting(null)
    setTimeout(() => {
      const trigger = deleteTrigger.current
      ;(trigger?.isConnected ? trigger : searchInput.current)?.focus()
    })
  }
  const admin = Boolean(user?.schoolId && user.role === "admin")
  const views = (Object.keys(VIEWS) as View[]).filter(
    (v) => v === "library" || (v === "playlists" ? Boolean(user) : admin),
  )
  const stage = STAGES.findIndex(([status]) => status === phase)
  const seconds = videos.reduce((total, video) => total + (video.duration ?? 0), 0)
  const bytes = videos.reduce((total, video) => total + video.size, 0)

  return (
    <div className="flex h-svh bg-muted/60">
      <aside className="hidden w-60 shrink-0 flex-col gap-6 p-3 md:flex">
        <a href="/" className="flex items-center gap-2 px-2 pt-2" aria-label="yt4l library">
          {/* Placeholder until yt4l has a logo. */}
          <span aria-hidden="true" className="size-7 rounded-lg bg-brand" />
          <span className="font-medium">yt4l</span>
        </a>
        <nav aria-label="Sections" className="flex flex-col gap-0.5">
          {views.map((v) => {
            const { label, icon: Icon } = VIEWS[v]
            return (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                aria-current={v === view ? "page" : undefined}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-lg px-2 text-sm text-foreground/80 hover:bg-background/60",
                  v === view && "bg-background font-medium text-foreground shadow-xs",
                )}
              >
                <Icon className="size-4 text-muted-foreground" />
                {label}
              </button>
            )
          })}
        </nav>
        <div className="mt-auto flex flex-col gap-0.5">
          <Account user={user} />
        </div>
      </aside>

      <div className="m-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-background md:ml-0">
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b px-6">
          <nav
            aria-label="Breadcrumb"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            {/* Phones show only the current page, so the actions fit beside it. */}
            <span className="hidden sm:inline">yt4l</span>
            <span className="hidden sm:inline">/</span>
            <span className="text-foreground">{VIEWS[view].label}</span>
          </nav>
          {view === "library" && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="Refresh library"
                aria-busy={loading}
                disabled={loading}
                onClick={() => void loadLibrary()}
              >
                <RefreshCw className={cn(loading && "animate-spin")} />
              </Button>
              <Button
                aria-label="Prepare a video"
                onClick={() => setPrepareOpen(true)}
                disabled={preparing || !user}
              >
                <Plus data-icon="inline-start" />
                Prepare<span className="hidden sm:inline"> video</span>
              </Button>
            </div>
          )}
        </header>

        <main className="flex flex-1 flex-col gap-6 overflow-y-auto p-6 *:shrink-0">
          {/* The sidebar is hidden below md, so phones switch views here. */}
          {views.length > 1 && (
            <Segmented
              label="Sections"
              current="page"
              options={views.map((v) => ({ value: v, label: VIEWS[v].short ?? VIEWS[v].label }))}
              value={view}
              onChange={setView}
              className="w-full md:hidden"
            />
          )}
          {notice && <Notice>{notice}</Notice>}
          {identityError && (
            <Notice ok={false}>{identityError} School video playback is still available.</Notice>
          )}
          {user?.noAdministrator && (
            <div
              role="note"
              aria-labelledby="no-admin-heading"
              className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
              <p>
                <span id="no-admin-heading" className="font-medium">
                  No school administrator yet.
                </span>{" "}
                Nobody has finished setting up yt4l for your school. If that should be you, open the
                setup link from yt4l's email and sign in from there.
              </p>
            </div>
          )}

          {job && (
            <Card aria-live="polite" className="gap-0 py-0">
              {live && (
                <LivePreparation
                  key={`${job}-${pollVersion}`}
                  id={job}
                  onStatus={handleJobStatus}
                  onError={setJobError}
                  onReconcile={() => setPollVersion((value) => value + 1)}
                />
              )}
              <div className="flex flex-col-reverse items-start gap-3 px-5 py-4 sm:flex-row sm:justify-between sm:gap-4">
                <div className="flex min-w-0 items-start gap-3">
                  <IconTile
                    icon={jobError ? TriangleAlert : LoaderCircle}
                    tone={jobError ? "warning" : "info"}
                    className={cn(preparing && "animate-spin")}
                  />
                  <div className="min-w-0">
                    <h2 className="text-sm font-medium">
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
                    <p className="text-sm text-muted-foreground">
                      {jobError ||
                        `${live ? "Status updates live. " : ""}This can take a few minutes. You can close this tab and return to this link.`}
                    </p>
                  </div>
                </div>
                {jobError ? (
                  <StatusPill tone="warning">Stopped</StatusPill>
                ) : (
                  <StatusPill tone="info">{live ? "Live" : "Checking"}</StatusPill>
                )}
              </div>
              {!jobError && (
                <ol
                  aria-label="Preparation stages"
                  className="grid grid-cols-4 gap-1.5 px-5 pb-4 sm:gap-2"
                >
                  {STAGES.map(([status, label], index) => (
                    <li
                      key={status}
                      aria-current={index === stage ? "step" : undefined}
                      className="flex min-w-0 flex-col gap-1.5"
                    >
                      <span
                        className={cn(
                          "h-1.5 rounded-full",
                          index <= stage ? "bg-info" : "bg-muted",
                        )}
                      />
                      <span
                        className={cn(
                          "truncate font-mono text-[10px] uppercase sm:text-[11px] sm:tracking-wide",
                          index <= stage ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {label}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              <div className="flex flex-wrap items-center gap-2 border-t bg-muted/40 px-5 py-3 text-sm">
                <a className="underline underline-offset-4" href={`/?job=${job}`}>
                  Reopen this preparation
                </a>
                {jobError && (
                  <div className="ml-auto flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setPollVersion((value) => value + 1)}
                    >
                      Check again
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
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
              </div>
            </Card>
          )}

          <section hidden={view !== "library"} className="flex flex-col gap-6">
            <PageHeader
              title="Library"
              description="Save for a lesson. Organise with your team. Play without YouTube."
            />
            <Card className="gap-0 py-0">
              <div className="grid grid-cols-3 divide-x">
                <Stat
                  label="Saved videos"
                  value={`${videos.length}${cursor ? "+" : ""}`}
                  detail={cursor ? "Loaded so far" : "Whole library"}
                />
                <Stat
                  label="Running time"
                  value={`${Math.round(seconds / 60)} min`}
                  detail="Of loaded videos"
                />
                <Stat
                  label="Storage"
                  value={`${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`}
                  detail="Private storage"
                />
              </div>
              <div className="flex items-center gap-2 border-t bg-muted/40 px-5 py-3 text-sm">
                <LockKeyhole className="size-4 shrink-0 text-muted-foreground" />
                No embeds, ads or tracking scripts. Every video stays behind school access.
              </div>
            </Card>

            <Card role="region" aria-labelledby="library-heading" className="gap-0 py-0">
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div>
                  <h2 id="library-heading" className="text-sm font-medium">
                    Saved videos
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Newest first, for every staff member
                  </p>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInput}
                    aria-label="Search loaded videos"
                    placeholder="Search loaded videos"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="pl-8"
                  />
                </div>
              </div>
              {libraryError && (
                <div
                  role="alert"
                  className="flex items-center gap-2 border-t bg-muted/40 px-5 py-3 text-sm"
                >
                  <TriangleAlert className="size-4 shrink-0 text-destructive" />
                  <span>{libraryError}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-auto"
                    onClick={() => void loadLibrary()}
                  >
                    Try again
                  </Button>
                </div>
              )}
              {loading && videos.length === 0 ? (
                <div aria-label="Loading videos" className="flex flex-col gap-3 border-t px-5 py-4">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-10" />
                  ))}
                </div>
              ) : matches.length ? (
                <Table className="table-fixed">
                  <TableHeader className="border-t bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className={cn(headCell, "pl-5")}>Video</TableHead>
                      <TableHead className={cn(headCell, "hidden w-24 sm:table-cell")}>
                        Length
                      </TableHead>
                      <TableHead className={cn(headCell, "hidden w-32 md:table-cell")}>
                        Saved
                      </TableHead>
                      <TableHead className={cn(headCell, "hidden w-28 md:table-cell")}>
                        Size
                      </TableHead>
                      <TableHead className={cn(headCell, "w-20 pr-5 sm:w-32")}>
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {matches.map((video) => {
                      const loaded = video.source ? (copies.get(video.source) ?? 0) : 0
                      return (
                        <TableRow key={video.id} className="h-14">
                          <TableCell className="pl-5">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="hidden sm:contents">
                                <IconTile icon={Play} />
                              </span>
                              <div className="min-w-0">
                                {/* Phones hide the other columns, so titles wrap and the values stack here. */}
                                <div
                                  className="break-words whitespace-normal sm:truncate"
                                  title={video.title}
                                >
                                  {video.title}
                                </div>
                                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 whitespace-normal text-muted-foreground sm:flex-nowrap">
                                  <span className="max-w-full truncate">{video.creator}</span>
                                  {loaded > 1 && (
                                    <StatusPill tone="info">{loaded} loaded copies</StatusPill>
                                  )}
                                </div>
                                <div className="font-mono text-xs text-muted-foreground tabular-nums sm:hidden">
                                  {durationLabel(video.duration)} · {mebibytes(video.size)}
                                </div>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="hidden font-mono tabular-nums sm:table-cell">
                            {durationLabel(video.duration)}
                          </TableCell>
                          <TableCell className="hidden font-mono text-xs md:table-cell">
                            {day(video.savedAt)}
                          </TableCell>
                          <TableCell className="hidden font-mono text-xs tabular-nums md:table-cell">
                            {mebibytes(video.size)}
                          </TableCell>
                          <TableCell className="pr-5">
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => openVideo(video.id)}
                                aria-label={`Play ${video.title}`}
                              >
                                <Play data-icon="inline-start" />
                                <span className="hidden sm:inline">Play</span>
                              </Button>
                              {user?.role === "admin" && (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  onClick={(event) => {
                                    deleteTrigger.current = event.currentTarget
                                    setDeleting(video)
                                  }}
                                  aria-label={`Delete ${video.title}`}
                                >
                                  <Trash2 />
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              ) : (
                !libraryError && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 text-sm">
                    <p className="text-muted-foreground">
                      {search
                        ? "No matching videos. Try another title or creator, or load more videos."
                        : "No saved videos yet. Prepare your first video and it will appear here."}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => (search ? setSearch("") : setPrepareOpen(true))}
                      disabled={!search && (preparing || !user)}
                    >
                      {search ? "Clear search" : "Prepare your first video"}
                    </Button>
                  </div>
                )
              )}
              {cursor && (
                <div className="flex flex-wrap items-center gap-3 border-t bg-muted/40 px-5 py-3 text-sm">
                  <span className="text-muted-foreground">
                    Search and newest-first ordering apply to loaded videos.
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-auto"
                    onClick={() => void loadLibrary(cursor)}
                    disabled={loading}
                  >
                    {loading ? (
                      <LoaderCircle data-icon="inline-start" className="animate-spin" />
                    ) : (
                      <ArrowDown data-icon="inline-start" />
                    )}
                    Load more videos
                  </Button>
                </div>
              )}
            </Card>
          </section>

          {/* Hidden rather than unmounted, so unsaved playlist edits survive a view switch. */}
          {user && (
            <div hidden={view !== "playlists"}>
              <Collections videos={videos} onPlay={openVideo} />
            </div>
          )}
          {admin && (
            <div hidden={view !== "school"}>
              <SchoolSettings />
            </div>
          )}

          {/* Phones have no sidebar, so the account sits at the end of the page. */}
          <div className="mt-auto flex flex-col gap-0.5 border-t pt-4 md:hidden">
            <Account user={user} />
          </div>
        </main>
      </div>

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
          setView("library")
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
          onClose={closeDelete}
          onDeleted={() => {
            if (selected === deleting.id) setSelected(null)
            if (job === deleting.id) {
              setJob(null)
              setJobError("")
            }
            setVideos((previous) => previous.filter((video) => video.id !== deleting.id))
            setNotice("Saved copy deleted. Its playback link no longer works.")
            setLocation(job && job !== deleting.id ? "job" : undefined, job ?? undefined)
            deleteTrigger.current = null
            closeDelete()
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

function Stat({ label, value, detail }: { label: string; value: ReactNode; detail: string }) {
  return (
    <div className="flex flex-col gap-0.5 px-3 py-3 sm:gap-1 sm:p-5">
      <span className="text-xs text-muted-foreground sm:text-sm">{label}</span>
      <span className="text-lg font-medium whitespace-nowrap tabular-nums sm:text-3xl">
        {value}
      </span>
      <span className="hidden text-xs text-muted-foreground sm:block">{detail}</span>
    </div>
  )
}

const navRow =
  "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-sm text-foreground/80 hover:bg-background/60"

// The signed-in identity and the way out of the session that owns it.
function Account({ user }: { user: StaffUser | null }) {
  if (!user)
    return (
      <span className="flex h-8 items-center gap-2 px-2 text-sm text-muted-foreground">
        <LockKeyhole className="size-4 shrink-0" />
        School access only
      </span>
    )
  return (
    <>
      <span
        className="flex h-8 items-center gap-2 px-2 text-sm text-muted-foreground"
        title={`Signed in as ${user.email}`}
      >
        <CircleUser className="size-4 shrink-0" />
        <span className="truncate">{user.email}</span>
      </span>
      {user.schoolId ? (
        // School sessions belong to yt4l, not Cloudflare Access.
        <form method="post" action="/auth/sign-out">
          <button type="submit" className={navRow}>
            <LogOut className="size-4 text-muted-foreground" />
            Sign out
          </button>
        </form>
      ) : import.meta.env.DEV ? (
        <span className="flex h-8 items-center gap-2 px-2 text-xs text-muted-foreground">
          <LockKeyhole className="size-4 shrink-0" />
          Simulated local session
        </span>
      ) : (
        <a
          href="/cdn-cgi/access/logout"
          title="Sign out of all Cloudflare Access applications"
          aria-label="Sign out of Cloudflare Access"
          className={navRow}
        >
          <LogOut className="size-4 text-muted-foreground" />
          Sign out
        </a>
      )}
    </>
  )
}
