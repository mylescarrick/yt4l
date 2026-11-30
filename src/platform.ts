import type { Env } from "./index"
import type { Identity } from "./collections"
import { escape, layout, sameOrigin } from "./schools"
import { randomToken, sha256 } from "./vault"

// The platform console creates schools and issues their single-use setup links. It answers only
// on PLATFORM_HOST, behind Cloudflare Access and the PLATFORM_ADMINS allow-list. It shows school
// records and counts, never media, playlists or staff names: platform staff can't open a library.

const SETUP_DAYS = 7
const caption = "platform"
const hostname =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
const day = (ms: number | string) =>
  new Date(ms).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface Row {
  id: string
  name: string
  host: string
  tenantId: string
  clientId: string | null
  secretExpires: string | null
  admins: number
  staff: number
  scimTokens: number
  scimLastUsed: number | null
  openLink: number | null
}

// Allowed when Access verified a person (not a service token) on a listed address.
export const isPlatformAdmin = (env: Env, identity: Identity | null) =>
  Boolean(
    identity &&
    (env.PLATFORM_ADMINS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean)
      .includes(identity.email.toLowerCase()),
  )

// Resolves a domain or tenant ID through Microsoft's public OpenID configuration.
async function resolveTenant(tenant: string) {
  if (!/^[\w.-]{1,253}$/.test(tenant)) return null
  const response = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/v2.0/.well-known/openid-configuration`,
  )
  const issuer = response.ok ? String(((await response.json()) as { issuer?: unknown }).issuer) : ""
  return /^https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})\/v2\.0$/.exec(issuer)?.[1] ?? null
}

async function issueLink(env: Env, schoolId: string, email: string) {
  const token = randomToken()
  await env.DB.prepare(
    "INSERT INTO setup_links (hash, schoolId, email, expiresAt) VALUES (?, ?, ?, ?)",
  )
    .bind(await sha256(token), schoolId, email, Date.now() + SETUP_DAYS * 24 * 60 * 60 * 1000)
    .run()
  return token
}

// Shown once: yt4l keeps only the hash, like every other token.
const issued = (school: { name: string; host: string }, email: string, token: string) =>
  layout(
    caption,
    `<h1>setup link</h1><p>Send this to ${escape(email)} with the IT onboarding guide. It works once, makes whoever finishes setup ${escape(school.name)}'s first yt4l administrator, and expires in ${SETUP_DAYS} days. yt4l can't show it again.</p><p class="secret"><code>https://${escape(school.host)}/setup?token=${escape(token)}</code></p><a class="button" href="/">back to schools</a>`,
  )

function status(row: Row, now: number) {
  if (!row.clientId) return row.openLink ? "waiting for IT setup" : "no setup link"
  if (!row.admins) return "app saved, no administrator yet"
  if (row.secretExpires && Date.parse(row.secretExpires) < now) return "client secret expired"
  return "connected"
}

async function home(env: Env, error = "", form: Record<string, string> = {}) {
  const now = Date.now()
  const rows = (
    await env.DB.prepare(`SELECT s.id, s.name, s.host, s.tenantId, s.clientId,
      (SELECT expiresAt FROM school_secrets WHERE schoolId = s.id ORDER BY addedAt DESC LIMIT 1) AS secretExpires,
      (SELECT count(*) FROM users WHERE schoolId = s.id AND role = 'admin' AND active = 1) AS admins,
      (SELECT count(*) FROM users WHERE schoolId = s.id AND active = 1) AS staff,
      (SELECT count(*) FROM scim_tokens WHERE schoolId = s.id) AS scimTokens,
      (SELECT max(lastUsedAt) FROM scim_tokens WHERE schoolId = s.id) AS scimLastUsed,
      (SELECT max(expiresAt) FROM setup_links WHERE schoolId = s.id AND usedBy IS NULL AND expiresAt > ?1) AS openLink
      FROM schools s ORDER BY lower(s.name)`)
      .bind(now)
      .all<Row>()
  ).results
  const value = (name: string) => escape(form[name] ?? "")
  const schools = rows.length
    ? `<ul class="rows">${rows
        .map(
          (row) =>
            `<li><p class="name">${escape(row.name)}</p><p class="meta">${escape(row.host)} · ${escape(status(row, now))}</p><dl><dt>tenant ID</dt><dd><code>${escape(row.tenantId)}</code></dd><dt>people</dt><dd>${plural(row.staff, "person", "people")} · ${plural(row.admins, "administrator")}</dd><dt>client secret</dt><dd>${row.clientId ? (row.secretExpires ? `expires ${day(row.secretExpires)}` : "expiry not recorded") : "not saved"}</dd><dt>provisioning</dt><dd>${row.scimTokens ? (row.scimLastUsed ? `last used ${day(row.scimLastUsed)}` : "token not used yet") : "off"}</dd>${row.openLink ? `<dt>setup link</dt><dd>open until ${day(row.openLink)}</dd>` : ""}</dl><details><summary>new setup link</summary><form method="post" action="/schools/${escape(row.id)}/links"><label for="email-${escape(row.id)}">email for the setup link</label><input id="email-${escape(row.id)}" name="email" type="email" required maxlength="254"><p class="meta">Whoever finishes setup with it becomes an administrator of this school${row.admins ? ", alongside the existing ones" : ""}.</p><button>create link</button></form></details></li>`,
        )
        .join("")}</ul>`
    : `<p>no schools yet.</p>`
  return layout(
    caption,
    `<h1>schools</h1>${schools}<h2>new school</h2>${error ? `<div class="alert" role="alert">${escape(error)}</div>` : ""}<form method="post" action="/schools"><label for="name">school name</label><input id="name" name="name" required maxlength="120" value="${value("name")}"><label for="host">address</label><input id="host" name="host" required maxlength="253" placeholder="school.${escape(env.SCHOOL_DOMAIN ?? "example.edu")}" value="${value("host")}"><label for="tenant">microsoft tenant</label><input id="tenant" name="tenant" required maxlength="253" placeholder="school.example.edu or its tenant ID" value="${value("tenant")}"><label for="email">email for the setup link</label><input id="email" name="email" type="email" required maxlength="254" value="${value("email")}"><button>create school and setup link</button></form>`,
    error ? 400 : 200,
  )
}

export async function platformRequest(request: Request, env: Env, identity: Identity | null) {
  const url = new URL(request.url)
  if (!isPlatformAdmin(env, identity))
    return layout(
      caption,
      `<h1>not a platform administrator</h1><div class="alert" role="alert">Your account isn't on yt4l's platform administrator list.</div>`,
      403,
    )
  if (request.method === "GET" && url.pathname === "/") return home(env)
  if (request.method !== "POST") return new Response("Not found", { status: 404 })
  if (!sameOrigin(request, url)) return new Response("Invalid origin", { status: 403 })
  const form = Object.fromEntries(
    [...(await request.formData()).entries()].map(([key, value]) => [key, String(value).trim()]),
  )
  const email = (form.email ?? "").toLowerCase()
  const validEmail = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]+$/.test(email)

  if (url.pathname === "/schools") {
    const host = (form.host ?? "")
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
    const domain = env.SCHOOL_DOMAIN?.toLowerCase()
    // A school host skips Access, so it must never be the platform or pilot host.
    if (!domain) return home(env, "Set SCHOOL_DOMAIN before creating schools.", form)
    if (!form.name || form.name.length > 120) return home(env, "Enter the school's name.", form)
    if (!hostname.test(host) || !host.endsWith(`.${domain}`) || host === env.PLATFORM_HOST)
      return home(env, `Use an address under ${domain}, such as school.${domain}.`, form)
    if (!validEmail) return home(env, "Enter the IT administrator's email.", form)
    const tenantId = await resolveTenant(form.tenant ?? "")
    if (!tenantId) return home(env, `Microsoft doesn't know a tenant called ${form.tenant}.`, form)
    const id = crypto.randomUUID()
    const created = await env.DB.prepare(
      "INSERT INTO schools (id, host, name, tenantId) VALUES (?, ?, ?, ?) ON CONFLICT(host) DO NOTHING",
    )
      .bind(id, host, form.name, tenantId)
      .run()
    if (!created.meta.changes) return home(env, `${host} already belongs to a school.`, form)
    return issued({ name: form.name, host }, email, await issueLink(env, id, email))
  }

  const link = /^\/schools\/([0-9a-f-]{36})\/links$/.exec(url.pathname)
  if (link) {
    const school = await env.DB.prepare("SELECT name, host FROM schools WHERE id = ?")
      .bind(link[1])
      .first<{ name: string; host: string }>()
    if (!school) return new Response("Not found", { status: 404 })
    if (!validEmail) return home(env, "Enter the IT administrator's email.")
    return issued(school, email, await issueLink(env, link[1], email))
  }
  return new Response("Not found", { status: 404 })
}
