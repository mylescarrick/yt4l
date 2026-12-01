import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { build } from "esbuild"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { afterAll, beforeAll, expect, it, vi } from "vitest"
import type { Preparation } from "../src/library"
import type { SourceState } from "../src/video-source"
import { migrateDatabase } from "./database"

let runtime: Miniflare
let downloader: Server
let release = () => {}
let gate = Promise.resolve()
let failNext = false
let downloadStarted = () => {}
// Holds slot claims, keeping an admitted job in "starting" before its Workflow exists.
let claimGate = Promise.resolve()
const slots = new Map<string, { job: string; busy: boolean; used: boolean }>()
const downloads: { slot: string; job: string }[] = []
const source = "https://www.youtube.com/watch?v=bgkC7Z7EVJM"
const legacySource = "https://www.youtube.com/watch?v=Legacy_1234"
const legacyId = "c1234567-1234-1234-1234-123456789012"
const headers = { Origin: "https://test", "Content-Type": "application/json" }
const sockets: { readyState: number; close: () => void }[] = []

beforeAll(async () => {
  downloader = createServer(async (request, response) => {
    let input = ""
    for await (const chunk of request) input += chunk
    const { slot, job } = JSON.parse(input)
    const current = slots.get(slot)
    if (request.url === "/progress") {
      if (!current || current.job !== job) {
        response.writeHead(409)
        response.end()
        return
      }
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end(
        JSON.stringify(
          current.busy
            ? {
                stage: "downloading",
                title: "Test video",
                bytes: 25,
                total: 100,
                speed: 5,
                eta: 15,
              }
            : {},
        ),
      )
      return
    }
    if (request.url === "/claim") {
      await claimGate
      if (current?.job !== job) {
        if (current?.busy) {
          response.writeHead(409)
          response.end()
          return
        }
        slots.set(slot, { job, busy: false, used: false })
      }
      response.end()
      return
    }
    if (request.url === "/release") {
      if (current && current.job === job) {
        if (current.busy) {
          response.writeHead(409)
          response.end()
          return
        }
        slots.delete(slot)
      }
      response.end()
      return
    }
    if (!current || current.job !== job || current.used) {
      response.writeHead(409)
      response.end()
      return
    }
    current.busy = current.used = true
    downloads.push({ slot, job })
    downloadStarted()
    await gate
    if (failNext) {
      failNext = false
      response.writeHead(422)
      response.end("Unavailable")
    } else {
      response.writeHead(200, { "Content-Length": "5", "X-Video-Title": "Test video" })
      response.end(new Uint8Array([8, 3, 20, 5, 14]))
    }
    current.busy = false
  })
  await new Promise<void>((resolve) => downloader.listen(0, "127.0.0.1", resolve))
  const { port } = downloader.address() as AddressInfo
  const bundle = await build({
    stdin: {
      contents: `
        import worker from "./src/index";
        import { AdmissionAgent, admission } from "./src/admission";
        export * from "./src/index";
        export class TestAdmission extends AdmissionAgent {
          constructor(ctx, env) {
            super(ctx, { ...env, INGEST: {
              get: env.INGEST.get.bind(env.INGEST),
              create: async (options) => {
                await env.INGEST.create(options);
                throw new Error("Simulated lost create response");
              },
            }});
          }
          evict() { this.ctx.abort("Simulated scheduler eviction"); }
        }
        export default { async fetch(request, env, ctx) {
          if (new URL(request.url).pathname === "/test/restart-admission") {
            try { await (await admission(env)).evict(); } catch {}
            return new Response("restarted");
          }
          if (request.headers.has("Test-Staff")) {
            ctx = { access: { aud: "yt4l-local", getIdentity: async () => ({ email: request.headers.get("Test-Staff") }) } };
          }
          return worker.fetch(request, env, ctx);
        }};
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
    },
    conditions: ["workerd", "browser"],
    mainFields: ["browser", "module", "main"],
    define: { "import.meta.env.DEV": "true" },
    external: ["cloudflare:*", "node:*"],
  })
  const options = {
    name: "preparation-test",
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-11-07",
    compatibilityFlags: ["nodejs_compat"],
    access: { aud: "yt4l-local", identity: { email: "teacher@example.test" } },
    durableObjects: {
      SOURCES: { className: "VideoSource", useSQLite: true },
      ADMISSION: { className: "TestAdmission", useSQLite: true },
    },
    workflows: { INGEST: { name: "preparation-test", className: "Ingest" } },
    r2Buckets: ["VIDEOS"],
    d1Databases: ["DB"],
    bindings: { LOCAL_DOWNLOADER_URL: `http://127.0.0.1:${port}/download` },
  }
  // Start the same namespace/class as the deployed raw DO, then upgrade its code.
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      ...options,
      workflows: {},
      durableObjects: { SOURCES: { className: "VideoSource", useSQLite: true } },
      script: `
      import { DurableObject } from "cloudflare:workers";
      export class VideoSource extends DurableObject {
        async seed(id) { await this.ctx.storage.put("job", { id, started: false }); }
      }
      export default { async fetch(request, env) {
        const { source, id } = await request.json();
        await env.SOURCES.getByName(source).seed(id);
        return new Response("seeded");
      }};
    `,
    }),
  )
  await runtime.dispatchFetch("https://test/seed", {
    method: "POST",
    body: JSON.stringify({ source: legacySource, id: legacyId }),
  })
  await runtime.setOptions(convertV4MiniflareOptions(options))
  await runtime.ready
  const db = await migrateDatabase(runtime)
  await db
    .prepare("INSERT INTO users (id, email, role) VALUES (?, ?, 'admin')")
    .bind("local:teacher@example.test", "teacher@example.test")
    .run()
}, 20_000)

afterAll(async () => {
  release()
  for (const socket of sockets) if (socket.readyState < 2) socket.close()
  await runtime?.dispose()
  await new Promise<void>((resolve) => downloader.close(() => resolve()))
})

async function prepare(url = source) {
  const response = await runtime.dispatchFetch("https://test/api/jobs", {
    method: "POST",
    headers,
    body: JSON.stringify({ url }),
  })
  expect([200, 202]).toContain(response.status)
  return (await response.json()) as Preparation
}

async function waitForStatus(id: string, status: string) {
  await vi.waitFor(
    async () => {
      const response = await runtime.dispatchFetch(`https://test/api/jobs/${id}`)
      expect(await response.json()).toMatchObject({ status })
    },
    { timeout: 15_000 },
  )
}

async function watch(id: string) {
  const response = await runtime.dispatchFetch(`https://test/api/jobs/${id}/live`, {
    headers: { Origin: "https://test", Upgrade: "websocket" },
  })
  expect(response.status).toBe(101)
  const socket = response.webSocket!
  const frames: { type: string; id?: string; state?: SourceState; error?: string }[] = []
  socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))))
  socket.accept()
  sockets.push(socket)
  return { socket, frames }
}

it("adopts a raw Durable Object reservation without changing its source identity or job ID", async () => {
  expect(await prepare(legacySource)).toEqual({ id: legacyId, status: "preparing", reused: true })
  await waitForStatus(legacyId, "complete")
  expect(await prepare(legacySource)).toEqual({ id: legacyId, status: "saved", reused: true })
  expect(
    (
      await runtime.dispatchFetch(`https://test/api/videos/${legacyId}`, {
        method: "DELETE",
        headers,
      })
    ).status,
  ).toBe(200)
}, 30_000)

it("pushes shared progress, rejects client mutations, and resynchronizes after reconnect", async () => {
  gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { id } = await prepare("https://youtu.be/LiveTest_12")
  const first = await watch(id)
  const second = await watch(id)
  // The Workflow reports the check; the Agent then follows the slot's real bytes.
  await vi.waitFor(
    () =>
      expect(second.frames).toContainEqual({
        type: "cf_agent_state",
        state: {
          job: { id, started: true, managed: true, since: expect.any(Number) },
          status: "downloading",
          title: "Test video",
          progress: { bytes: 25, total: 100, speed: 5, eta: 15 },
        },
      }),
    { timeout: 15_000 },
  )
  expect(second.frames.some((frame) => frame.state?.status === "checking")).toBe(true)
  first.socket.send(
    JSON.stringify({ type: "cf_agent_state", state: { job: null, status: "complete" } }),
  )
  for (const method of ["report", "prepare", "remove"]) {
    first.socket.send(JSON.stringify({ type: "rpc", id: method, method, args: [id, "complete"] }))
  }
  await vi.waitFor(() =>
    expect(first.frames.some((frame) => frame.type === "cf_agent_state_error")).toBe(true),
  )
  for (const method of ["report", "prepare", "remove"]) {
    await vi.waitFor(() =>
      expect(first.frames.some((frame) => frame.id === method && frame.error)).toBe(true),
    )
  }
  expect(
    first.frames.filter((frame) => frame.type === "cf_agent_state").at(-1)?.state?.status,
  ).toBe("downloading")
  release()
  for (const client of [first, second]) {
    await vi.waitFor(() =>
      expect(client.frames.some((frame) => frame.state?.status === "complete")).toBe(true),
    )
    expect(client.frames.some((frame) => frame.state?.status === "uploading")).toBe(true)
    // A finished job keeps its title but no stale progress.
    expect(client.frames.at(-1)?.state).toMatchObject({ title: "Test video" })
    expect(client.frames.at(-1)?.state?.progress).toBeUndefined()
  }
  first.socket.close()
  const reconnected = await watch(id)
  await vi.waitFor(() =>
    expect(reconnected.frames.some((frame) => frame.state?.status === "complete")).toBe(true),
  )
  await runtime.dispatchFetch(`https://test/api/videos/${id}`, { method: "DELETE", headers })
  await vi.waitFor(() =>
    expect(second.frames.some((frame) => frame.state?.status === "deleted")).toBe(true),
  )
}, 30_000)

it("joins concurrent URL variants, reuses the saved copy, and allows a fresh copy after deletion", async () => {
  gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const variants = [
    source,
    "https://youtu.be/bgkC7Z7EVJM?si=tracking",
    "https://www.youtube.com/shorts/bgkC7Z7EVJM",
    `${source}&t=90`,
  ]
  const submissions = await Promise.all(variants.map(prepare))
  const id = submissions[0].id
  expect(new Set(submissions.map((job) => job.id)).size).toBe(1)
  expect(submissions.every((job) => job.status === "preparing")).toBe(true)
  expect(submissions.filter((job) => !job.reused)).toHaveLength(1)
  release()
  await waitForStatus(id, "complete")
  expect(await prepare()).toEqual({ id, status: "saved", reused: true })
  const bucket = await runtime.getR2Bucket("VIDEOS")
  expect(
    (await bucket.list()).objects.filter((object) => object.key.endsWith(".mp4")),
  ).toHaveLength(1)
  const removed = await runtime.dispatchFetch(`https://test/api/videos/${id}`, {
    method: "DELETE",
    headers,
  })
  expect(removed.status).toBe(200)
  await waitForStatus(id, "deleted")
  expect((await runtime.dispatchFetch(`https://test/media/${id}.mp4`)).status).toBe(404)
  // Replaying the old Workflow must not resurrect its deleted media.
  const { INGEST: workflow } = await runtime.getBindings<{ INGEST: Workflow }>()
  const old = await workflow.get(id)
  await old.restart()
  await vi.waitFor(async () => expect(await old.status()).toMatchObject({ status: "complete" }))
  expect(await bucket.head(`${id}.mp4`)).toBeNull()
  const replacement = await prepare()
  expect(replacement.id).not.toBe(id)
  await waitForStatus(replacement.id, "complete")
  expect(
    (await bucket.list()).objects.filter((object) => object.key.endsWith(".mp4")),
  ).toHaveLength(1)
}, 30_000)

it("keeps a school's preparation, copy and deletion under its own prefix", async () => {
  // A Ridgeview session on Ridgeview's host; the Access host already saved the same source above.
  const db = await runtime.getD1Database("DB")
  const token = "ridgeview-session-token"
  const hash = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
  ).toString("base64url")
  await db.batch([
    db
      .prepare(
        "INSERT INTO schools (id, host, name, tenantId) VALUES ('ridgeview', 'ridgeview.test', 'Ridgeview', ?)",
      )
      .bind(crypto.randomUUID()),
    db
      .prepare(
        "INSERT INTO users (id, email, schoolId, role) VALUES ('entra:ridgeview:a', 'a@ridgeview.test', 'ridgeview', 'admin')",
      )
      .bind(),
    db
      .prepare(
        "INSERT INTO sessions (hash, schoolId, userId, expiresAt) VALUES (?, 'ridgeview', 'entra:ridgeview:a', ?)",
      )
      .bind(hash, Date.now() + 60_000),
  ])
  const ridgeview = (path: string, init: RequestInit = {}) =>
    runtime.dispatchFetch(`https://ridgeview.test${path}`, {
      ...init,
      headers: {
        Cookie: `__Host-yt4l-session=${token}`,
        Origin: "https://ridgeview.test",
        "Content-Type": "application/json",
      },
    } as never)
  const prepareAtRidgeview = async (url = source) =>
    (await (
      await ridgeview("/api/jobs", { method: "POST", body: JSON.stringify({ url }) })
    ).json()) as Preparation
  const pilot = await prepare()
  expect(pilot.status).toBe("saved")

  const first = await prepareAtRidgeview()
  expect(first).toMatchObject({ status: "preparing", reused: false })
  expect(first.id).not.toBe(pilot.id)
  await vi.waitFor(
    async () =>
      expect(await (await ridgeview(`/api/jobs/${first.id}`)).json()).toMatchObject({
        status: "complete",
      }),
    { timeout: 15_000 },
  )
  const bucket = await runtime.getR2Bucket("VIDEOS")
  expect(await bucket.head(`schools/ridgeview/${first.id}.mp4`)).not.toBeNull()
  expect(await bucket.head(`${first.id}.mp4`)).toBeNull()
  // Each side reuses only its own copy, and lists, plays and finds only its own media.
  expect(await prepareAtRidgeview()).toEqual({ id: first.id, status: "saved", reused: true })
  expect(await prepare()).toEqual({ id: pilot.id, status: "saved", reused: true })
  const ids = async (response: { json(): Promise<unknown> }) =>
    ((await response.json()) as { videos: { id: string }[] }).videos.map((video) => video.id)
  expect(await ids(await ridgeview("/api/videos"))).toEqual([first.id])
  expect(await ids(await runtime.dispatchFetch("https://test/api/videos"))).not.toContain(first.id)
  expect((await ridgeview(`/media/${pilot.id}.mp4`)).status).toBe(404)
  expect((await ridgeview(`/api/jobs/${pilot.id}`)).status).toBe(404)
  expect((await runtime.dispatchFetch(`https://test/media/${first.id}.mp4`)).status).toBe(404)
  expect((await ridgeview(`/media/${first.id}.mp4`)).status).toBe(200)

  // Deleting at Ridgeview leaves its tombstone in Ridgeview's prefix and the pilot copy untouched.
  expect((await ridgeview(`/api/videos/${first.id}`, { method: "DELETE" })).status).toBe(200)
  expect(await bucket.head(`schools/ridgeview/deleted/${first.id}`)).not.toBeNull()
  expect(await bucket.head(`schools/ridgeview/${first.id}.mp4`)).toBeNull()
  expect((await ridgeview(`/api/videos/${pilot.id}`, { method: "DELETE" })).status).toBe(404)
  expect(await bucket.head(`${pilot.id}.mp4`)).not.toBeNull()

  // Vimeo unlisted links retain their hash for preparation, never share school copies,
  // and expose the original only to school administrators.
  const vimeo = "https://vimeo.com/1226830834/abcdef1234"
  const canonical = "https://player.vimeo.com/video/1226830834?h=abcdef1234"
  const pilotVimeo = await prepare(vimeo)
  const schoolVimeo = await prepareAtRidgeview(vimeo)
  expect(schoolVimeo.id).not.toBe(pilotVimeo.id)
  await waitForStatus(pilotVimeo.id, "complete")
  await vi.waitFor(
    async () =>
      expect(await (await ridgeview(`/api/jobs/${schoolVimeo.id}`)).json()).toMatchObject({
        status: "complete",
      }),
    { timeout: 15_000 },
  )
  expect(
    (await bucket.head(`schools/ridgeview/${schoolVimeo.id}.mp4`))?.customMetadata?.source,
  ).toBe(canonical)
  expect(await prepareAtRidgeview(canonical)).toEqual({
    id: schoolVimeo.id,
    status: "saved",
    reused: true,
  })
  for (const [role, expected] of [
    ["admin", canonical],
    ["staff", "https://player.vimeo.com/video/1226830834"],
  ]) {
    await db.prepare("UPDATE users SET role = ? WHERE id = 'entra:ridgeview:a'").bind(role).run()
    expect(await (await ridgeview(`/api/videos/${schoolVimeo.id}`)).json()).toMatchObject({
      id: schoolVimeo.id,
      source: expected,
      media: `/media/${schoolVimeo.id}.mp4`,
    })
    expect(await (await ridgeview("/api/videos")).json()).toMatchObject({
      videos: [{ id: schoolVimeo.id, source: expected }],
    })
  }
}, 30_000)

it("allows a new preparation after failure without duplicating an active attempt", async () => {
  gate = new Promise<void>((resolve) => {
    release = resolve
  })
  failNext = true
  const other = "https://youtu.be/aqz-KE-bpKQ"
  const failed = await prepare(other)
  const client = await watch(failed.id)
  release()
  await vi.waitFor(
    () => expect(client.frames.some((frame) => frame.state?.status === "errored")).toBe(true),
    { timeout: 15_000 },
  )
  await waitForStatus(failed.id, "errored")
  let retry = failed
  await vi.waitFor(
    async () => {
      retry = await prepare(other)
      expect(retry.id).not.toBe(failed.id)
    },
    { timeout: 15_000 },
  )
  await waitForStatus(retry.id, "complete")
  expect(await prepare(other)).toEqual({ id: retry.id, status: "saved", reused: true })
}, 30_000)

it("keeps a deleted copy hidden when a late upload arrives", async () => {
  gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    downloadStarted = resolve
  })
  const url = "https://www.youtube.com/watch?v=Abcde_12-34"
  const { id } = await prepare(url)
  await started
  const bucket = await runtime.getR2Bucket("VIDEOS")
  // Model an already-visible upload while an older execution is still downloading.
  await bucket.put(`${id}.mp4`, "previous upload", { customMetadata: { source: url } })
  expect(
    (
      await runtime.dispatchFetch(`https://test/api/videos/${id}`, {
        method: "DELETE",
        headers,
      })
    ).status,
  ).toBe(200)
  const replacement = await prepare(url)
  expect(replacement.id).not.toBe(id)
  const current = await watch(replacement.id)
  release()
  const { INGEST } = await runtime.getBindings<{ INGEST: Workflow }>()
  const instance = await INGEST.get(id)
  await vi.waitFor(async () =>
    expect(await instance.status()).toMatchObject({ status: "complete" }),
  )
  expect(await bucket.head(`${id}.mp4`)).toBeNull()
  await waitForStatus(id, "deleted")
  expect((await runtime.dispatchFetch(`https://test/media/${id}.mp4`)).status).toBe(404)
  await waitForStatus(replacement.id, "complete")
  await vi.waitFor(() => expect(current.frames.at(-1)?.state?.status).toBe("complete"))
  expect(
    current.frames
      .filter((frame) => frame.state)
      .every((frame) => frame.state!.job?.id === replacement.id),
  ).toBe(true)
}, 30_000)

it("answers a status poll while a job is starting without resetting its live source", async () => {
  let releaseClaim = () => {}
  claimGate = new Promise<void>((resolve) => {
    releaseClaim = resolve
  })
  const { id } = await prepare("https://youtu.be/Starting_12")
  const client = await watch(id)
  await vi.waitFor(() => expect(client.frames.at(-1)?.state?.status).toBe("starting"), {
    timeout: 15_000,
  })
  const poll = await runtime.dispatchFetch(`https://test/api/jobs/${id}`)
  expect(poll.status).toBe(200)
  expect(await poll.json()).toMatchObject({ status: "starting", live: true })
  claimGate = Promise.resolve()
  releaseClaim()
  // The same connection keeps receiving progress, so the source was never reset.
  await vi.waitFor(() => expect(client.frames.at(-1)?.state?.status).toBe("complete"), {
    timeout: 15_000,
  })
}, 30_000)

it("pushes externally terminated status even when the Workflow cannot report it", async () => {
  gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { id } = await prepare("https://youtu.be/Timeout1234")
  const client = await watch(id)
  await vi.waitFor(
    () => expect(client.frames.some((frame) => frame.state?.status === "downloading")).toBe(true),
    { timeout: 15_000 },
  )
  const { INGEST } = await runtime.getBindings<{ INGEST: Workflow }>()
  await (await INGEST.get(id)).terminate()
  await vi.waitFor(
    () => expect(client.frames.some((frame) => frame.state?.status === "errored")).toBe(true),
    { timeout: 40_000 },
  )
  release()
}, 45_000)

it("bounds admission, retains busy terminated slots across restart, then drains FIFO into reused slots", async () => {
  await vi.waitFor(() => expect(slots.size).toBe(0), { timeout: 15_000 })
  gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const offset = downloads.length
  const submit = (n: number, staff = "queue@example.test") =>
    runtime.dispatchFetch("https://test/api/jobs", {
      method: "POST",
      headers: { ...headers, "Test-Staff": staff },
      body: JSON.stringify({ url: `https://youtu.be/Queue${String(n).padStart(6, "0")}` }),
    })
  const jobs: Preparation[] = []
  for (let n = 0; n < 3; n++) {
    const response = await submit(n)
    expect(response.status).toBe(202)
    jobs.push((await response.json()) as Preparation)
  }
  const refused = await submit(3)
  expect(refused.status).toBe(429)
  expect(await refused.json()).toMatchObject({
    limit: "staff",
    error: expect.stringContaining("3"),
  })
  // Each staff member lists only their own outstanding jobs, oldest first, with their links.
  const listed = async (staff: string) =>
    (await (
      await runtime.dispatchFetch("https://test/api/jobs", { headers: { "Test-Staff": staff } })
    ).json()) as { jobs: { id: string; link: string }[]; limit: number }
  expect(await listed("queue@example.test")).toEqual({
    jobs: jobs.map((job, n) => ({
      id: job.id,
      link: `https://www.youtube.com/watch?v=Queue${String(n).padStart(6, "0")}`,
    })),
    limit: 3,
  })
  expect((await listed("other@example.test")).jobs).toEqual([])
  expect(await (await submit(0)).json()).toMatchObject({ id: jobs[0].id, reused: true })
  await vi.waitFor(
    () =>
      expect(downloads.slice(offset).map((job) => job.job)).toEqual(
        jobs.slice(0, 2).map((job) => job.id),
      ),
    { timeout: 15_000 },
  )
  await waitForStatus(jobs[2].id, "queued")
  for (let n = 3; n < 20; n++) {
    const response = await submit(n, `staff${n}@example.test`)
    expect(response.status).toBe(202)
    jobs.push((await response.json()) as Preparation)
  }
  const full = await submit(20, "another@example.test")
  expect(full.status).toBe(429)
  expect(await full.json()).toMatchObject({ limit: "all" })
  const { INGEST } = await runtime.getBindings<{ INGEST: Workflow }>()
  await (await INGEST.get(jobs[0].id)).terminate()
  await runtime.dispatchFetch("https://test/test/restart-admission")
  // More than two scheduler ticks: a terminal Workflow isn't proof the downloader is idle.
  await new Promise((resolve) => setTimeout(resolve, 11_000))
  expect(downloads.slice(offset)).toHaveLength(2)
  expect(await (await submit(0)).json()).toMatchObject({ id: jobs[0].id, reused: true })
  const client = await watch(jobs[2].id)
  await vi.waitFor(() =>
    expect(client.frames.some((frame) => frame.state?.status === "queued")).toBe(true),
  )
  release()
  // Each slot needs two 5-second scheduler ticks per job, so 18 queued jobs take about 90s.
  await vi.waitFor(() => expect(downloads.slice(offset)).toHaveLength(20), { timeout: 120_000 })
  expect(downloads.slice(offset).map((job) => job.job)).toEqual(jobs.map((job) => job.id))
  expect(new Set(downloads.slice(offset).map((job) => job.slot))).toEqual(
    new Set(["slot-0", "slot-1"]),
  )
  await waitForStatus(jobs[19].id, "complete")
  await vi.waitFor(() =>
    expect(client.frames.some((frame) => frame.state?.status === "complete")).toBe(true),
  )
  expect(JSON.stringify(client.frames)).not.toContain("queue@example.test")
}, 180_000)
