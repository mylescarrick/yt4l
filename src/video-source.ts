import { Agent, type Connection } from "agents"
import type { Env } from "./index"
import { isVideoKey, listVideos, sourceScope, type Preparation } from "./library"
import { videoURL } from "./policy"
import { admission } from "./admission"

export type PreparationStatus =
  | "idle"
  | "queued"
  | "starting"
  | "downloading"
  | "uploading"
  | "complete"
  | "errored"
  | "deleted"
export type FailureReason = "drm" | "restricted"
export interface SourceState {
  job: { id: string; started: boolean; managed?: boolean } | null
  status: PreparationStatus
  reason?: FailureReason
}

export const failureReason = (message = ""): FailureReason | undefined =>
  message.includes("DRM-protected")
    ? "drm"
    : message.includes("restricted by its owner")
      ? "restricted"
      : undefined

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
    if (
      this.state.job &&
      ["queued", "starting", "downloading", "uploading"].includes(this.state.status)
    ) {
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
    const { job, status, reason } = this.state
    return job?.id === id ? { status, reason } : null
  }

  async reconcile() {
    // Reconcile missed notifications and pre-Agent Workflows on reconnect.
    await this.ctx.blockConcurrencyWhile(async () => {
      const job = this.state.job
      if (!job) return
      if (await this.env.VIDEOS.head(this.key(`deleted/${job.id}`))) {
        this.setState({ job, status: "deleted" })
      } else if (await this.env.VIDEOS.head(this.key(`${job.id}.mp4`))) {
        this.setState({ job, status: "complete" })
      } else if (job.managed && !job.started && this.state.status === "queued") {
        const owner = (await this.ctx.storage.get<string>("owner"))!
        await this.env.VIDEOS.put(this.key(`jobs/${job.id}`), sourceScope(this.name).source)
        const accepted = await (await admission(this.env)).enqueue(job.id, this.name, owner)
        this.setState({
          job: { ...job, started: accepted },
          status: accepted ? "queued" : "errored",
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
          this.setState({ job, status: "errored", reason: await this.failure(job.id) })
        else if (status === "complete") this.setState({ job, status: "deleted" })
      }
    })
  }

  async report(id: string, status: PreparationStatus, reason?: FailureReason) {
    await this.ctx.blockConcurrencyWhile(async () => {
      // Ignore late callbacks from an older attempt; deletion always wins.
      if (this.state.job?.id !== id) return
      if (await this.env.VIDEOS.head(this.key(`deleted/${id}`))) status = "deleted"
      // Admission reports "errored" again without a reason after releasing the slot.
      if (status === "errored") reason ??= this.state.reason ?? (await this.failure(id))
      this.setState({ ...this.state, status, reason: status === "errored" ? reason : undefined })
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
    if (
      this.state.job?.id !== id ||
      !["queued", "starting", "downloading", "uploading"].includes(this.state.status)
    )
      return
    // A runtime timeout/termination can bypass Workflow callbacks. Reconcile durably,
    // even with no browser connected; stop checking once this attempt is terminal.
    await this.reconcile()
    if (
      this.state.job?.id === id &&
      ["queued", "starting", "downloading", "uploading"].includes(this.state.status)
    ) {
      await this.schedule(30, "checkStatus", id)
    }
  }

  prepare(source: string, owner: string): Promise<Preparation | { error: string }> {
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
      job = { ...(job ?? { id: crypto.randomUUID(), started: false }), managed: true }
      // Reserve before creating: after an interrupted RPC, retry the same Workflow ID.
      await this.schedule(30, "checkStatus", job.id, { idempotent: true })
      // Keep staff identity out of the state broadcast to school-wide viewers.
      await this.ctx.storage.put("owner", owner)
      this.setState({ job, status: "queued" })
      // Resolve resumable job links to their source Agent without exposing arbitrary routing.
      await this.env.VIDEOS.put(this.key(`jobs/${job.id}`), source)
      if (!(await (await admission(this.env)).enqueue(job.id, this.name, owner))) {
        this.setState({ job, status: "errored" })
        return {
          error:
            "Preparation queue is full (20 across yt4l, 10 for your school or 3 for your account). Try again after a job finishes.",
        }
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
