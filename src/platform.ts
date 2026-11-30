import type { Env } from "./index"
import type { Identity } from "./collections"
import { escape, layout, sameOrigin } from "./schools"
import { randomToken, sha256 } from "./vault"

// The platform console creates schools and issues their single-use setup links. It answers only
// on PLATFORM_HOST, behind Cloudflare Access and the PLATFORM_ADMINS allow-list. It shows school
// records and counts, never media, playlists or staff names: platform staff can't open a library.

const SETUP_DAYS = 7
const caption = "Platform"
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
    `<div class="card"><h1>Setup link</h1><p>Send this to ${escape(email)} with the IT onboarding guide. It works once, makes whoever finishes setup ${escape(school.name)}'s first yt4l administrator, and expires in ${SETUP_DAYS} days. yt4l can't show it again.</p><p class="secret"><code>https://${escape(school.host)}/setup?token=${escape(token)}</code></p><a class="button outline" href="/">Back to schools</a></div>`,
  )

function status(row: Row, now: number) {
  if (!row.clientId)
    return row.openLink ? ["info", "Waiting for IT setup"] : ["warn", "No setup link"]
  if (!row.admins) return ["warn", "App saved, no administrator yet"]
  if (row.secretExpires && Date.parse(row.secretExpires) < now)
    return ["bad", "Client secret expired"]
  return ["ok", "Connected"]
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
    ? `<table><thead><tr><th>School</th><th class="hide-sm">Status</th><th class="hide-sm">People</th><th class="hide-sm">Client secret</th><th class="hide-sm">Provisioning</th></tr></thead><tbody>${rows
        .map((row) => {
          const [tone, label] = status(row, now)
          const people = `${plural(row.staff, "person", "people")}, ${plural(row.admins, "administrator")}`
          const secret = row.clientId
            ? row.secretExpires
              ? `Expires ${day(row.secretExpires)}`
              : "Expiry not recorded"
            : "Not saved"
          const scim = row.scimTokens
            ? row.scimLastUsed
              ? `Last used ${day(row.scimLastUsed)}`
              : "Token not used yet"
            : "Off"
          // Phones show one column, so the other columns' values stack under the school's name.
          return `<tr><td><p class="name">${escape(row.name)}</p><p class="meta mono">${escape(row.host)}</p><p class="meta mono">${escape(row.tenantId)}</p>${row.openLink ? `<p class="meta">Setup link open until ${day(row.openLink)}</p>` : ""}<dl class="show-sm"><dt>Status</dt><dd><span class="pill ${tone}">${escape(label)}</span></dd><dt>People</dt><dd>${people}</dd><dt>Client secret</dt><dd class="mono">${secret}</dd><dt>Provisioning</dt><dd class="mono">${scim}</dd></dl><details><summary>New setup link</summary><form method="post" action="/schools/${escape(row.id)}/links"><label for="email-${escape(row.id)}">Email for the setup link</label><input id="email-${escape(row.id)}" name="email" type="email" required maxlength="254"><p class="meta" style="margin-top:6px">Whoever finishes setup with it becomes an administrator of this school${row.admins ? ", alongside the existing ones" : ""}.</p><button class="outline">Create link</button></form></details></td><td class="hide-sm"><span class="pill ${tone}">${escape(label)}</span></td><td class="hide-sm">${plural(row.staff, "person", "people")}<p class="meta">${plural(row.admins, "administrator")}</p></td><td class="hide-sm mono">${secret}</td><td class="hide-sm mono">${scim}</td></tr>`
        })
        .join("")}</tbody></table>`
    : `<p style="padding:16px 20px;margin:0">No schools yet. Create one below to issue its setup link.</p>`
  return layout(
    caption,
    `<h1>Schools</h1><p>Each school signs in through its own Microsoft tenant. This console shows records and counts, never media, playlists or staff names.</p><div class="card flush"><div class="head"><h2>All schools</h2><p class="meta">${plural(rows.length, "school")}</p></div>${schools}</div><div class="card"><h2>New school</h2><p class="meta">Creates the school and a single-use setup link for its IT administrator.</p>${error ? `<div class="alert" role="alert" style="margin-top:16px">${escape(error)}</div>` : ""}<form method="post" action="/schools"><label for="name">School name</label><input id="name" name="name" required maxlength="120" value="${value("name")}"><label for="host">Address</label><input id="host" name="host" required maxlength="253" placeholder="school.${escape(env.SCHOOL_DOMAIN ?? "example.edu")}" value="${value("host")}"><label for="tenant">Microsoft tenant</label><input id="tenant" name="tenant" required maxlength="253" placeholder="school.example.edu or its tenant ID" value="${value("tenant")}"><label for="email">Email for the setup link</label><input id="email" name="email" type="email" required maxlength="254" value="${value("email")}"><button>Create school and setup link</button></form></div>`,
    error ? 400 : 200,
    {},
    true,
  )
}

export async function platformRequest(request: Request, env: Env, identity: Identity | null) {
  const url = new URL(request.url)
  if (!isPlatformAdmin(env, identity))
    return layout(
      caption,
      `<div class="card"><h1>Not a platform administrator</h1><div class="alert" role="alert">Your account isn't on yt4l's platform administrator list.</div></div>`,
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
