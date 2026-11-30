import { beforeEach, expect, it, vi } from "vitest"

vi.mock("@cloudflare/containers", () => ({ Container: class {} }))
vi.mock("cloudflare:workers", () => ({ WorkflowEntrypoint: class {}, DurableObject: class {} }))
vi.mock("agents", () => ({
  Agent: class {},
  getAgentByName: (namespace: { getByName: (name: string) => unknown }, name: string) =>
    namespace.getByName(name),
}))
vi.mock("jose", async () => {
  const actual = await vi.importActual<typeof import("jose")>("jose")
  const { publicKey, privateKey } = await actual.generateKeyPair("RS256")
  const jwk = await actual.exportJWK(publicKey)
  return {
    ...actual,
    createRemoteJWKSet: () => actual.createLocalJWKSet({ keys: [jwk] }),
    testKey: privateKey,
  }
})
import worker from "./index"
import { SignJWT } from "jose"

const id = "12345678-1234-1234-1234-123456789012"
const env = {
  // No school owns this host, so requests take the Cloudflare Access path.
  DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
  ACCESS_TEAM_DOMAIN: "school.cloudflareaccess.com",
  ACCESS_AUD: "school-app",
  ASSETS: { fetch: async () => new Response("private page") },
  VIDEOS: {
    head: async (key: string) => (key.startsWith("deleted/") ? null : { size: 100 }),
    get: async (_key: string, options?: { range: { offset: number; length: number } }) => {
      const bytes = Uint8Array.from({ length: 100 }, (_, i) => i)
      return {
        body: options
          ? bytes.slice(options.range.offset, options.range.offset + options.range.length)
          : bytes,
      }
    },
  },
  INGEST: {
    create: vi.fn(async () => ({})),
    get: async () => ({ status: async () => ({ status: "complete" }) }),
  },
  SOURCES: {
    getByName: () => ({ prepare: async () => ({ id, status: "preparing", reused: false }) }),
  },
} as unknown as Parameters<typeof worker.fetch>[1]

async function token(audience = "school-app", expiry = "5m") {
  const { testKey } = (await import("jose")) as unknown as {
    testKey: CryptoKey
  }
  return new SignJWT({ email: "teacher@example.edu" })
    .setSubject("teacher")
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer("https://school.cloudflareaccess.com")
    .setAudience(audience)
    .setExpirationTime(expiry)
    .sign(testKey)
}

async function request(path: string, init: RequestInit = {}, jwt?: string) {
  return worker.fetch(
    new Request(`https://class.example.edu${path}`, {
      ...init,
      headers: {
        "Cf-Access-Jwt-Assertion": jwt ?? (await token()),
        ...init.headers,
      },
    }),
    env,
  )
}

beforeEach(() => vi.clearAllMocks())

it("protects the page, API and video from missing, forged, expired and wrong-audience tokens", async () => {
  for (const path of ["/", `/api/jobs/${id}`, `/media/${id}.mp4`]) {
    for (const jwt of [
      "",
      "forged",
      await token("another-app"),
      await token("school-app", "-1s"),
    ]) {
      expect((await request(path, {}, jwt)).status).toBe(401)
    }
  }
  expect((await request("/")).status).toBe(200)
})

it("accepts only the local runtime Access audience in development, never a request header", async () => {
  const unsigned = new Request("http://localhost/", {
    headers: { "X-Dev-User": "teacher@example.test", "Cf-Access-Jwt-Assertion": "yt4l-local" },
  })
  for (const aud of ["yt4l-local", "another-app"]) {
    const response = await worker.fetch(unsigned, env, {
      access: { aud, getIdentity: async () => undefined },
    })
    expect(response.status).toBe(aud === "yt4l-local" ? 200 : 401)
  }
  expect((await worker.fetch(unsigned, env)).status).toBe(401)
  vi.stubEnv("DEV", false)
  try {
    expect(
      (
        await worker.fetch(unsigned, env, {
          access: { aud: "yt4l-local", getIdentity: async () => undefined },
        })
      ).status,
    ).toBe(401)
  } finally {
    vi.unstubAllEnvs()
  }
})

it("rejects cross-origin submission and invalid URLs, accepts a normal video", async () => {
  const init = {
    method: "POST",
    headers: {
      Origin: "https://class.example.edu",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ url: "https://youtu.be/Abcde_12-34" }),
  }
  expect(
    (
      await request("/api/jobs", {
        ...init,
        headers: { ...init.headers, Origin: "https://evil.test" },
      })
    ).status,
  ).toBe(403)
  expect(
    (
      await request("/api/jobs", {
        ...init,
        body: JSON.stringify({ url: "http://localhost/" }),
      })
    ).status,
  ).toBe(400)
  const response = await request("/api/jobs", init)
  expect(response.status).toBe(202)
  expect(await response.json()).toMatchObject({
    id: expect.stringMatching(/^[a-f0-9-]{36}$/),
  })
})

it("serves exact private byte ranges and reports unsatisfiable ranges", async () => {
  const response = await request(`/media/${id}.mp4`, {
    headers: { Range: "bytes=13-17" },
  })
  expect(response.status).toBe(206)
  expect(response.headers.get("Content-Range")).toBe("bytes 13-17/100")
  expect(response.headers.get("Cache-Control")).toBe("private, no-store")
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([13, 14, 15, 16, 17])
  expect((await request(`/media/${id}.mp4`, { headers: { Range: "bytes=100-" } })).status).toBe(416)
  const head = await request(`/media/${id}.mp4`, { method: "HEAD" })
  expect(head.headers.get("Content-Length")).toBe("100")
  expect(await head.text()).toBe("")
})
