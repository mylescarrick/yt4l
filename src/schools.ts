import { createRemoteJWKSet, jwtVerify } from "jose"
import type { Env } from "./index"
import type { Identity, StaffUser } from "./collections"
import { base64url, open, randomToken, seal, sha256 } from "./vault"

// A school is chosen by hostname and signs staff in through its own Entra app registration
// (OpenID Connect, authorization code with PKCE). Teams follow the groups claim.

export interface School {
  id: string
  host: string
  name: string
  tenantId: string
  clientId: string | null
  graphConsent: number
}
interface Flow {
  state: string
  verifier: string
  nonce: string
  setup?: string
  // Returning from Microsoft's admin consent page rather than a sign-in.
  consent?: boolean
  expires: number
}

// A sign-in group membership lapses without a confirming sign-in within this window.
export const LAPSE_MS = 14 * 24 * 60 * 60 * 1000
const SESSION_SECONDS = 12 * 60 * 60
// Sign-in asks only for OpenID scopes until the school grants group names. Requesting Graph's
// .default earlier fails the whole sign-in (AADSTS650056) when the app registration lists no
// Graph permissions, as one created from a non-gallery Enterprise app doesn't.
const scope = (school: School) =>
  school.graphConsent
    ? "openid profile email https://graph.microsoft.com/.default"
    : "openid profile email"
const AUTH_COOKIE = "__Host-yt4l-auth"
const SESSION_COOKIE = "__Host-yt4l-session"
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>()
const encoder = new TextEncoder()
const json = (body: unknown, status = 200) => Response.json(body, { status })
const login = (tenantId: string) => `https://login.microsoftonline.com/${tenantId}`
// Browsers send Origin: null for form posts under Referrer-Policy: no-referrer, so a
// same-origin form is recognised by Sec-Fetch-Site, which pages can't set themselves.
export const sameOrigin = (request: Request, url: URL) =>
  request.headers.get("Origin") === url.origin ||
  (["null", null].includes(request.headers.get("Origin")) &&
    request.headers.get("Sec-Fetch-Site") === "same-origin")

export const findSchool = (db: D1Database, host: string) =>
  db
    .prepare("SELECT id, host, name, tenantId, clientId, graphConsent FROM schools WHERE host = ?")
    .bind(host)
    .first<School>()

function cookies(request: Request) {
  const result: Record<string, string> = {}
  for (const part of request.headers.get("Cookie")?.split(";") ?? []) {
    const index = part.indexOf("=")
    if (index > 0) result[part.slice(0, index).trim()] = part.slice(index + 1).trim()
  }
  return result
}
const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`

// Server-rendered pages for signed-out visitors: no app code loads before sign-in.
export const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  )
// The same tokens as src/styles.css and .agents/skills/designing-yt4l-ui. Signed-out requests can't
// fetch app assets, so these pages use a locally installed Geist or the system UI font.
const styles = `*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#f6f5f2;color:#221f1a;font:14px/1.5 "Geist Variable",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:480px;margin:0 auto;padding:48px 16px}main.wide{max-width:960px}
.brand{display:flex;align-items:center;gap:8px;margin:0 0 20px 4px;font-weight:500}.tile{width:28px;height:28px;border-radius:8px;background:#cc461a}
.cap{color:#67655f;font-weight:400}.cap::before{content:"/";margin-right:8px;color:#67655f}
.card{background:#fefefd;border:1px solid #e3e1dc;border-radius:14px;padding:24px;margin-bottom:16px;overflow:hidden}
.card.flush{padding:0}.card.flush>.head{padding:16px 20px}
h1{font-size:20px;font-weight:500;margin:0 0 4px}h2{font-size:14px;font-weight:500;margin:0}p{color:#67655f;margin:0 0 16px}
label{display:block;font-size:14px;font-weight:500;margin:16px 0 6px}
input{width:100%;height:36px;padding:0 10px;border:1px solid #d6d3cc;border-radius:10px;background:transparent;color:inherit;font:inherit}
button,.button{display:inline-flex;align-items:center;justify-content:center;height:32px;margin-top:20px;padding:0 12px;border:1px solid transparent;border-radius:10px;background:#cc461a;color:#fff;font:inherit;font-weight:500;text-decoration:none;cursor:pointer}
.outline{background:#fcfbf9;color:#221f1a;border-color:#e3e1dc;box-shadow:0 1px 2px rgb(0 0 0/5%)}
.alert{display:flex;gap:8px;border:1px solid #e3e1dc;border-radius:10px;background:#f1f0ec66;padding:8px 12px;margin:0 0 16px;color:#221f1a}.alert::before{content:"";flex:none;width:6px;height:6px;margin-top:8px;border-radius:50%;background:#c02820}
code,.mono{font-family:"Geist Mono Variable",ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0 0 8px}dt{color:#67655f}dd{margin:0;overflow-wrap:anywhere}
summary{cursor:pointer;color:#221f1a;font-weight:500;margin-top:12px}
table{width:100%;border-collapse:collapse}th{height:36px;padding:0 12px;text-align:left;background:#f1f0ec66;border-block:1px solid #e3e1dc;font:400 11px "Geist Mono Variable",ui-monospace,monospace;letter-spacing:.025em;text-transform:uppercase;color:#67655f}
th:first-child,td:first-child{padding-left:20px}th:last-child,td:last-child{padding-right:20px}td{padding:12px;border-bottom:1px solid #e3e1dc;vertical-align:top;overflow-wrap:anywhere}tr:last-child td{border-bottom:0}
.name{color:#221f1a;font-weight:500;margin:0}.meta{font-size:13px;color:#67655f;margin:0}
.pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;background:#f1f0ec;padding:2px 8px;font-size:12px;white-space:nowrap}.pill::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--dot,#67655f)}
.ok{--dot:#3d7a4f}.warn{--dot:#cc461a}.info{--dot:#36679a}.bad{--dot:#c02820}
.secret{border:1px solid #e3e1dc;border-radius:10px;background:#f1f0ec66;padding:10px 12px;overflow-wrap:anywhere;color:#221f1a}
.foot{margin-top:20px;font-size:13px}:focus-visible{outline:2px solid #86837c80;outline-offset:2px}
.show-sm{display:none}@media (max-width:640px){.hide-sm{display:none}dl.show-sm{display:grid;margin:12px 0 0;font-size:13px}.pill{white-space:normal}}`
// Server-rendered page in yt4l's style; the caption names the school (or the platform). Logo tile
// is a placeholder until yt4l has a logo.
export function layout(
  caption: string,
  body: string,
  status = 200,
  headers: Record<string, string> = {},
  wide = false,
) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#f6f5f2"><title>yt4l · ${escape(caption)}</title><style>${styles}</style></head><body><main${wide ? ' class="wide"' : ""}><p class="brand"><span class="tile" aria-hidden="true"></span>yt4l<span class="cap">${escape(caption)}</span></p>${body}</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", ...headers } },
  )
}
const page = (school: School, body: string, status = 200, headers: Record<string, string> = {}) =>
  layout(school.name, `<div class="card">${body}</div>`, status, headers)
const problem = (school: School, title: string, detail: string, status = 400) =>
  page(
    school,
    `<h1>${escape(title)}</h1><div class="alert" role="alert">${escape(detail)}</div><a class="button outline" href="/sign-in">Back to sign in</a>`,
    status,
  )

// Only the AADSTS code and first line: Entra descriptions also carry trace IDs.
function entraError(data: { error_codes?: number[]; error_description?: string }) {
  const code = data.error_codes?.[0] ?? /AADSTS(\d+)/.exec(data.error_description ?? "")?.[1]
  const known: Record<string, string> = {
    "7000215": "That isn't the secret's value. Copy the Value column, not the Secret ID.",
    "7000222": "That client secret has expired. Create a new one in Entra.",
    "700016": "No app with that client ID exists in this tenant.",
    "700026": "That client ID has no client secret in Entra, or isn't an app in this tenant.",
    "50105": "Your account isn't assigned to yt4l. Ask your school's IT team for access.",
    "50011": "The redirect URI in Entra doesn't match this yt4l address.",
    "65001": "Admin consent is missing. Grant it under API permissions in Entra.",
  }
  if (code && known[code]) return `${known[code]} (AADSTS${code})`
  const line = (data.error_description ?? "").split(/\r?\n/)[0].replace(/ Trace ID:.*/, "")
  return line.slice(0, 300) || "Microsoft refused the request."
}

async function tokenRequest(tenantId: string, body: Record<string, string>) {
  const response = await fetch(`${login(tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    body: new URLSearchParams(body),
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  return { ok: response.ok, data }
}

// A client-credentials request proves the client ID and secret belong to the school's tenant.
async function checkSecret(tenantId: string, clientId: string, secret: string) {
  const { ok, data } = await tokenRequest(tenantId, {
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: secret,
    scope: "https://graph.microsoft.com/.default",
  })
  return ok ? null : entraError(data)
}

// Names for the claim's groups, looked up by ID so yt4l never receives other groups' names.
// Needs Group.ReadBasic.All; without consent Graph refuses or omits names and old names stay.
// The access token is used here once and never stored.
async function groupNames(accessToken: unknown, claimed: string[]) {
  const names = new Map<string, string>()
  const ids = claimed.slice(0, 200).map((id) => id.toLowerCase())
  if (typeof accessToken !== "string") return names
  const deadline = AbortSignal.timeout(2000)
  try {
    // Graph accepts at most 15 values in one `in` filter; IDs are already checked GUIDs.
    for (let i = 0; i < ids.length; i += 15) {
      const filter = ids
        .slice(i, i + 15)
        .map((id) => `'${id}'`)
        .join(",")
      const response = await fetch(
        `https://graph.microsoft.com/v1.0/groups?$filter=id in (${filter})&$select=id,displayName`,
        { headers: { Authorization: `Bearer ${accessToken}` }, signal: deadline },
      )
      if (!response.ok) break
      const data = (await response.json()) as { value?: unknown }
      for (const group of Array.isArray(data.value) ? data.value : []) {
        const id = typeof group?.id === "string" ? group.id.toLowerCase() : ""
        if (ids.includes(id) && typeof group.displayName === "string" && group.displayName.trim())
          names.set(id, group.displayName.trim().slice(0, 120))
      }
    }
  } catch {}
  return names
}

async function saveSecret(env: Env, schoolId: string, secret: string, expiresAt: string | null) {
  const id = crypto.randomUUID()
  return env.DB.prepare(
    "INSERT INTO school_secrets (id, schoolId, envelope, last4, expiresAt, addedAt) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(
    id,
    schoolId,
    await seal(env.VAULT_KEYS, ["client-secret", schoolId, id], secret),
    secret.slice(-4),
    expiresAt,
    Date.now(),
  )
}

async function currentSecret(env: Env, schoolId: string) {
  const row = await env.DB.prepare(
    "SELECT id, envelope FROM school_secrets WHERE schoolId = ? ORDER BY addedAt DESC LIMIT 1",
  )
    .bind(schoolId)
    .first<{ id: string; envelope: string }>()
  return row && open<string>(env.VAULT_KEYS, ["client-secret", schoolId, row.id], row.envelope)
}

async function authorize(env: Env, school: School, origin: string, setup?: string) {
  const flow: Flow = {
    state: randomToken(),
    verifier: randomToken(),
    nonce: randomToken(),
    setup,
    expires: Date.now() + 10 * 60 * 1000,
  }
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(flow.verifier))),
  )
  const url = new URL(`${login(school.tenantId)}/oauth2/v2.0/authorize`)
  for (const [key, value] of Object.entries({
    client_id: school.clientId!,
    response_type: "code",
    response_mode: "query",
    redirect_uri: `${origin}/auth/callback`,
    scope: scope(school),
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }))
    url.searchParams.set(key, value)
  return { url: url.href, cookie: await flowCookie(env, school, flow) }
}

async function flowCookie(env: Env, school: School, flow: Flow) {
  const sealed = await seal(env.VAULT_KEYS, ["auth", school.id], flow)
  return cookie(AUTH_COOKIE, base64url(encoder.encode(sealed)), 600)
}

// Microsoft's admin consent page grants Group.ReadBasic.All for the whole school at once, so
// staff sign-ins (which request .default) can name their groups. Only an Entra admin can approve.
async function adminConsent(env: Env, school: School, origin: string) {
  const flow: Flow = {
    state: randomToken(),
    verifier: "",
    nonce: "",
    consent: true,
    expires: Date.now() + 10 * 60 * 1000,
  }
  const url = new URL(`${login(school.tenantId)}/v2.0/adminconsent`)
  for (const [key, value] of Object.entries({
    client_id: school.clientId!,
    scope: "https://graph.microsoft.com/Group.ReadBasic.All",
    redirect_uri: `${origin}/auth/callback`,
    state: flow.state,
  }))
    url.searchParams.set(key, value)
  return { url: url.href, cookie: await flowCookie(env, school, flow) }
}

// Each source only replaces its own rows; a person is in a team while any current row links them.
export function syncTeams(db: D1Database, schoolId: string, now = Date.now()) {
  const cutoff = now - LAPSE_MS
  // Sign-in rows lapse without a confirming sign-in; SCIM rows last until Entra removes them.
  // Accounts SCIM turned off keep no group memberships.
  const live = `JOIN users u ON u.id = m.userId AND u.active = 1
    WHERE (m.source = 'scim' OR m.confirmedAt > ?)`
  const current = `SELECT 1 FROM group_links l JOIN group_members m ON m.schoolId = l.schoolId
    AND m.groupId = l.groupId ${live} AND l.schoolId = ? AND l.teamId = memberships.teamId
    AND m.userId = memberships.userId`
  return [
    db
      .prepare(`DELETE FROM memberships WHERE source = 'group'
      AND teamId IN (SELECT id FROM teams WHERE schoolId = ?) AND NOT EXISTS (${current})`)
      .bind(schoolId, cutoff, schoolId),
    db
      .prepare(`INSERT INTO memberships (teamId, userId, role, source)
      SELECT l.teamId, m.userId, CASE WHEN max(l.role = 'editor') THEN 'editor' ELSE 'viewer' END, 'group'
      FROM group_links l JOIN group_members m ON m.schoolId = l.schoolId AND m.groupId = l.groupId
      ${live} AND l.schoolId = ? GROUP BY l.teamId, m.userId
      ON CONFLICT(teamId, userId) DO UPDATE SET role = excluded.role WHERE memberships.source = 'group'`)
      .bind(cutoff, schoolId),
  ]
}

async function callback(request: Request, env: Env, school: School, url: URL) {
  const clear = cookie(AUTH_COOKIE, "", 0)
  const raw = cookies(request)[AUTH_COOKIE]
  let flow: Flow | null = null
  try {
    flow = raw
      ? await open<Flow>(
          env.VAULT_KEYS,
          ["auth", school.id],
          new TextDecoder().decode(
            Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
              c.charCodeAt(0),
            ),
          ),
        )
      : null
  } catch {
    flow = null
  }
  console.log("School sign-in callback", school.id, raw ? "with state cookie" : "no state cookie")
  const fail = (title: string, detail: string) => {
    console.log("School sign-in failed", school.id, title)
    const response = problem(school, title, detail)
    response.headers.append("Set-Cookie", clear)
    return response
  }
  if (!flow || flow.expires < Date.now() || url.searchParams.get("state") !== flow.state)
    return fail("Sign-in expired", "That sign-in took too long or was already used. Try again.")
  // Only the grant itself is stored; a fresh sign-in then requests the granted permission.
  if (flow.consent) {
    if (
      url.searchParams.get("admin_consent")?.toLowerCase() !== "true" ||
      url.searchParams.get("tenant")?.toLowerCase() !== school.tenantId.toLowerCase()
    )
      return fail(
        "Microsoft didn't grant access",
        entraError({ error_description: url.searchParams.get("error_description") ?? "" }),
      )
    await env.DB.prepare("UPDATE schools SET graphConsent = 1 WHERE id = ?").bind(school.id).run()
    return new Response(null, {
      status: 303,
      headers: { Location: "/auth/start", "Set-Cookie": clear },
    })
  }
  if (url.searchParams.get("error"))
    return fail(
      "Microsoft didn't sign you in",
      entraError({ error_description: url.searchParams.get("error_description") ?? "" }),
    )
  const secret = await currentSecret(env, school.id)
  if (!school.clientId || !secret)
    return fail("yt4l isn't set up", "Your school's IT team needs to finish setting up yt4l.")
  const { ok, data } = await tokenRequest(school.tenantId, {
    grant_type: "authorization_code",
    client_id: school.clientId,
    client_secret: secret,
    code: url.searchParams.get("code") ?? "",
    redirect_uri: `${url.origin}/auth/callback`,
    code_verifier: flow.verifier,
    scope: scope(school),
  })
  if (!ok || typeof data.id_token !== "string")
    return fail("Microsoft didn't sign you in", entraError(data))
  const issuer = `${login(school.tenantId)}/v2.0`
  let keys = keySets.get(school.tenantId)
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${login(school.tenantId)}/discovery/v2.0/keys`))
    keySets.set(school.tenantId, keys)
  }
  let claims: Record<string, unknown>
  try {
    claims = (await jwtVerify(data.id_token, keys, { issuer, audience: school.clientId })).payload
  } catch {
    return fail(
      "Sign-in couldn't be verified",
      `Microsoft's answer didn't check out for ${school.name}. Try again.`,
    )
  }
  const oid = claims.oid
  if (claims.tid !== school.tenantId || claims.nonce !== flow.nonce || typeof oid !== "string")
    return fail(
      "That account belongs to another organisation",
      `Sign in with your ${school.name} staff account.`,
    )
  if (!guid.test(oid)) return fail("Sign-in failed", "Microsoft didn't send an account ID.")
  const known = await env.DB.prepare("SELECT active FROM users WHERE id = ?")
    .bind(`entra:${school.id}:${oid.toLowerCase()}`)
    .first<{ active: number }>()
  if (known && !known.active)
    return fail(
      "Your yt4l account is turned off",
      `${school.name}'s IT team turned off your account through provisioning.`,
    )
  const email = String(claims.email || claims.preferred_username || "")
  const name = typeof claims.name === "string" ? claims.name : null
  // Unknown is not empty: an overage marker or a missing claim keeps the last known groups.
  const groups = Array.isArray(claims.groups)
    ? claims.groups.filter((id): id is string => typeof id === "string" && guid.test(id))
    : null
  const names = school.graphConsent
    ? await groupNames(data.access_token, groups ?? [])
    : new Map<string, string>()
  const userId = `entra:${school.id}:${oid.toLowerCase()}`
  const now = Date.now()
  const token = randomToken()
  const db = env.DB
  await db.batch([
    db
      .prepare(`INSERT INTO users (id, email, schoolId, name) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name`)
      .bind(userId, email, school.id, name),
    ...(flow.setup
      ? [
          db
            .prepare(`UPDATE setup_links SET usedBy = ? WHERE hash = ? AND schoolId = ?
          AND usedBy IS NULL AND expiresAt > ?`)
            .bind(userId, flow.setup, school.id, now),
          db
            .prepare(`UPDATE users SET role = 'admin' WHERE id = ?
          AND EXISTS (SELECT 1 FROM setup_links WHERE hash = ? AND usedBy = ?)`)
            .bind(userId, flow.setup, userId),
        ]
      : []),
    ...(groups
      ? [
          db
            .prepare(
              "DELETE FROM group_members WHERE schoolId = ? AND userId = ? AND source = 'signin'",
            )
            .bind(school.id, userId),
          ...groups.slice(0, 200).flatMap((groupId) => [
            db
              .prepare(`INSERT INTO directory_groups (schoolId, groupId, label) VALUES (?1, ?2, coalesce(?3, ''))
                ON CONFLICT(schoolId, groupId) DO UPDATE SET label = coalesce(?3, label)`)
              .bind(school.id, groupId.toLowerCase(), names.get(groupId.toLowerCase()) ?? null),
            db
              .prepare(
                "INSERT INTO group_members (schoolId, groupId, userId, source, confirmedAt) VALUES (?, ?, ?, 'signin', ?)",
              )
              .bind(school.id, groupId.toLowerCase(), userId, now),
          ]),
        ]
      : []),
    ...syncTeams(db, school.id, now),
    db.prepare("DELETE FROM sessions WHERE userId = ? AND expiresAt < ?").bind(userId, now),
    db
      .prepare("INSERT INTO sessions (hash, schoolId, userId, expiresAt) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), school.id, userId, now + SESSION_SECONDS * 1000),
  ])
  const headers = new Headers({ Location: "/" })
  headers.append("Set-Cookie", clear)
  headers.append("Set-Cookie", cookie(SESSION_COOKIE, token, SESSION_SECONDS))
  return new Response(null, { status: 303, headers })
}

async function setup(request: Request, env: Env, school: School, url: URL) {
  const form = request.method === "POST" ? await request.formData() : null
  const token = String(form?.get("token") ?? url.searchParams.get("token") ?? "")
  const hash = await sha256(token)
  const link = token
    ? await env.DB.prepare(
        "SELECT email FROM setup_links WHERE hash = ? AND schoolId = ? AND usedBy IS NULL AND expiresAt > ?",
      )
        .bind(hash, school.id, Date.now())
        .first<{ email: string }>()
    : null
  if (!link)
    return problem(
      school,
      "This setup link doesn't work",
      "It has expired or was already used. Ask yt4l for a new one.",
      404,
    )
  // Once an app is saved, the link offers sign-in directly, so a retry needs no secret.
  if (
    !form &&
    !url.searchParams.has("replace") &&
    school.clientId &&
    (await currentSecret(env, school.id))
  ) {
    const next = await authorize(env, school, url.origin, hash)
    return page(
      school,
      `<h1>Finish setting up yt4l</h1><p>The app registration <code>${escape(school.clientId)}</code> is saved. Sign in with your own staff account to finish; you become ${escape(school.name)}'s first yt4l administrator.</p><a class="button" href="${escape(next.url)}">Continue with Microsoft</a><p class="foot">To use a different app or secret, <a href="/setup?token=${escape(token)}&amp;replace=1">enter them again</a>.</p>`,
      200,
      { "Set-Cookie": next.cookie },
    )
  }
  const values = {
    clientId: String(form?.get("clientId") ?? school.clientId ?? "").trim(),
    expiresAt: String(form?.get("expiresAt") ?? "").trim(),
  }
  let error = ""
  if (form) {
    const secret = String(form.get("secret") ?? "").trim()
    if (!sameOrigin(request, url)) error = "Reload this page and try again."
    else if (!guid.test(values.clientId))
      error = "Enter the Application (client) ID from the app registration's Overview."
    else if (!secret || secret.length > 512) error = "Paste the client secret's Value."
    else if (values.expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(values.expiresAt))
      error = "Enter the expiry as a date."
    else error = (await checkSecret(school.tenantId, values.clientId, secret)) ?? ""
    if (!error) {
      await env.DB.batch([
        env.DB.prepare("UPDATE schools SET clientId = ? WHERE id = ?").bind(
          values.clientId.toLowerCase(),
          school.id,
        ),
        env.DB.prepare("DELETE FROM school_secrets WHERE schoolId = ?").bind(school.id),
        await saveSecret(env, school.id, secret, values.expiresAt || null),
      ])
      const next = await authorize(
        env,
        { ...school, clientId: values.clientId.toLowerCase() },
        url.origin,
        hash,
      )
      // A link, not a redirect: CSP form-action would block a POST redirecting to Microsoft.
      return page(
        school,
        `<h1>Saved. Now sign in to finish</h1><p>Microsoft accepted the client ID and secret. Sign in once with your own staff account. yt4l checks the groups claim arrives and makes you ${escape(school.name)}'s first yt4l administrator.</p><a class="button" href="${escape(next.url)}">Continue with Microsoft</a>`,
        200,
        { "Set-Cookie": next.cookie },
      )
    }
  }
  return page(
    school,
    `<h1>Connect your yt4l app</h1><p>Follow the IT onboarding guide in the Microsoft Entra admin center, then enter what the yt4l app registration gave you. Only accounts from your tenant can sign in at this address.</p>
${error ? `<div class="alert" role="alert">${escape(error)}</div>` : ""}
<dl><dt>Tenant ID</dt><dd><code>${escape(school.tenantId)}</code></dd><dt>Redirect URI</dt><dd><code>${escape(url.origin)}/auth/callback</code></dd><dt>Setup link for</dt><dd>${escape(link.email)}</dd></dl>
<form method="post" action="/setup"><input type="hidden" name="token" value="${escape(token)}">
<label for="clientId">Application (client) ID</label><input id="clientId" name="clientId" required autocomplete="off" value="${escape(values.clientId)}">
<label for="secret">Client secret value</label><input id="secret" name="secret" type="password" required autocomplete="off" placeholder="Paste the Value, not the Secret ID">
<label for="expiresAt">Secret expires (optional)</label><input id="expiresAt" name="expiresAt" type="date" value="${escape(values.expiresAt)}">
<button type="submit">Check and save</button></form>`,
    error ? 400 : 200,
  )
}

// Signed-out requests on a school's host only reach these pages; everything else needs a session.
export async function schoolRequest(
  request: Request,
  env: Env,
  school: School,
): Promise<{ identity: Identity } | { response: Response }> {
  const url = new URL(request.url)
  const path = url.pathname
  if (path === "/setup" && ["GET", "POST"].includes(request.method))
    return { response: await setup(request, env, school, url) }
  if (path === "/auth/callback" && request.method === "GET")
    return { response: await callback(request, env, school, url) }
  if (path === "/auth/start" && request.method === "GET") {
    if (!school.clientId || !(await currentSecret(env, school.id)))
      return { response: new Response(null, { status: 303, headers: { Location: "/sign-in" } }) }
    const next = await authorize(env, school, url.origin)
    return {
      response: new Response(null, {
        status: 302,
        headers: { Location: next.url, "Set-Cookie": next.cookie },
      }),
    }
  }
  const token = cookies(request)[SESSION_COOKIE]
  const hash = token ? await sha256(token) : ""
  if (path === "/auth/sign-out" && request.method === "POST") {
    if (!sameOrigin(request, url)) return { response: json({ error: "Invalid origin" }, 403) }
    await env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(hash).run()
    return {
      response: new Response(null, {
        status: 303,
        headers: { Location: "/sign-in", "Set-Cookie": cookie(SESSION_COOKIE, "", 0) },
      }),
    }
  }
  if (path === "/sign-in" && request.method === "GET") {
    const ready = school.clientId && (await currentSecret(env, school.id))
    return {
      response: page(
        school,
        ready
          ? `<h1>Sign in</h1><p>Use your ${escape(school.name)} staff Microsoft account. yt4l never sees your password.</p><a class="button" href="/auth/start">Continue with Microsoft</a><p class="foot">Only staff your school assigned to yt4l can sign in.</p>`
          : `<h1>Sign in</h1><div class="alert" role="alert">${escape(school.name)} hasn't finished setting up yt4l. Your IT team needs to complete the setup link.</div>`,
      ),
    }
  }
  const session = token
    ? await env.DB.prepare(`SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.userId
      WHERE s.hash = ? AND s.schoolId = ? AND s.expiresAt > ? AND u.schoolId = ? AND u.active = 1`)
        .bind(hash, school.id, Date.now(), school.id)
        .first<{ id: string; email: string }>()
    : null
  if (session) return { identity: { ...session, schoolId: school.id } }
  if (path.startsWith("/api/") || path.startsWith("/media/"))
    return { response: json({ error: "Sign in with your school Microsoft account." }, 401) }
  return { response: new Response(null, { status: 303, headers: { Location: "/sign-in" } }) }
}

// School administrators manage the client secret and which groups feed which teams.
export async function schoolSettings(request: Request, env: Env, user: StaffUser) {
  if (!user.schoolId || user.role !== "admin")
    return json({ error: "Only a school administrator can change school settings." }, 403)
  const db = env.DB
  const url = new URL(request.url)
  const schoolId = user.schoolId
  const school = (await db
    .prepare("SELECT id, host, name, tenantId, clientId FROM schools WHERE id = ?")
    .bind(schoolId)
    .first<School>())!
  const write = request.method !== "GET"
  if (write && request.headers.get("Origin") !== url.origin)
    return json({ error: "Invalid origin" }, 403)
  let input: Record<string, unknown> = {}
  if (write && request.method !== "DELETE") {
    const body = await request.text()
    if (body.length > 4096) return json({ error: "Request too large" }, 413)
    try {
      input = JSON.parse(body)
    } catch {
      return json({ error: "Invalid JSON" }, 400)
    }
  }
  const path = url.pathname
  if (path === "/api/school" && request.method === "GET") {
    const [secrets, groups, teams, scim, tokens, provisioned] = await Promise.all([
      db
        .prepare(
          "SELECT id, last4, expiresAt, addedAt FROM school_secrets WHERE schoolId = ? ORDER BY addedAt DESC",
        )
        .bind(schoolId)
        .all(),
      db
        .prepare(`SELECT g.groupId, g.label, l.teamId, l.role, t.name AS teamName,
        (SELECT count(DISTINCT m.userId) FROM group_members m JOIN users u ON u.id = m.userId
          AND u.active = 1 WHERE m.schoolId = g.schoolId AND m.groupId = g.groupId
          AND (m.source = 'scim' OR m.confirmedAt > ?)) AS members
        FROM directory_groups g LEFT JOIN group_links l ON l.schoolId = g.schoolId AND l.groupId = g.groupId
        LEFT JOIN teams t ON t.id = l.teamId WHERE g.schoolId = ?
        ORDER BY g.label = '', lower(g.label), g.groupId`)
        .bind(Date.now() - LAPSE_MS, schoolId)
        .all(),
      db
        .prepare("SELECT id, name FROM teams WHERE schoolId = ? ORDER BY name")
        .bind(schoolId)
        .all(),
      db
        .prepare("SELECT scimKeepName, scimKeepEmail, scimIgnored FROM schools WHERE id = ?")
        .bind(schoolId)
        .first<{ scimKeepName: number; scimKeepEmail: number; scimIgnored: string }>(),
      db
        .prepare(
          "SELECT id, label, createdAt, lastUsedAt FROM scim_tokens WHERE schoolId = ? ORDER BY createdAt",
        )
        .bind(schoolId)
        .all(),
      db
        .prepare(`SELECT (SELECT count(*) FROM users WHERE schoolId = ?1 AND scimUserName IS NOT NULL) AS users,
        (SELECT count(*) FROM directory_groups WHERE schoolId = ?1 AND scim = 1) AS groups`)
        .bind(schoolId)
        .first<{ users: number; groups: number }>(),
    ])
    return json({
      name: school.name,
      tenantId: school.tenantId,
      clientId: school.clientId,
      redirectUri: `${url.origin}/auth/callback`,
      secrets: secrets.results,
      groups: groups.results,
      teams: teams.results,
      scim: {
        url: `${url.origin}/scim/v2`,
        tokens: tokens.results,
        keepName: Boolean(scim?.scimKeepName),
        keepEmail: Boolean(scim?.scimKeepEmail),
        ignored: JSON.parse(scim?.scimIgnored ?? "[]"),
        users: provisioned?.users ?? 0,
        groups: provisioned?.groups ?? 0,
      },
    })
  }
  if (path === "/api/school/scim/tokens" && request.method === "POST") {
    const label = typeof input.label === "string" ? input.label.trim().slice(0, 60) : ""
    // The token is shown once; only its hash is kept. Two tokens let Entra switch over.
    const token = `yt4l_scim_${randomToken()}`
    const result = await db
      .prepare(`INSERT INTO scim_tokens (id, schoolId, hash, label, createdAt)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM scim_tokens WHERE schoolId = ?) < 2`)
      .bind(
        crypto.randomUUID(),
        schoolId,
        await sha256(token),
        label || `token ${new Date().toISOString().slice(0, 10)}`,
        Date.now(),
        schoolId,
      )
      .run()
    return result.meta.changes
      ? json({ token }, 201)
      : json({ error: "Revoke one of the two tokens before creating another." }, 409)
  }
  const scimToken = /^\/api\/school\/scim\/tokens\/([a-f0-9-]{36})$/.exec(path)
  if (scimToken && request.method === "DELETE") {
    const result = await db
      .prepare("DELETE FROM scim_tokens WHERE id = ? AND schoolId = ?")
      .bind(scimToken[1], schoolId)
      .run()
    return result.meta.changes ? json({ deleted: true }) : json({ error: "Token not found" }, 404)
  }
  if (path === "/api/school/scim" && request.method === "PUT") {
    const flag = (value: unknown) => (typeof value === "boolean" ? Number(value) : null)
    await db
      .prepare(`UPDATE schools SET scimKeepName = coalesce(?, scimKeepName),
      scimKeepEmail = coalesce(?, scimKeepEmail),
      scimIgnored = CASE WHEN ? THEN '[]' ELSE scimIgnored END WHERE id = ?`)
      .bind(
        flag(input.keepName),
        flag(input.keepEmail),
        input.clearIgnored === true ? 1 : 0,
        schoolId,
      )
      .run()
    return json({ saved: true })
  }
  if (path === "/api/school/consent" && request.method === "POST") {
    const next = await adminConsent(env, school, url.origin)
    return new Response(JSON.stringify({ url: next.url }), {
      headers: { "Content-Type": "application/json", "Set-Cookie": next.cookie },
    })
  }
  if (path === "/api/school/secrets" && request.method === "POST") {
    const secret = typeof input.secret === "string" ? input.secret.trim() : ""
    const expiresAt = typeof input.expiresAt === "string" ? input.expiresAt : ""
    if (!secret || secret.length > 512 || (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)))
      return json({ error: "Paste the client secret's Value and its expiry date." }, 400)
    const error = await checkSecret(school.tenantId, school.clientId ?? "", secret)
    if (error) return json({ error }, 400)
    // Keep at most two: the new secret and the one Entra is replacing.
    await db.batch([
      await saveSecret(env, schoolId, secret, expiresAt || null),
      db
        .prepare(`DELETE FROM school_secrets WHERE schoolId = ? AND id NOT IN
        (SELECT id FROM school_secrets WHERE schoolId = ? ORDER BY addedAt DESC LIMIT 2)`)
        .bind(schoolId, schoolId),
    ])
    return json({ saved: true }, 201)
  }
  const secret = /^\/api\/school\/secrets\/([a-f0-9-]{36})$/.exec(path)
  if (secret && request.method === "DELETE") {
    const result = await db
      .prepare(`DELETE FROM school_secrets WHERE id = ? AND schoolId = ?
      AND (SELECT count(*) FROM school_secrets WHERE schoolId = ?) > 1`)
      .bind(secret[1], schoolId, schoolId)
      .run()
    return result.meta.changes
      ? json({ deleted: true })
      : json({ error: "Keep at least one secret, or nobody can sign in." }, 409)
  }
  const group = /^\/api\/school\/groups\/([^/]+)$/.exec(path)
  if (group && request.method === "PUT") {
    if (!guid.test(group[1]))
      return json({ error: "Paste the group's Object ID from Entra, such as 3f2c9b1e-…" }, 400)
    const groupId = group[1].toLowerCase()
    const label = typeof input.label === "string" ? input.label.trim().slice(0, 120) : null
    const role = input.role === "editor" ? "editor" : input.role === "viewer" ? "viewer" : null
    const statements = [
      db
        .prepare(`INSERT INTO directory_groups (schoolId, groupId, label) VALUES (?, ?, coalesce(?, ''))
        ON CONFLICT(schoolId, groupId) DO UPDATE SET label = coalesce(?, label)`)
        .bind(schoolId, groupId, label, label),
    ]
    if (input.unlink === true)
      statements.push(
        db
          .prepare("DELETE FROM group_links WHERE schoolId = ? AND groupId = ?")
          .bind(schoolId, groupId),
      )
    else if (role) {
      let teamId = typeof input.teamId === "string" ? input.teamId : ""
      if (teamId) {
        const team = await db
          .prepare("SELECT 1 FROM teams WHERE id = ? AND schoolId = ?")
          .bind(teamId, schoolId)
          .first()
        if (!team) return json({ error: "Choose one of your school's teams." }, 400)
      } else {
        const name = typeof input.teamName === "string" ? input.teamName.trim() : ""
        if (!name || name.length > 120)
          return json({ error: "Enter a team name (1–120 characters)." }, 400)
        // The admin who creates a team owns it; groups never grant ownership.
        teamId = crypto.randomUUID()
        statements.push(
          db
            .prepare("INSERT INTO teams (id, name, schoolId) VALUES (?, ?, ?)")
            .bind(teamId, name, schoolId),
          db
            .prepare(
              "INSERT INTO memberships (teamId, userId, role, source) VALUES (?, ?, 'owner', 'manual')",
            )
            .bind(teamId, user.id),
        )
      }
      statements.push(
        db
          .prepare(`INSERT INTO group_links (schoolId, groupId, teamId, role) VALUES (?, ?, ?, ?)
          ON CONFLICT(schoolId, groupId) DO UPDATE SET teamId = excluded.teamId, role = excluded.role`)
          .bind(schoolId, groupId, teamId, role),
      )
    }
    await db.batch([...statements, ...syncTeams(db, schoolId)])
    return json({ saved: true })
  }
  return json({ error: "Not found" }, 404)
}
