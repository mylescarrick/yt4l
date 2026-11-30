import { globSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createHash } from "node:crypto"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { afterAll, beforeAll, expect, it } from "vitest"
import { migrateDatabase } from "./database"

// A school's own Entra sign-in, end to end through the built bundle, with Microsoft mocked.
const tenant = "3b951541-2eca-412c-9d5f-ffb43008c700"
const clientId = "9a7d2c54-1e3b-4f06-8c2d-5b7e1a0f3c88"
const science = "11111111-2222-3333-4444-555555555555"
const setupToken = "setup-token-for-ridgeview"
const admin = "aaaaaaaa-0000-0000-0000-000000000001"
const teacher = "bbbbbbbb-0000-0000-0000-000000000002"
let runtime: Miniflare
let sign: (claims: Record<string, unknown>, issuerTenant?: string) => Promise<string>
// A Cloudflare Access assertion for the platform host.
let access: (claims: Record<string, string>) => Promise<string>
// The next ID token Microsoft's token endpoint returns for an authorization code.
let next: { claims: Record<string, unknown>; issuerTenant?: string }
// Whether Microsoft Graph answers the signer's /me/memberOf call.
let graphUp = true
// The scope sign-in last redeemed its authorization code with.
let redeemed = ""
let db: Awaited<ReturnType<typeof migrateDatabase>>

beforeAll(async () => {
  const config = JSON.parse(readFileSync("dist/ssr/wrangler.json", "utf8"))
  const { privateKey, publicKey } = await generateKeyPair("RS256")
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }
  sign = (claims, issuerTenant = tenant) =>
    new SignJWT({ tid: issuerTenant, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://login.microsoftonline.com/${issuerTenant}/v2.0`)
      .setAudience(clientId)
      .setExpirationTime("5m")
      .sign(privateKey)
  access = (claims) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer("https://test.cloudflareaccess.com")
      .setAudience("test-aud")
      .setExpirationTime("5m")
      .sign(privateKey)
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      name: config.name,
      modules: [config.main, ...globSync("assets/**/*.js", { cwd: "dist/ssr" })].map((path) => ({
        type: "ESModule" as const,
        path: resolve("dist/ssr", path),
      })),
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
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
      bindings: {
        ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com",
        ACCESS_AUD: "test-aud",
        PLATFORM_HOST: "platform.example.test",
        PLATFORM_ADMINS: "Ops@example.test, other-ops@example.test",
        SCHOOL_DOMAIN: "example.test",
        VAULT_KEYS: JSON.stringify({
          active: "k1",
          keys: { k1: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64") },
        }),
      },
      outboundService: async (request) => {
        const url = new URL(request.url)
        if (url.href === "https://test.cloudflareaccess.com/cdn-cgi/access/certs")
          return Response.json({ keys: [jwk] })
        if (url.pathname.endsWith("/v2.0/.well-known/openid-configuration"))
          return url.pathname.startsWith("/newschool.example/")
            ? Response.json({ issuer: `https://login.microsoftonline.com/${tenant}/v2.0` })
            : new Response(null, { status: 400 })
        if (url.href === `https://login.microsoftonline.com/${tenant}/discovery/v2.0/keys`)
          return Response.json({ keys: [jwk] })
        if (url.origin === "https://graph.microsoft.com") {
          // yt4l asks only for the claim's groups by ID, never the signer's other groups.
          expect(url.pathname).toBe("/v1.0/groups")
          expect(url.searchParams.get("$filter")).toBe(`id in ('${science}')`)
          expect(request.headers.get("Authorization")).toBe("Bearer graph")
          if (!graphUp) return new Response(null, { status: 503 })
          return Response.json({ value: [{ id: science, displayName: "Science Faculty" }] })
        }
        if (url.href !== `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`)
          throw new Error(`Unexpected network request to ${url.href}`)
        const form = new URLSearchParams(await request.text())
        if (form.get("client_id") !== clientId)
          return Response.json({ error_codes: [700016] }, { status: 400 })
        if (form.get("grant_type") === "client_credentials")
          return form.get("client_secret") === "good-secret"
            ? Response.json({ access_token: "app" })
            : Response.json(
                { error_codes: [7000215], error_description: "AADSTS7000215: Invalid secret." },
                { status: 401 },
              )
        expect(form.get("code_verifier")).toBeTruthy()
        redeemed = form.get("scope") ?? ""
        return Response.json({
          id_token: await sign(next.claims, next.issuerTenant),
          access_token: "graph",
        })
      },
    }),
  )
  await runtime.ready
  db = await migrateDatabase(runtime)
  const hash = createHash("sha256").update(setupToken).digest("base64url")
  await db.batch([
    db
      .prepare("INSERT INTO schools (id, host, name, tenantId) VALUES (?, ?, ?, ?)")
      .bind("ridgeview", "ridgeview.example.test", "Ridgeview School", tenant),
    db
      .prepare("INSERT INTO schools (id, host, name, tenantId) VALUES (?, ?, ?, ?)")
      .bind("other", "other.example.test", "Other School", tenant),
    db
      .prepare("INSERT INTO setup_links (hash, schoolId, email, expiresAt) VALUES (?, ?, ?, ?)")
      .bind(hash, "ridgeview", "it@ridgeview.example", Date.now() + 60_000),
  ])
}, 20_000)

afterAll(async () => {
  await runtime?.dispose()
})

const ridgeview = "https://ridgeview.example.test"
const cookieFrom = (response: { headers: { getSetCookie(): string[] } }, name: string) =>
  response.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0]
const fetchRidgeview = (path: string, init: RequestInit = {}, host = ridgeview) =>
  runtime.dispatchFetch(`${host}${path}`, { redirect: "manual", ...init } as never)

// Starts a sign-in, then returns from Microsoft with the given ID token claims.
async function signIn(claims: Record<string, unknown>, issuerTenant?: string) {
  const start = await fetchRidgeview("/auth/start")
  expect(start.status).toBe(302)
  const authorize = new URL(start.headers.get("Location")!)
  expect(authorize.origin + authorize.pathname).toBe(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
  )
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256")
  next = { claims: { nonce: authorize.searchParams.get("nonce"), ...claims }, issuerTenant }
  const state = authorize.searchParams.get("state")
  return fetchRidgeview(`/auth/callback?code=c&state=${state}`, {
    headers: { Cookie: cookieFrom(start, "__Host-yt4l-auth")! },
  })
}
const as = (session: string) => ({ headers: { Cookie: session } })

it("keeps a school host closed until its IT admin finishes setup and signs in", async () => {
  expect((await fetchRidgeview("/")).headers.get("Location")).toBe("/sign-in")
  expect((await fetchRidgeview("/api/videos")).status).toBe(401)
  expect(await (await fetchRidgeview("/sign-in")).text()).toContain("hasn't finished setting up")
  expect((await fetchRidgeview("/setup?token=wrong")).status).toBe(404)

  const submit = (secret: string) =>
    fetchRidgeview("/setup", {
      method: "POST",
      headers: { Origin: ridgeview, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: setupToken, clientId, secret }).toString(),
    })
  const rejected = await submit("secret-id-not-value")
  expect(rejected.status).toBe(400)
  expect(await rejected.text()).toContain("Copy the Value column")

  const saved = await submit("good-secret")
  expect(saved.status).toBe(200)
  const link = new URL(
    /href="([^"]+authorize[^"]+)"/.exec(await saved.text())![1].replace(/&amp;/g, "&"),
  )
  next = {
    claims: {
      nonce: link.searchParams.get("nonce"),
      oid: admin,
      email: "it@ridgeview.example",
      groups: [science],
    },
  }
  const setupCookie = cookieFrom(saved, "__Host-yt4l-auth")!
  // A replayed or forged state never reaches Microsoft's token endpoint.
  expect(
    (
      await fetchRidgeview("/auth/callback?code=c&state=forged", {
        headers: { Cookie: setupCookie },
      })
    ).status,
  ).toBe(400)
  const done = await fetchRidgeview(
    `/auth/callback?code=c&state=${link.searchParams.get("state")}`,
    {
      headers: { Cookie: setupCookie },
    },
  )
  expect(done.status).toBe(303)
  const session = cookieFrom(done, "__Host-yt4l-session")!
  const me = await (await fetchRidgeview("/api/me", as(session))).json()
  expect(me).toMatchObject({ email: "it@ridgeview.example", role: "admin", schoolId: "ridgeview" })
  // The link was single use.
  expect((await fetchRidgeview(`/setup?token=${setupToken}`)).status).toBe(404)

  // Link the group the admin's sign-in reported to a new team.
  const settings = (await (await fetchRidgeview("/api/school", as(session))).json()) as {
    groups: { groupId: string; label: string }[]
  }
  // Before the school grants group names, sign-in asks Microsoft for OpenID scopes only, so an
  // app registration without Graph permissions still signs people in, and groups stay unnamed.
  expect(link.searchParams.get("scope")).toBe("openid profile email")
  expect(redeemed).toBe("openid profile email")
  expect(settings.groups.map(({ groupId, label }) => ({ groupId, label }))).toEqual([
    { groupId: science, label: "" },
  ])
  expect(
    (
      await fetchRidgeview(`/api/school/groups/${science}`, {
        method: "PUT",
        headers: { Cookie: session, Origin: ridgeview, "Content-Type": "application/json" },
        body: JSON.stringify({ teamName: "science", role: "editor" }),
      })
    ).status,
  ).toBe(200)
  // An admin sends the Entra admin to Microsoft's consent page for group names only; the
  // return trip just starts a fresh sign-in, and a refusal shows Microsoft's reason.
  const consent = async () => {
    const response = await fetchRidgeview("/api/school/consent", {
      method: "POST",
      headers: { Cookie: session, Origin: ridgeview, "Content-Type": "application/json" },
      body: "{}",
    })
    const target = new URL(((await response.json()) as { url: string }).url)
    expect(target.origin + target.pathname).toBe(
      `https://login.microsoftonline.com/${tenant}/v2.0/adminconsent`,
    )
    expect(target.searchParams.get("scope")).toBe("https://graph.microsoft.com/Group.ReadBasic.All")
    return {
      state: target.searchParams.get("state"),
      cookie: cookieFrom(response, "__Host-yt4l-auth")!,
    }
  }
  const granted = await consent()
  const back = await fetchRidgeview(
    `/auth/callback?admin_consent=True&tenant=${tenant}&state=${granted.state}`,
    { headers: { Cookie: granted.cookie } },
  )
  expect(back.status).toBe(303)
  expect(back.headers.get("Location")).toBe("/auth/start")
  // The next sign-in requests the granted permission and names the claim's groups.
  await signIn({ oid: admin, email: "it@ridgeview.example", groups: [science] })
  expect(redeemed).toBe("openid profile email https://graph.microsoft.com/.default")
  expect(
    await db.prepare("SELECT label FROM directory_groups WHERE groupId = ?").bind(science).first(),
  ).toEqual({ label: "Science Faculty" })
  // A consent answer for another tenant doesn't count as a grant.
  const forged = await consent()
  expect(
    (
      await fetchRidgeview(
        `/auth/callback?admin_consent=True&tenant=99999999-0000-0000-0000-000000000000&state=${forged.state}`,
        { headers: { Cookie: forged.cookie } },
      )
    ).status,
  ).toBe(400)
  const refused = await consent()
  const denied = await fetchRidgeview(
    `/auth/callback?error=access_denied&error_description=AADSTS65004%3A+declined&state=${refused.state}`,
    { headers: { Cookie: refused.cookie } },
  )
  expect(denied.status).toBe(400)
  expect(await denied.text()).toContain("didn&#39;t grant access")

  // Group links never grant ownership; the admin who created the team owns it by hand.
  expect(await (await fetchRidgeview("/api/teams", as(session))).json()).toMatchObject([
    { name: "science", role: "owner" },
  ])
})

it("rejects other tenants, follows the groups claim and binds sessions to their school", async () => {
  const foreign = await signIn(
    { oid: teacher, email: "t@elsewhere.example" },
    "99999999-0000-0000-0000-000000000000",
  )
  expect(foreign.status).toBe(400)
  expect(cookieFrom(foreign, "__Host-yt4l-session")).toBeUndefined()

  // Graph being down neither blocks sign-in nor forgets the group's name.
  graphUp = false
  const first = await signIn({
    oid: teacher,
    email: "teacher@ridgeview.example",
    groups: [science],
  })
  graphUp = true
  expect(
    await db.prepare("SELECT label FROM directory_groups WHERE groupId = ?").bind(science).first(),
  ).toEqual({ label: "Science Faculty" })
  const session = cookieFrom(first, "__Host-yt4l-session")!
  const teams = async (cookie: string) =>
    (await (await fetchRidgeview("/api/teams", as(cookie))).json()) as {
      name: string
      role: string
    }[]
  expect(await teams(session)).toMatchObject([{ name: "science", role: "editor" }])
  // Staff are told when nobody finished the setup link, so the right person can go back to it.
  const me = async () =>
    ((await (await fetchRidgeview("/api/me", as(session))).json()) as { noAdministrator: boolean })
      .noAdministrator
  expect(await me()).toBe(false)
  await db
    .prepare("UPDATE users SET role = 'staff' WHERE id = ?")
    .bind(`entra:ridgeview:${admin}`)
    .run()
  expect(await me()).toBe(true)
  await db
    .prepare("UPDATE users SET role = 'admin' WHERE id = ?")
    .bind(`entra:ridgeview:${admin}`)
    .run()

  // A missing groups claim (such as an overage) is unknown, not empty: nobody is removed.
  const unknown = cookieFrom(
    await signIn({ oid: teacher, email: "teacher@ridgeview.example" }),
    "__Host-yt4l-session",
  )!
  expect(await teams(unknown)).toHaveLength(1)
  // An explicit list without the group removes the synced membership at once.
  const moved = cookieFrom(
    await signIn({ oid: teacher, email: "teacher@ridgeview.example", groups: [] }),
    "__Host-yt4l-session",
  )!
  expect(await teams(moved)).toEqual([])

  // A school's session works only on that school's host, and the Access host ignores it.
  expect((await fetchRidgeview("/api/me", as(moved), "https://other.example.test")).status).toBe(
    401,
  )
  expect((await fetchRidgeview("/api/me", as(moved), "https://class.example.edu")).status).toBe(401)
  // Staff can't change school settings, and signing out ends the session.
  expect((await fetchRidgeview("/api/school", as(moved))).status).toBe(403)
  // Browsers send Origin: null for these form posts; only a same-origin one signs out.
  const signOut = (site: string) =>
    fetchRidgeview("/auth/sign-out", {
      method: "POST",
      headers: { Cookie: moved, Origin: "null", "Sec-Fetch-Site": site },
    })
  expect((await signOut("cross-site")).status).toBe(403)
  expect((await fetchRidgeview("/api/me", as(moved))).status).toBe(200)
  expect((await signOut("same-origin")).status).toBe(303)
  expect((await fetchRidgeview("/api/me", as(moved))).status).toBe(401)
})

it("provisions staff and groups by SCIM, keeps sources apart and turns accounts off without deleting them", async () => {
  const session = cookieFrom(
    await signIn({ oid: admin, email: "it@ridgeview.example", groups: [science] }),
    "__Host-yt4l-session",
  )!
  const settings = (path: string, method = "GET", body?: unknown) =>
    fetchRidgeview(path, {
      method,
      headers: { Cookie: session, Origin: ridgeview, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const scim = (path: string, token: string, method = "GET", body?: unknown, host = ridgeview) =>
    fetchRidgeview(
      `/scim/v2${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/scim+json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      host,
    )
  const USER = "urn:ietf:params:scim:schemas:core:2.0:User"
  const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp"
  const staffOf = async (oid: string) =>
    (
      await db
        .prepare(`SELECT t.name, m.role FROM memberships m JOIN teams t ON t.id = m.teamId
        WHERE m.userId = ?`)
        .bind(`entra:ridgeview:${oid}`)
        .all()
    ).results

  // Only an admin creates tokens; each is shown once and works only on its own school's host.
  const created = await settings("/api/school/scim/tokens", "POST", { label: "entra" })
  expect(created.status).toBe(201)
  const { token } = (await created.json()) as { token: string }
  expect((await scim("/Users", "not-a-token")).status).toBe(401)
  expect((await scim("/Users", token, "GET", undefined, "https://other.example.test")).status).toBe(
    401,
  )
  expect((await scim("/ServiceProviderConfig", token)).status).toBe(200)

  // Entra's default externalId (mailNickname) is refused, so an address can't claim an account.
  const casey = "cccccccc-0000-0000-0000-000000000003"
  const user = (externalId: string) => ({
    schemas: [USER, "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"],
    externalId,
    userName: "casey@ridgeview.example",
    active: true,
    displayName: "Casey Teacher",
    emails: [{ type: "work", value: "casey@ridgeview.example", primary: true }],
    title: "Head of Physics",
    "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { department: "Science" },
  })
  expect((await scim("/Users", token, "POST", user("casey"))).status).toBe(400)
  const posted = await scim("/Users", token, "POST", user(casey.toUpperCase()))
  expect(posted.status).toBe(201)
  expect(await posted.json()).toMatchObject({ id: casey, userName: "casey@ridgeview.example" })
  expect((await scim("/Users", token, "POST", user(casey))).status).toBe(409)
  // Entra matches by userName before creating; unsupported filters never mean "everyone".
  const filter = (expression: string) => `/Users?filter=${encodeURIComponent(expression)}`
  expect(
    await (await scim(filter('userName eq "CASEY@ridgeview.example"'), token)).json(),
  ).toMatchObject({ totalResults: 1, Resources: [{ id: casey, active: true }] })
  expect((await scim(filter('displayName co "a"'), token)).status).toBe(400)
  // People known only from sign-in aren't visible to provisioning.
  expect(await (await scim(filter(`externalId eq "${admin}"`), token)).json()).toMatchObject({
    totalResults: 0,
  })

  // Provisioning adopts the sign-in group, so its linked team fills before Casey signs in.
  const group = await scim("/Groups", token, "POST", {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
    externalId: science,
    displayName: "Science Faculty",
    members: [],
  })
  expect(group.status).toBe(201)
  expect(await staffOf(casey)).toEqual([])
  // Entra sends membership deltas as `replace members`; that adds, it doesn't replace.
  const delta = (op: string, value?: unknown) =>
    scim(`/Groups/${science}`, token, "PATCH", {
      schemas: [PATCH],
      Operations: [{ op, path: "members", ...(value ? { value } : {}) }],
    })
  expect((await delta("Replace", [{ value: casey }])).status).toBe(204)
  expect((await delta("Replace", [{ value: admin }])).status).toBe(204)
  expect(await staffOf(casey)).toEqual([{ name: "science", role: "editor" }])
  expect((await delta("Add", [{ value: "not-an-object-id" }])).status).toBe(400)

  // A sign-in without the group changes only sign-in rows; SCIM membership stays.
  const caseySession = cookieFrom(
    await signIn({ oid: casey, email: "casey@ridgeview.example", groups: [] }),
    "__Host-yt4l-session",
  )!
  expect((await fetchRidgeview("/api/me", as(caseySession))).status).toBe(200)
  expect(await staffOf(casey)).toEqual([{ name: "science", role: "editor" }])

  // Turning the account off ends sessions, sign-in and team access, but keeps the account.
  const off = await scim(`/Users/${casey}`, token, "PATCH", {
    schemas: [PATCH],
    Operations: [{ op: "Replace", path: "active", value: "False" }],
  })
  expect(await off.json()).toMatchObject({ active: false })
  expect((await fetchRidgeview("/api/me", as(caseySession))).status).toBe(401)
  const refused = await signIn({ oid: casey, email: "casey@ridgeview.example", groups: [science] })
  expect(refused.status).toBe(400)
  expect(await refused.text()).toContain("turned off")
  expect(await staffOf(casey)).toEqual([])
  expect(
    await db
      .prepare("SELECT active FROM users WHERE id = ?")
      .bind(`entra:ridgeview:${casey}`)
      .first(),
  ).toEqual({ active: 0 })

  // Settings name the attributes yt4l dropped, never their values.
  const view = (await (await settings("/api/school")).json()) as {
    scim: { ignored: string[]; users: number; groups: number; tokens: { lastUsedAt: number }[] }
  }
  expect(view.scim).toMatchObject({ users: 1, groups: 1 })
  expect(view.scim.ignored).toEqual(expect.arrayContaining(["title", "department"]))
  expect(JSON.stringify(view.scim)).not.toContain("Head of Physics")
  expect(view.scim.tokens[0].lastUsedAt).toBeGreaterThan(0)

  // Rotation: two tokens at most, and a revoked one stops working at once.
  const second = (await (await settings("/api/school/scim/tokens", "POST", {})).json()) as {
    token: string
  }
  expect((await settings("/api/school/scim/tokens", "POST", {})).status).toBe(409)
  const [first] = view.scim.tokens as unknown as { id: string }[]
  expect((await settings(`/api/school/scim/tokens/${first.id}`, "DELETE")).status).toBe(200)
  expect((await scim("/Users", token)).status).toBe(401)
  expect((await scim("/Users", second.token)).status).toBe(200)
})

it("lets only listed platform administrators create schools and issue setup links", async () => {
  const platform = "https://platform.example.test"
  const as = async (claims: Record<string, string> | null, path = "/", init: RequestInit = {}) =>
    runtime.dispatchFetch(`${platform}${path}`, {
      redirect: "manual",
      ...init,
      headers: {
        ...(claims ? { "Cf-Access-Jwt-Assertion": await access(claims) } : {}),
        ...(init.headers as Record<string, string>),
      },
    } as never)
  const ops = { sub: "ops", email: "ops@example.test" }
  expect((await as(null)).status).toBe(401)
  expect((await as({ sub: "t", email: "teacher@example.test" })).status).toBe(403)
  expect((await as({ sub: "svc", email: "ops@example.test", common_name: "svc" })).status).toBe(403)
  // The console never serves the library, its media or its staff.
  for (const path of ["/api/videos", "/api/me", "/api/playlists"])
    expect((await as(ops, path)).status).toBe(404)

  const list = await (await as(ops)).text()
  expect(list).toContain("Ridgeview School")
  expect(list).not.toContain("it@ridgeview.example")

  const create = (fields: Record<string, string>, origin = platform) =>
    as(ops, "/schools", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        name: "New School",
        tenant: "newschool.example",
        email: "it@newschool.example",
        ...fields,
      }).toString(),
    })
  expect((await create({ host: "new.example.test" }, "https://evil.example")).status).toBe(403)
  // School hosts skip Access, so neither another domain nor the console's own host is allowed.
  for (const host of ["new.elsewhere.test", "platform.example.test", "ridgeview.example.test"])
    expect((await create({ host })).status).toBe(400)
  expect(
    await (await create({ host: "x.example.test", tenant: "unknown.example" })).text(),
  ).toContain("doesn&#39;t know a tenant")

  const created = await create({ host: "https://New.Example.Test/" })
  expect(created.status).toBe(200)
  const link = new URL(
    /https:\/\/new\.example\.test\/setup\?token=[\w-]+/.exec(await created.text())![0],
  )
  expect(
    await db.prepare("SELECT name, tenantId FROM schools WHERE host = 'new.example.test'").first(),
  ).toEqual({ name: "New School", tenantId: tenant })
  // Only the hash is stored, and the link opens setup on the new school's own host.
  const token = link.searchParams.get("token")!
  expect(
    await db.prepare("SELECT count(*) AS n FROM setup_links WHERE hash = ?").bind(token).first(),
  ).toEqual({ n: 0 })
  expect(
    (await fetchRidgeview(`/setup?token=${token}`, {}, "https://new.example.test")).status,
  ).toBe(200)
  expect((await fetchRidgeview(`/setup?token=${token}`)).status).toBe(404)
})
