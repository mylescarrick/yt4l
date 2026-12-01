import { Agent, type Connection } from "agents"
import type { Env } from "./index"
import { isVideoKey, listVideos, sourceScope, type Preparation } from "./library"
import { videoURL } from "./policy"
import {
  admission,
  slotRequest,
  MAX_JOBS,
  MAX_SCHOOL_JOBS,
  MAX_STAFF_JOBS,
  type Limit,
} from "./admission"

export type PreparationStatus =
  | "idle"
  | "queued"
  | "starting"
  | "checking"
  | "downloading"
  | "uploading"
  | "complete"
  | "errored"
  | "deleted"
// In order: a status only moves forward while a job is active.
const ACTIVE: PreparationStatus[] = ["queued", "starting", "checking", "downloading", "uploading"]
const active = (status: PreparationStatus) => ACTIVE.includes(status)
export interface Progress {
  bytes: number
  total: number | null
  // Bytes per second and seconds left, when the downloader can estimate them.
  speed: number | null
  eta: number | null
  // Downloaded and merging video and audio, before sending begins.
  processing?: boolean
}
export interface SourceState {
  // since: when this attempt was submitted (ms since the epoch); older jobs have none.
  job: { id: string; started: boolean; managed?: boolean; since?: number } | null
  status: PreparationStatus
  reason?: FailureReason
  title?: string
  progress?: Progress
}

// The downloader's phrases, from its metadata check or the download itself.
const REASONS = {
  "DRM-protected": "drm",
  "restricted by its owner": "restricted",
  "needs its full share link": "private",
  "is unavailable": "unavailable",
  "source refused the request": "blocked",
  "is a live stream": "live",
  "longer than 30 minutes": "too_long",
  "larger than 500 MiB": "too_large",
} as const
export type FailureReason = (typeof REASONS)[keyof typeof REASONS]
export const failureReason = (message = ""): FailureReason | undefined =>
  Object.entries(REASONS).find(([phrase]) => message.includes(phrase))?.[1]

// The downloader's stages, as this Agent publishes them.
const STAGES: Record<string, PreparationStatus> = {
  checking: "checking",
  downloading: "downloading",
  processing: "downloading",
  sending: "uploading",
}
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null

export const LIMITS = {
  staff: `You already have ${MAX_STAFF_JOBS} videos preparing or queued, the most one person can run at once. Prepare this one when one of them finishes.`,
  school: `Your school already has ${MAX_SCHOOL_JOBS} videos preparing or queued, its limit. Try again when one finishes.`,
  all: `yt4l is already preparing ${MAX_JOBS} videos across all schools, its limit. Try again in a few minutes.`,
}

// One object per school and canonical source serializes submissions and deletion, not downloads.
export class VideoSource extends Agent<Cloudflare.Env & Env, SourceState> {
  // The instance name is the canonical source, which can include a Vimeo unlisted hash.
  static options = { sendIdentityOnConnect: false }
  initialState: SourceState = { job: null, status: "idle" }

  // Every R2 key this Agent touches sits under its school's prefix (none for the Access host).
  private key(path: string) {
    return sourceScope(this.name).prefix + path
  }

  async onStart() {
    // Adopt the deployed v2 object's reservation without changing its name or ID.
    const job = await this.ctx.storage.get<NonNullable<SourceState["job"]>>("job")
    if (job) {
      if (!this.state.job) this.setState({ job, status: "queued" })
      await this.ctx.storage.delete("job")
    }
    if (this.state.job && active(this.state.status)) {
      await this.schedule(30, "checkStatus", this.state.job.id, { idempotent: true })
    }
  }

  shouldConnectionBeReadonly() {
    return true
  }

  validateStateChange(_next: SourceState, source: Connection | "server") {
    if (source !== "server") throw new Error("Preparation state is server-owned")
  }

  getStatus(id: string) {
    const { job, status, reason, title, progress } = this.state
    return job?.id === id ? { status, reason, title, progress, since: job.since } : null
  }

  async reconcile() {
    // Reconcile missed notifications and pre-Agent Workflows on reconnect.
    await this.ctx.blockConcurrencyWhile(async () => {
      const job = this.state.job
      if (!job) return
      if (await this.env.VIDEOS.head(this.key(`deleted/${job.id}`))) {
        this.finish("deleted")
      } else if (await this.env.VIDEOS.head(this.key(`${job.id}.mp4`))) {
        this.finish("complete")
      } else if (job.managed && !job.started && this.state.status === "queued") {
        const owner = (await this.ctx.storage.get<string>("owner"))!
        await this.env.VIDEOS.put(this.key(`jobs/${job.id}`), sourceScope(this.name).source)
        const limit = await (await admission(this.env)).enqueue(job.id, this.name, owner)
        this.setState({
          ...this.state,
          job: { ...job, started: !limit },
          status: limit ? "errored" : "queued",
        })
      } else if (job.started) {
        if (
          job.managed &&
          this.state.status === "queued" &&
          (await (await admission(this.env)).contains(job.id))
        )
          return
        let status: string
        try {
          // get() throws until admission creates the Workflow; a throw here would reset
          // this Agent (inside blockConcurrencyWhile) and drop every live connection.
          status = (await (await this.env.INGEST.get(job.id)).status()).status
        } catch (error) {
          if (job.managed && (await (await admission(this.env)).contains(job.id))) return
          throw error
        }
        if (["errored", "terminated"].includes(status))
          this.finish("errored", await this.failure(job.id))
        else if (status === "complete") this.finish("deleted")
      }
    })
  }

  // Terminal states keep the title, so a finished row still names its video.
  private finish(status: PreparationStatus, reason?: FailureReason) {
    this.setState({ ...this.state, status, reason, progress: undefined })
  }

  // slot: the downloader slot admission reserved, so this Agent can follow the attempt there.
  async report(id: string, status: PreparationStatus, reason?: FailureReason, slot?: number) {
    await this.ctx.blockConcurrencyWhile(async () => {
      // Ignore late callbacks from an older attempt; deletion always wins.
      if (this.state.job?.id !== id) return
      if (await this.env.VIDEOS.head(this.key(`deleted/${id}`))) status = "deleted"
      // Admission reports "errored" again without a reason after releasing the slot.
      if (status === "errored") reason ??= this.state.reason ?? (await this.failure(id))
      if (slot !== undefined) await this.ctx.storage.put("slot", { job: id, slot })
      // The downloader's own stage may already be ahead of a late callback.
      if (
        active(status) &&
        active(this.state.status) &&
        ACTIVE.indexOf(status) < ACTIVE.indexOf(this.state.status)
      )
        return
      this.setState({
        ...this.state,
        status,
        reason: status === "errored" ? reason : undefined,
        progress: active(status) ? this.state.progress : undefined,
      })
    })
    if (["checking", "downloading", "uploading"].includes(status))
      await this.scheduleEvery(2, "pollProgress", id)
  }

  // Follows the admitted attempt's stage and bytes in its downloader slot. The slot's token
  // fences the request, so a reused slot never reports another job's progress.
  async pollProgress(id: string) {
    const tracked = await this.ctx.storage.get<{ job: string; slot: number }>("slot")
    if (this.state.job?.id !== id || !active(this.state.status) || tracked?.job !== id) {
      for (const schedule of await this.listSchedules())
        if (schedule.callback === "pollProgress" && schedule.payload === id)
          await this.cancelSchedule(schedule.id)
      return
    }
    let update: Record<string, unknown>
    try {
      const response = await slotRequest(this.env, tracked.slot, "/progress", id)
      if (!response.ok) return void (await response.body?.cancel())
      update = await response.json()
    } catch {
      return // The next tick tries again; the Workflow still reports its own milestones.
    }
    await this.ctx.blockConcurrencyWhile(async () => {
      const stage = STAGES[String(update.stage)]
      const { job, status } = this.state
      if (!stage || job?.id !== id || !active(status)) return
      if (ACTIVE.indexOf(stage) < ACTIVE.indexOf(status)) return
      const bytes = count(update.bytes)
      this.setState({
        ...this.state,
        status: stage,
        title: typeof update.title === "string" && update.title ? update.title : this.state.title,
        progress:
          bytes === null
            ? undefined
            : {
                bytes,
                total: count(update.total),
                speed: count(update.speed),
                eta: count(update.eta),
                ...(update.stage === "processing" ? { processing: true } : {}),
              },
      })
    })
  }

  // A missed Workflow callback still leaves the downloader's message on the instance.
  private async failure(id: string) {
    try {
      return failureReason((await (await this.env.INGEST.get(id)).status()).error?.message)
    } catch {
      return undefined
    }
  }

  async checkStatus(id: string) {
    if (this.state.job?.id !== id || !active(this.state.status)) return
    // A runtime timeout/termination can bypass Workflow callbacks. Reconcile durably,
    // even with no browser connected; stop checking once this attempt is terminal.
    await this.reconcile()
    if (this.state.job?.id === id && active(this.state.status)) {
      await this.schedule(30, "checkStatus", id)
    }
  }

  prepare(source: string, owner: string): Promise<Preparation | { error: string; limit: Limit }> {
    return this.ctx.blockConcurrencyWhile(async () => {
      // Include older uploads, across every R2 page of this school, without migrating links.
      const { prefix } = sourceScope(this.name)
      let cursor: string | undefined
      do {
        const page = await listVideos(this.env.VIDEOS, prefix, cursor)
        for (const object of page.objects) {
          if (
            isVideoKey(object.key, prefix) &&
            videoURL(object.customMetadata?.source) === source
          ) {
            const id = object.key.slice(prefix.length, -4)
            if (!(await this.env.VIDEOS.head(this.key(`deleted/${id}`))))
              return { id, status: "saved", reused: true }
          }
        }
        cursor = page.truncated ? page.cursor : undefined
      } while (cursor)

      let job = this.state.status === "deleted" ? undefined : (this.state.job ?? undefined)
      if (job?.managed && (await (await admission(this.env)).contains(job.id)))
        return { id: job.id, status: "preparing", reused: true }
      if (this.state.status === "errored") job = undefined
      if (job?.started) {
        try {
          const instance = await this.env.INGEST.get(job.id)
          const { status } = await instance.status()
          if (!["complete", "errored", "terminated"].includes(status))
            return { id: job.id, status: "preparing", reused: true }
        } catch (error) {
          // Workflow history may expire; infrastructure failures must not start duplicates.
          if (!(error instanceof Error && error.message.includes("instance.not_found"))) throw error
        }
        job = undefined
      }
      const reused = Boolean(job)
      job = {
        ...(job ?? { id: crypto.randomUUID(), started: false, since: Date.now() }),
        managed: true,
      }
      // Reserve before creating: after an interrupted RPC, retry the same Workflow ID.
      await this.schedule(30, "checkStatus", job.id, { idempotent: true })
      // Keep staff identity out of the state broadcast to school-wide viewers.
      await this.ctx.storage.put("owner", owner)
      this.setState({ job, status: "queued", ...(reused ? { title: this.state.title } : {}) })
      // Resolve resumable job links to their source Agent without exposing arbitrary routing.
      await this.env.VIDEOS.put(this.key(`jobs/${job.id}`), source)
      const limit = await (await admission(this.env)).enqueue(job.id, this.name, owner)
      if (limit) {
        this.setState({ job, status: "errored" })
        return { error: LIMITS[limit], limit }
      }
      this.setState({ ...this.state, job: { ...job, started: true } })
      await this.schedule(30, "checkStatus", job.id, { idempotent: true })
      return { id: job.id, status: "preparing", reused }
    })
  }

  remove(id: string): Promise<void> {
    return this.ctx.blockConcurrencyWhile(async () => {
      // Keep a small tombstone so an old Workflow replay cannot restore a deleted copy.
      await this.env.VIDEOS.put(this.key(`deleted/${id}`), "")
      await this.env.VIDEOS.delete(this.key(`${id}.mp4`))
      if (this.state.job?.id === id) this.setState({ ...this.state, status: "deleted" })
    })
  }
}
