import { Container } from "@cloudflare/containers"
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers"
import { createRemoteJWKSet, jwtVerify } from "jose"
import { getAgentByName } from "agents"
import { byteRange, videoURL } from "./policy"
import {
  describeVideo,
  isVideoKey,
  listVideos,
  mediaPrefix,
  sourceScope,
  visibleSource,
} from "./library"
import { collections, staffUser, type Identity } from "./collections"
import {
  failureReason,
  type FailureReason,
  type VideoSource,
  type PreparationStatus,
} from "./video-source"
import { admission, slotRequest, MAX_STAFF_JOBS, type AdmissionAgent } from "./admission"
import { findSchool, schoolRequest, schoolSettings } from "./schools"
import { scimRequest } from "./scim"
import { platformRequest } from "./platform"
export { VideoSource } from "./video-source"
export { AdmissionAgent } from "./admission"

export interface Env {
  ASSETS: Pick<Fetcher, "fetch">
  DB: D1Database
  VIDEOS: R2Bucket
  DOWNLOADER: DurableObjectNamespace<Downloader>
  SOURCES: DurableObjectNamespace<VideoSource>
  ADMISSION: DurableObjectNamespace<AdmissionAgent>
  INGEST: Workflow<IngestParams>
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  VAULT_KEYS?: string
  PLATFORM_HOST?: string
  PLATFORM_ADMINS?: string
  SCHOOL_DOMAIN?: string
  LOCAL_DOWNLOADER_URL?: string
}

// Older executions have no live flag; Access-host jobs have no school.
type IngestParams = { url: string; live?: boolean; slot?: number; school?: string }

export class Downloader extends Container {
  defaultPort = 8080
  sleepAfter = "25m"

  constructor(ctx: DurableObjectState<{}>, env: Cloudflare.Env) {
    super(ctx, env)
    // The durable_object scheduling policy (Void can't upload any other Container once the Worker
    // has secrets) starts the named image from void.config.ts. @cloudflare/containers 0.3.7
    // never passes an image, so add it to every start of this object's container.
    const container = ctx.container!
    const image = container.images?.downloader
    if (!image) return
    ;(this as unknown as { container: typeof container }).container = new Proxy(container, {
      get(target, key) {
        if (key === "start")
          return (options?: Parameters<typeof target.start>[0]) =>
            target.start({ ...options, image } as Parameters<typeof target.start>[0])
        const value = Reflect.get(target, key, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
  }
}

export class Ingest extends WorkflowEntrypoint<Env, IngestParams> {
  async run(event: WorkflowEvent<IngestParams>, step: WorkflowStep) {
    // Keep the deployed Workflow payload compatible: no school means the unprefixed layout.
    const prefix = mediaPrefix(event.payload.school)
    const report = async (status: PreparationStatus, reason?: FailureReason) => {
      if (event.payload.live) {
        const agent = await getAgentByName<Cloudflare.Env & Env, VideoSource>(
          this.env.SOURCES,
          prefix + event.payload.url,
        )
        await agent.report(event.instanceId, status, reason)
      }
    }
    try {
      const result = await step.do(
        "Download and store private MP4",
        {
          timeout: "25 minutes",
          retries: { limit: 0, delay: "10 seconds" },
        },
        async () => {
          const key = `${prefix}${event.instanceId}.mp4`
          const tombstone = `${prefix}deleted/${event.instanceId}`
          if (await this.env.VIDEOS.head(tombstone)) return { deleted: true }
          // A replay after upload must not repeat an expensive download.
          if (await this.env.VIDEOS.head(key)) return { key }
          // A slot's downloader checks the link before downloading; the source Agent follows
          // its stage and bytes there. Older, unscheduled jobs have nothing to follow.
          await report(event.payload.slot !== undefined ? "checking" : "downloading")
          const localURL = import.meta.env?.DEV && this.env.LOCAL_DOWNLOADER_URL
          const request = new Request(localURL || "http://container/download", {
            method: "POST",
            body: JSON.stringify({ url: event.payload.url }),
            headers: { "Content-Type": "application/json" },
          })
          const response =
            event.payload.slot !== undefined
              ? await slotRequest(
                  this.env,
                  event.payload.slot,
                  "/download",
                  event.instanceId,
                  event.payload.url,
                )
              : localURL
                ? await fetch(request)
                : await this.env.DOWNLOADER.getByName(event.instanceId).fetch(request)
          if (!response.ok || !response.body)
            throw new Error(
              `Downloader returned HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`,
            )
          const length = Number(response.headers.get("Content-Length"))
          if (!Number.isSafeInteger(length) || length <= 0 || length > 500 * 1024 * 1024)
            throw new Error("Downloader returned an invalid media length.")
          await report("uploading")
          // Durable Object RPC loses the body's known-length marker required by R2.
          const { readable, writable } = new FixedLengthStream(length)
          await Promise.all([
            response.body.pipeTo(writable),
            this.env.VIDEOS.put(key, readable, {
              httpMetadata: { contentType: "video/mp4" },
              customMetadata: {
                source: event.payload.url,
                title: decodeURIComponent(response.headers.get("X-Video-Title") ?? ""),
                creator: decodeURIComponent(response.headers.get("X-Video-Creator") ?? ""),
                duration: response.headers.get("X-Video-Duration") ?? "",
              },
            }),
          ])
          // Deletion may have happened while the download/upload was in flight.
          if (await this.env.VIDEOS.head(tombstone)) {
            await this.env.VIDEOS.delete(key)
            return { deleted: true }
          }
          return { key }
        },
      )
      await step.do("Publish preparation status", () =>
        report(result.deleted ? "deleted" : "complete"),
      )
      return result
    } catch (error) {
      await report("errored", failureReason(String(error)))
      throw error
    }
  }
}

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()
const json = (body: unknown, status = 200) => Response.json(body, { status })

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx?: Pick<ExecutionContext, "access">,
  ): Promise<Response> {
    const headers = {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    }
    let response: Response
    try {
      let identity: Identity | null = null
      // A school's own hostname uses its Entra sign-in; other hosts keep Cloudflare Access.
      // The platform host always stays behind Access, even if a school row claimed it.
      const hostname = new URL(request.url).hostname
      const school = hostname === env.PLATFORM_HOST ? null : await findSchool(env.DB, hostname)
      // Entra's provisioning service authenticates with a SCIM token, not a session.
      if (school && /^\/scim\/v2(\/|$)/.test(new URL(request.url).pathname))
        return withHeaders(await scimRequest(request, env, school), request)
      if (school) {
        const result = await schoolRequest(request, env, school)
        if ("response" in result) return withHeaders(result.response, request)
        identity = result.identity
      } else if (import.meta.env?.DEV && ctx?.access?.aud === "yt4l-local") {
        // Vite removes this local identity path from production builds.
        const local = await ctx.access.getIdentity()
        if (local?.email) identity = { id: `local:${local.email}`, email: local.email }
      } else {
        if (
          !env.ACCESS_AUD ||
          env.ACCESS_AUD === "REPLACE" ||
          !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN ?? "")
        ) {
          return new Response("Cloudflare Access must be configured before use.", {
            status: 503,
            headers,
          })
        }
        const token = request.headers.get("Cf-Access-Jwt-Assertion")
        if (!token)
          return new Response("Sign in through Cloudflare Access.", {
            status: 401,
            headers,
          })
        const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`
        let keys = keySets.get(issuer)
        if (!keys) {
          keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))
          keySets.set(issuer, keys)
        }
        try {
          const { payload } = await jwtVerify(token, keys, { issuer, audience: env.ACCESS_AUD })
          // Service tokens remain useful for read-only live checks, but are not people.
          if (
            payload.sub &&
            typeof payload.email === "string" &&
            payload.email &&
            !payload.common_name
          )
            identity = { id: `${issuer}:${payload.sub}`, email: payload.email }
        } catch {
          return new Response("Invalid or expired access session.", {
            status: 401,
            headers,
          })
        }
      }
      // The platform console never reaches the library routes, so it can't open any media.
      response =
        env.PLATFORM_HOST && hostname === env.PLATFORM_HOST
          ? await platformRequest(request, env, identity)
          : await route(request, env, identity)
    } catch (error) {
      console.error("Request failed", error instanceof Error ? error.name : "Unknown error")
      response = json({ error: "Unable to complete this request. Please try again." }, 500)
    }
    return withHeaders(response, request)
  },
}

function withHeaders(response: Response, request: Request) {
  // Preserve the upgrade's webSocket through Void/Hono rather than cloning it away.
  if (response.status === 101) return response
  response = new Response(response.body, response)
  response.headers.set("Cache-Control", "private, no-store")
  response.headers.set("X-Content-Type-Options", "nosniff")
  response.headers.set(
    "Content-Security-Policy",
    // Explicit same-host WebSockets also work in browsers where 'self' excludes ws/wss.
    // Vite's React refresh preamble and HMR allowances remain development-only.
    `default-src 'self'; script-src 'self'${import.meta.env?.DEV ? " 'unsafe-inline'" : ""}; style-src 'self' 'unsafe-inline'; media-src 'self'; connect-src 'self' ${new URL(request.url).origin.replace(/^http/, "ws")}${import.meta.env?.DEV ? " ws: wss:" : ""}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  )
  response.headers.set("Referrer-Policy", "no-referrer")
  return response
}

const isAdmin = async (env: Env, identity: Identity | null) =>
  Boolean(identity && (await staffUser(env.DB, identity)).role === "admin")

async function route(request: Request, env: Env, identity: Identity | null): Promise<Response> {
  const url = new URL(request.url)
  // A school's staff only ever read and write under their school's prefix.
  const prefix = mediaPrefix(identity?.schoolId)
  const source = (link: string) =>
    getAgentByName<Cloudflare.Env & Env, VideoSource>(env.SOURCES, prefix + link)
  if (/^\/api\/(me|playlists|teams)(\/|$)/.test(url.pathname))
    return collections(request, env, identity)
  if (/^\/api\/school(\/|$)/.test(url.pathname)) {
    if (!identity) return json({ error: "Sign in with your school Microsoft account." }, 403)
    return schoolSettings(request, env, await staffUser(env.DB, identity))
  }
  const live = /^\/api\/jobs\/([a-f0-9-]{36})\/live$/.exec(url.pathname)
  if (live) {
    if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("WebSocket required", { status: 426 })
    if (request.headers.get("Origin") !== url.origin) return json({ error: "Invalid origin" }, 403)
    const mapping = await env.VIDEOS.get(`${prefix}jobs/${live[1]}`)
    const link = mapping && videoURL(await mapping.text())
    if (!link) return new Response("Preparation not found", { status: 404 })
    const agent = await source(link)
    await agent.reconcile()
    // Do not forward caller-controlled SDK routing headers into the Agent.
    const headers = new Headers({ Upgrade: "websocket" })
    for (const name of ["Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Protocol"])
      if (request.headers.has(name)) headers.set(name, request.headers.get(name)!)
    return agent.fetch(new Request(url.origin + url.pathname, { headers }))
  }
  if (request.method === "GET" && url.pathname === "/api/videos") {
    const cursor = url.searchParams.get("cursor") || undefined
    if (cursor && cursor.length > 2048) return json({ error: "Invalid library cursor" }, 400)
    const page = await listVideos(env.VIDEOS, prefix, cursor)
    const admin = await isAdmin(env, identity)
    const visible = await Promise.all(
      page.objects.map(async (object) =>
        isVideoKey(object.key, prefix) &&
        !(await env.VIDEOS.head(`${prefix}deleted/${object.key.slice(prefix.length, -4)}`))
          ? object
          : null,
      ),
    )
    return json({
      videos: visible
        .filter((object) => object !== null)
        .map((object) => describeVideo(object, admin)),
      cursor: page.truncated ? page.cursor : null,
    })
  }
  const libraryVideo = /^\/api\/videos\/([a-f0-9-]{36})$/.exec(url.pathname)
  if (libraryVideo && request.method === "GET") {
    if (await env.VIDEOS.head(`${prefix}deleted/${libraryVideo[1]}`))
      return json({ error: "Video deleted" }, 404)
    const object = await env.VIDEOS.head(`${prefix}${libraryVideo[1]}.mp4`)
    return object
      ? json(describeVideo(object, await isAdmin(env, identity)))
      : json({ error: "Video not found" }, 404)
  }
  if (libraryVideo && request.method === "DELETE") {
    if (request.headers.get("Origin") !== url.origin) return json({ error: "Invalid origin" }, 403)
    if (!(await isAdmin(env, identity)))
      return json({ error: "Only an administrator can permanently delete school videos." }, 403)
    const id = libraryVideo[1]
    const object = await env.VIDEOS.head(`${prefix}${id}.mp4`)
    if (!object && !(await env.VIDEOS.head(`${prefix}deleted/${id}`)))
      return json({ error: "Video not found" }, 404)
    const agent = await source(videoURL(object?.customMetadata?.source) ?? id)
    await agent.remove(id)
    return json({ deleted: true })
  }
  if (request.method === "GET" && url.pathname === "/api/jobs") {
    // Only the signed-in staff member's own outstanding jobs; service tokens have none.
    if (!identity) return json({ jobs: [], limit: MAX_STAFF_JOBS })
    const admin = await isAdmin(env, identity)
    const owned = await (await admission(env)).owned(identity.id)
    return json({
      jobs: owned
        .map(({ id, source }) => ({ id, ...sourceScope(source) }))
        .filter((job) => job.prefix === prefix)
        .map(({ id, source }) => ({ id, link: visibleSource(source, admin) })),
      limit: MAX_STAFF_JOBS,
    })
  }
  if (request.method === "POST" && url.pathname === "/api/jobs") {
    if (request.headers.get("Origin") !== url.origin) return json({ error: "Invalid origin" }, 403)
    if (!identity) return json({ error: "Sign in with your staff account to prepare videos." }, 403)
    if (!request.headers.get("Content-Type")?.startsWith("application/json"))
      return json({ error: "Expected JSON" }, 415)
    const body = await request.text()
    if (body.length > 2048) return json({ error: "Request too large" }, 413)
    let input
    try {
      input = JSON.parse(body)
    } catch {
      return json({ error: "Invalid JSON" }, 400)
    }
    const link = videoURL(input?.url)
    if (!link) return json({ error: "Enter a valid YouTube or Vimeo video link." }, 400)
    const preparation = await (await source(link)).prepare(link, identity.id)
    if ("error" in preparation) return json(preparation, 429)
    return json(preparation, preparation.status === "saved" ? 200 : 202)
  }
  const job = /^\/api\/jobs\/([a-f0-9-]{36})$/.exec(url.pathname)
  if (job && request.method === "GET") {
    if (await env.VIDEOS.head(`${prefix}deleted/${job[1]}`)) return json({ status: "deleted" })
    const saved = await env.VIDEOS.head(`${prefix}${job[1]}.mp4`)
    if (saved)
      return json({
        status: "complete",
        media: `/media/${job[1]}.mp4`,
        title: saved.customMetadata?.title || undefined,
      })
    const mapping = await env.VIDEOS.get(`${prefix}jobs/${job[1]}`)
    if (mapping) {
      const agent = await source(await mapping.text())
      await agent.reconcile()
      const current = await agent.getStatus(job[1])
      if (current) return json({ ...current, live: true })
    }
    // Every school job has a link; Workflow IDs are global, so never fall back across schools.
    if (prefix) return json({ error: "Preparation not found" }, 404)
    const instance = await env.INGEST.get(job[1])
    const status = await instance.status()
    return json({
      status: status.status === "complete" ? "deleted" : status.status,
      live: Boolean(await env.VIDEOS.head(`jobs/${job[1]}`)),
    })
  }
  const media = /^\/media\/([a-f0-9-]{36}\.mp4)$/.exec(url.pathname)
  if (media && ["GET", "HEAD"].includes(request.method)) {
    if (await env.VIDEOS.head(`${prefix}deleted/${media[1].slice(0, -4)}`))
      return new Response("Not found", { status: 404 })
    const metadata = await env.VIDEOS.head(prefix + media[1])
    if (!metadata) return new Response("Not found", { status: 404 })
    const rangeHeader = request.headers.get("Range")
    const range = rangeHeader ? byteRange(rangeHeader, metadata.size) : undefined
    if (range === null)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${metadata.size}` },
      })
    const headers = new Headers({
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Length": String(range?.length ?? metadata.size),
    })
    if (range)
      headers.set(
        "Content-Range",
        `bytes ${range.offset}-${range.offset + range.length - 1}/${metadata.size}`,
      )
    const object =
      request.method === "HEAD"
        ? null
        : await env.VIDEOS.get(prefix + media[1], range ? { range } : undefined)
    if (request.method === "GET" && !object) return new Response("Not found", { status: 404 })
    return new Response(object?.body ?? null, {
      status: range ? 206 : 200,
      headers,
    })
  }
  if (/^\/(api|media|scim)\//.test(url.pathname)) return new Response("Not found", { status: 404 })
  return env.ASSETS.fetch(request)
}
