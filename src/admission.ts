import { Agent, getAgentByName, type Connection } from "agents"
import type { Env } from "./index"
import type { PreparationStatus, VideoSource } from "./video-source"
import { sourceScope } from "./library"

export const SLOT_COUNT = 2
export const MAX_JOBS = 20
export const MAX_STAFF_JOBS = 3
// Slots are shared across schools; no school can hold more than half the queue.
export const MAX_SCHOOL_JOBS = 10
interface Job {
  id: string
  // The source Agent's name: the canonical URL, prefixed for a school.
  source: string
  user: string
  slot: number | null
  started: boolean
}
interface AdmissionState {
  jobs: Job[]
}
// Which bound refused a submission.
export type Limit = "staff" | "school" | "all"

export function admission(env: Env) {
  return getAgentByName<Cloudflare.Env & Env, AdmissionAgent>(env.ADMISSION, "school")
}

// Control requests are short. Never hold a scheduler invocation open for a download.
export async function slotRequest(env: Env, slot: number, path: string, job: string, url?: string) {
  const local = import.meta.env?.DEV && env.LOCAL_DOWNLOADER_URL
  const request = new Request(new URL(path, local || "http://container"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slot: `slot-${slot}`, job, ...(url ? { url } : {}) }),
    ...(path !== "/download" ? { signal: AbortSignal.timeout(10_000) } : {}),
  })
  return local ? fetch(request) : env.DOWNLOADER.getByName(`slot-${slot}`).fetch(request)
}

// Internal only: there is deliberately no HTTP/WebSocket route to this Agent.
export class AdmissionAgent extends Agent<Cloudflare.Env & Env, AdmissionState> {
  initialState: AdmissionState = { jobs: [] }
  private pumping: Promise<void> | null = null

  shouldConnectionBeReadonly() {
    return true
  }
  validateStateChange(_next: AdmissionState, source: Connection | "server") {
    if (source !== "server") throw new Error("Admission is server-owned")
  }
  async onStart() {
    await this.scheduleEvery(5, "pump")
  }

  // Returns the bound that refused the job, or null once it is queued.
  async enqueue(id: string, source: string, user: string): Promise<Limit | null> {
    // Install the wakeup BEFORE accepting work, so a crash cannot strand the backlog.
    await this.scheduleEvery(5, "pump")
    if (this.state.jobs.some((job) => job.id === id)) return null
    const school = sourceScope(source).school
    if (this.state.jobs.filter((job) => job.user === user).length >= MAX_STAFF_JOBS) return "staff"
    if (
      school &&
      this.state.jobs.filter((job) => sourceScope(job.source).school === school).length >=
        MAX_SCHOOL_JOBS
    )
      return "school"
    if (this.state.jobs.length >= MAX_JOBS) return "all"
    this.setState({ jobs: [...this.state.jobs, { id, source, user, slot: null, started: false }] })
    return null
  }

  async contains(id: string) {
    return this.state.jobs.some((job) => job.id === id)
  }

  // A staff member's own outstanding jobs, oldest first, with their source Agents' names.
  async owned(user: string) {
    return this.state.jobs
      .filter((job) => job.user === user)
      .map(({ id, source }) => ({ id, source }))
  }

  pump(): Promise<void> {
    if (this.pumping) return this.pumping
    this.pumping = this.dispatch().finally(() => {
      this.pumping = null
    })
    return this.pumping
  }

  private async report(job: Job, status: PreparationStatus) {
    const source = await getAgentByName<Cloudflare.Env & Env, VideoSource>(
      this.env.SOURCES,
      job.source,
    )
    await source.report(job.id, status, undefined, job.slot ?? undefined)
  }

  private async dispatch() {
    if (!this.state.jobs.length) return
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      if (this.state.jobs.some((job) => job.slot === slot)) continue
      const next = this.state.jobs.find((job) => job.slot === null)
      if (!next) break
      this.setState({
        jobs: this.state.jobs.map((job) => (job.id === next.id ? { ...job, slot } : job)),
      })
    }
    // Reconciliation survives a lost create response, failed callback, or Agent eviction.
    for (const job of this.state.jobs) {
      try {
        if (job.slot === null) continue
        if (!job.started) {
          await this.report(job, "starting")
          const claim = await slotRequest(this.env, job.slot, "/claim", job.id)
          await claim.body?.cancel()
          if (!claim.ok) continue
          try {
            const { school, source } = sourceScope(job.source)
            await this.env.INGEST.create({
              id: job.id,
              params: { url: source, live: true, slot: job.slot, ...(school ? { school } : {}) },
            })
          } catch (error) {
            // Creation may have succeeded before the response was lost. Never change ID.
            try {
              await (await this.env.INGEST.get(job.id)).status()
            } catch {
              throw error
            }
          }
          this.setState({
            jobs: this.state.jobs.map((item) =>
              item.id === job.id ? { ...item, started: true } : item,
            ),
          })
          continue
        }
        const { status } = await (await this.env.INGEST.get(job.id)).status()
        if (!["complete", "errored", "terminated"].includes(status)) continue
        // Workflow termination doesn't imply its subprocess or response stream stopped.
        // Python atomically revokes the admission token only when that request is idle.
        const released = await slotRequest(this.env, job.slot, "/release", job.id)
        await released.body?.cancel()
        if (!released.ok) continue
        const { prefix } = sourceScope(job.source)
        const deleted = await this.env.VIDEOS.head(`${prefix}deleted/${job.id}`)
        const saved = !deleted && (await this.env.VIDEOS.head(`${prefix}${job.id}.mp4`))
        await this.report(job, deleted ? "deleted" : saved ? "complete" : "errored")
        this.setState({ jobs: this.state.jobs.filter((item) => item.id !== job.id) })
      } catch {
        // Keep the reservation on uncertain infrastructure failures. Retry via the alarm,
        // never admit overlapping work because a heartbeat or RPC response was lost.
        console.error("Admission reconciliation failed; slot retained", job.id)
      }
    }
  }
}
