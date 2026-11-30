import { globSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { afterAll, beforeAll, expect, it } from "vitest"
import { migrateDatabase } from "./database"

let runtime: Miniflare
let token: string
let other: string
let service: string
let renamed: string
const id = "12345678-1234-1234-1234-123456789012"

beforeAll(async () => {
  // Exercise the deployable bundle and its asset routing, not just the source handler.
  const config = JSON.parse(readFileSync("dist/ssr/wrangler.json", "utf8"))
  const { privateKey, publicKey } = await generateKeyPair("RS256")
  const jwk = await exportJWK(publicKey)
  const sign = (claims: Record<string, string>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer("https://test.cloudflareaccess.com")
      .setAudience("test-aud")
      .setExpirationTime("5m")
      .sign(privateKey)
  token = await sign({ sub: "alice", email: "alice@example.test" })
  other = await sign({ sub: "bob", email: "bob@example.test" })
  renamed = await sign({ sub: "alice", email: "renamed@example.test" })
  service = await sign({ sub: "service", common_name: "test-service" })
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      name: config.name,
      modules: [config.main, ...globSync("assets/**/*.js", { cwd: "dist/ssr" })].map((path) => ({
        type: "ESModule" as const,
        path: resolve("dist/ssr", path),
      })),
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      // Production must reject unsigned requests even with a local Access identity.
      access: { aud: "yt4l-local", identity: { email: "teacher@example.test" } },
      assets: {
        directory: resolve("dist/ssr", config.assets.directory),
        binding: config.assets.binding,
        run_worker_first: config.assets.run_worker_first,
        routerConfig: { has_user_worker: true },
      },
      durableObjects: {
        DOWNLOADER: { className: "Downloader", useSQLite: true },
        SOURCES: { className: "VideoSource", useSQLite: true },
        ADMISSION: { className: "AdmissionAgent", useSQLite: true },
      },
      workflows: { INGEST: { name: "yt4l-ingest", className: "Ingest" } },
      r2Buckets: ["VIDEOS"],
      d1Databases: ["DB"],
      bindings: { ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com", ACCESS_AUD: "test-aud" },
      outboundService: (request) => {
        if (request.url !== "https://test.cloudflareaccess.com/cdn-cgi/access/certs")
          throw new Error("Unexpected network request")
        return Response.json({ keys: [jwk] })
      },
    }),
  )
  await runtime.ready
  const db = await migrateDatabase(runtime)
  await db
    .prepare("INSERT INTO users (id, email, role) VALUES (?, ?, 'admin')")
    .bind("https://test.cloudflareaccess.com:alice", "alice@example.test")
    .run()
}, 20_000)

afterAll(async () => {
  await runtime?.dispose()
})

it("keeps built assets and R2 playback private through Void", async () => {
  const headers = { "Cf-Access-Jwt-Assertion": token }
  const html = readFileSync("dist/client/index.html", "utf8")
  const js = html.match(/src="([^"]+\.js)"/)![1]
  const css = html.match(/href="([^"]+\.css)"/)![1]
  for (const path of [
    "/",
    js,
    css,
    "/api/videos",
    "/api/me",
    "/api/playlists",
    "/api/teams",
    `/api/videos/${id}`,
    `/api/jobs/${id}`,
    `/api/jobs/${id}/live`,
    `/media/${id}.mp4`,
  ]) {
    for (const jwt of ["", "forged"]) {
      const response = await runtime.dispatchFetch(`https://test${path}`, {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      })
      expect(response.status, path).toBe(401)
    }
  }
  for (const [path, type] of [
    ["/", "text/html"],
    [js, "javascript"],
    [css, "text/css"],
  ]) {
    const response = await runtime.dispatchFetch(`https://test${path}`, { headers })
    expect(response.status, path).toBe(200)
    expect(response.headers.get("Content-Type")).toContain(type)
    expect(response.headers.get("Cache-Control")).toBe("private, no-store")
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self';")
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "connect-src 'self' wss://test;",
    )
    expect(await response.text()).not.toBe("")
  }
  const bucket = await runtime.getR2Bucket("VIDEOS")
  await bucket.put(`${id}.mp4`, new Uint8Array([3, 8, 17, 41, 29, 5, 13]))
  const response = await runtime.dispatchFetch(`https://test/media/${id}.mp4`, {
    headers: { ...headers, Range: "bytes=2-4" },
  })
  expect(response.status).toBe(206)
  expect(response.headers.get("Content-Range")).toBe("bytes 2-4/7")
  expect(response.headers.get("Cache-Control")).toBe("private, no-store")
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([17, 41, 29])
})

it("lists private video metadata, supports legacy copies, and paginates without losing videos", async () => {
  const bucket = await runtime.getR2Bucket("VIDEOS")
  const headers = { "Cf-Access-Jwt-Assertion": token }
  await bucket.put(`${id}.mp4`, "video", {
    customMetadata: {
      title: "Light & colour — 光",
      creator: "Science",
      duration: "73.5",
      source: "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    },
  })
  const ids = Array.from(
    { length: 101 },
    (_, i) => `aaaaaaaa-aaaa-aaaa-aaaa-${String(i).padStart(12, "0")}`,
  )
  await Promise.all(ids.map((key) => bucket.put(`${key}.mp4`, "legacy")))
  await bucket.put("unrelated.json", "{}")
  // A school's copies sit under its prefix and never reach the Access host's library.
  const schoolCopy = "cccccccc-cccc-cccc-cccc-cccccccccccc"
  await bucket.put(`schools/ridgeview/${schoolCopy}.mp4`, "school")
  const all: { id: string; title: string; duration: number | null }[] = []
  let cursor: string | null = null
  do {
    const response = await runtime.dispatchFetch(
      `https://test/api/videos${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
      { headers },
    )
    expect(response.status).toBe(200)
    const page = (await response.json()) as { videos: typeof all; cursor: string | null }
    expect(page.videos.length).toBeLessThanOrEqual(100)
    all.push(...page.videos)
    cursor = page.cursor
  } while (cursor)
  expect(new Set(all.map((video) => video.id)).size).toBe(102)
  expect(all).toHaveLength(102)
  expect(
    (await runtime.dispatchFetch(`https://test/api/videos/${schoolCopy}`, { headers })).status,
  ).toBe(404)
  expect(all.find((video) => video.id === id)).toMatchObject({
    title: "Light & colour — 光",
    duration: 73.5,
  })
  expect(all.find((video) => video.id === ids[0])).toMatchObject({
    title: "Saved video · aaaaaaaa",
    duration: null,
  })
  const detail = await runtime.dispatchFetch(`https://test/api/videos/${id}`, { headers })
  expect(await detail.json()).toMatchObject({ id, creator: "Science", media: `/media/${id}.mp4` })
  const missing = await runtime.dispatchFetch(
    "https://test/api/videos/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    { headers },
  )
  expect(missing.status).toBe(404)
})

it("authenticates live upgrades through Void and rejects missing or cross-site origins", async () => {
  const bucket = await runtime.getR2Bucket("VIDEOS")
  await bucket.put(`jobs/${id}`, "https://www.youtube.com/watch?v=bgkC7Z7EVJM")
  const path = `https://test/api/jobs/${id}/live`
  for (const jwt of ["", "forged", token]) {
    for (const origin of ["", "https://evil.test", "https://test"]) {
      if (jwt === token && origin === "https://test") continue
      const response = await runtime.dispatchFetch(path, {
        headers: { Upgrade: "websocket", Origin: origin, "Cf-Access-Jwt-Assertion": jwt },
      })
      expect(response.status).toBe(jwt === token ? 403 : 401)
    }
  }
  const response = await runtime.dispatchFetch(path, {
    headers: { Upgrade: "websocket", Origin: "https://test", "Cf-Access-Jwt-Assertion": token },
  })
  expect(response.status).toBe(101)
  expect(response.webSocket).not.toBeNull()
  response.webSocket!.accept()
  response.webSocket!.close()
})

it("reuses older copies across library pages and protects deletion behind Access and same-origin checks", async () => {
  const bucket = await runtime.getR2Bucket("VIDEOS")
  const lastId = "ffffffff-ffff-ffff-ffff-ffffffffffff"
  const source = "https://www.youtube.com/watch?v=bgkC7Z7EVJM"
  await bucket.put(`${lastId}.mp4`, "legacy video", { customMetadata: { source } })
  const headers = {
    "Cf-Access-Jwt-Assertion": token,
    Origin: "https://test",
    "Content-Type": "application/json",
  }
  const prepare = () =>
    runtime.dispatchFetch("https://test/api/jobs", {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://youtu.be/bgkC7Z7EVJM?si=tracking" }),
    })
  expect(await (await prepare()).json()).toEqual({ id: lastId, status: "saved", reused: true })
  for (const forbiddenHeaders of [
    { ...headers, "Cf-Access-Jwt-Assertion": "" },
    { ...headers, Origin: "https://evil.test" },
  ]) {
    const response = await runtime.dispatchFetch(`https://test/api/videos/${lastId}`, {
      method: "DELETE",
      headers: forbiddenHeaders,
    })
    expect([401, 403]).toContain(response.status)
    expect(await bucket.head(`${lastId}.mp4`)).not.toBeNull()
  }
  const deleteCopy = () =>
    runtime.dispatchFetch(`https://test/api/videos/${lastId}`, { method: "DELETE", headers })
  expect((await deleteCopy()).status).toBe(200)
  expect((await deleteCopy()).status).toBe(200)
  expect(await bucket.head(`${lastId}.mp4`)).toBeNull()
  expect(await bucket.head(`${id}.mp4`)).not.toBeNull()
  for (const path of [`/api/videos/${lastId}`, `/media/${lastId}.mp4`]) {
    expect((await runtime.dispatchFetch(`https://test${path}`, { headers })).status).toBe(404)
  }
  expect(
    await (await runtime.dispatchFetch(`https://test/api/jobs/${lastId}`, { headers })).json(),
  ).toMatchObject({ status: "deleted" })
})

function call(jwt: string, path: string, method = "GET", body?: unknown, origin = "https://test") {
  return runtime.dispatchFetch(`https://test${path}`, {
    method,
    headers: {
      "Cf-Access-Jwt-Assertion": jwt,
      Origin: origin,
      "Content-Type": "application/json",
      "Cf-Access-Authenticated-User-Email": "alice@example.test",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

it("keeps service identities read-only and restricts permanent deletion to explicit admins", async () => {
  expect(await (await call(other, "/api/me")).json()).toMatchObject({
    email: "bob@example.test",
    role: "staff",
  })
  for (const jwt of [other, service]) {
    expect((await call(jwt, `/media/${id}.mp4`)).status).toBe(200)
    expect((await call(jwt, `/api/videos/${id}`, "DELETE")).status).toBe(403)
  }
  for (const path of ["/api/me", "/api/playlists", "/api/teams"])
    expect((await call(service, path)).status).toBe(403)
  expect(
    (await call(service, "/api/jobs", "POST", { url: "https://youtu.be/bgkC7Z7EVJM" })).status,
  ).toBe(403)
  expect(await (await call(token, "/api/me")).json()).toMatchObject({ role: "admin" })

  // A Vimeo unlisted hash grants access to the original, so only admins receive it.
  const vimeo = "00000000-0000-0000-0000-000000000000"
  const source = "https://player.vimeo.com/video/1226830834"
  await (
    await runtime.getR2Bucket("VIDEOS")
  ).put(`${vimeo}.mp4`, "vimeo", {
    customMetadata: { source: `${source}?h=b2516fa755` },
  })
  for (const [jwt, expected] of [
    [token, `${source}?h=b2516fa755`],
    [other, source],
    [service, source],
  ]) {
    expect(await (await call(jwt, `/api/videos/${vimeo}`)).json()).toMatchObject({
      source: expected,
      title: "Saved video · 1226830834",
    })
    const { videos } = (await (await call(jwt, "/api/videos")).json()) as {
      videos: { id: string; source: string }[]
    }
    expect(videos.find((video) => video.id === vimeo)?.source).toBe(expected)
  }
  await (await runtime.getR2Bucket("VIDEOS")).delete(`${vimeo}.mp4`)
})

it("keeps personal playlists private, atomically orders items, and never deletes media with a playlist", async () => {
  const second = "dddddddd-dddd-dddd-dddd-dddddddddddd"
  const bucket = await runtime.getR2Bucket("VIDEOS")
  await bucket.put(`${second}.mp4`, "second video")
  const created = await call(other, "/api/playlists", "POST", { name: "  Physics lesson  " })
  expect(created.status).toBe(201)
  const { id: list } = (await created.json()) as { id: string }
  const path = `/api/playlists/${list}`
  const edit = {
    name: "Light",
    description: "Compare the two examples",
    revision: 0,
    videoIds: [second, id],
  }
  // Even the school administrator does not gain access to private playlists.
  expect((await call(token, path)).status).toBe(404)
  expect((await call(token, path, "PUT", edit)).status).toBe(409)
  expect((await call(token, path, "DELETE")).status).toBe(404)
  expect(await (await call(token, "/api/playlists")).json()).not.toContainEqual(
    expect.objectContaining({ id: list }),
  )
  expect((await call(other, path, "PUT", edit, "https://evil.test")).status).toBe(403)
  expect((await call(other, path, "PUT", { ...edit, videoIds: [id, id] })).status).toBe(400)
  expect((await call(other, path, "PUT", edit)).status).toBe(200)
  const contenders = await Promise.all([
    call(other, path, "PUT", { ...edit, revision: 1, videoIds: [id, second] }),
    call(other, path, "PUT", { ...edit, name: "Other edit", revision: 1, videoIds: [second] }),
  ])
  expect(contenders.map((response) => response.status).sort()).toEqual([200, 409])
  const saved = (await (await call(other, path)).json()) as {
    revision: number
    items: { id: string }[]
  }
  expect(saved.revision).toBe(2)
  expect(saved.items.map((item) => item.id)).toEqual(
    contenders[0].status === 200 ? [id, second] : [second],
  )
  // Tombstones, not merely object presence, determine availability.
  await bucket.put(`deleted/${second}`, "deleted")
  const unavailable = (await (await call(other, path)).json()) as { items: unknown[] }
  expect(unavailable.items).toContainEqual({ id: second, video: null })
  expect((await call(other, path, "DELETE")).status).toBe(200)
  expect((await call(other, path)).status).toBe(404)
  expect(await bucket.head(`${id}.mp4`)).not.toBeNull()
  expect(await bucket.head(`${second}.mp4`)).not.toBeNull()
})

it("enforces team roles, revokes access immediately, and preserves ownership after the creator leaves", async () => {
  await call(other, "/api/me")
  const team = (await (await call(token, "/api/teams", "POST", { name: "Science" })).json()) as {
    id: string
  }
  const members = `/api/teams/${team.id}/members`
  expect((await call(other, members)).status).toBe(404)
  expect(
    (await call(token, members, "PUT", { email: "alice@example.test", role: "remove" })).status,
  ).toBe(403)
  expect(
    (await call(token, members, "PUT", { email: "alice@example.test", role: "viewer" })).status,
  ).toBe(403)
  expect(
    (await call(token, members, "PUT", { email: "bob@example.test", role: "viewer" })).status,
  ).toBe(200)
  const created = await call(token, "/api/playlists", "POST", {
    name: "Team lesson",
    teamId: team.id,
  })
  expect(created.status).toBe(201)
  const list = (await created.json()) as { id: string }
  const path = `/api/playlists/${list.id}`
  const edit = { name: "Updated team lesson", description: "", revision: 0, videoIds: [id] }
  expect(await (await call(other, path)).json()).toMatchObject({
    canEdit: false,
    teamId: team.id,
    ownerId: null,
  })
  expect((await call(other, path, "PUT", edit)).status).toBe(409)
  expect((await call(other, path, "DELETE")).status).toBe(404)
  expect(
    (await call(other, "/api/playlists", "POST", { name: "Not allowed", teamId: team.id })).status,
  ).toBe(404)
  expect(
    (await call(other, members, "PUT", { email: "bob@example.test", role: "owner" })).status,
  ).toBe(404)
  expect(
    (await call(token, members, "PUT", { email: "bob@example.test", role: "editor" })).status,
  ).toBe(200)
  expect((await call(other, path, "PUT", edit)).status).toBe(200)
  expect(
    (await call(token, members, "PUT", { email: "bob@example.test", role: "remove" })).status,
  ).toBe(200)
  expect((await call(other, path)).status).toBe(404)
  expect((await call(other, path, "PUT", { ...edit, revision: 1 })).status).toBe(409)
  expect((await call(other, `/media/${id}.mp4`)).status).toBe(200)
  expect(
    (await call(token, members, "PUT", { email: "bob@example.test", role: "owner" })).status,
  ).toBe(200)
  // A verified email change retains Access-subject identity and all ownership.
  expect(await (await call(renamed, "/api/me")).json()).toMatchObject({
    id: "https://test.cloudflareaccess.com:alice",
    email: "renamed@example.test",
  })
  expect(
    (await call(other, members, "PUT", { email: "renamed@example.test", role: "remove" })).status,
  ).toBe(200)
  expect((await call(renamed, path)).status).toBe(404)
  expect(await (await call(other, path)).json()).toMatchObject({
    name: "Updated team lesson",
    canEdit: true,
  })
  expect((await call(other, path, "DELETE")).status).toBe(200)
  expect(await (await runtime.getR2Bucket("VIDEOS")).head(`${id}.mp4`)).not.toBeNull()
})
