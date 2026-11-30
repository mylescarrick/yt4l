import type { Env } from "./index"
import type { School } from "./schools"
import { syncTeams } from "./schools"
import { sha256 } from "./vault"

// SCIM 2.0 provisioning from a school's Entra enterprise app, at https://<school host>/scim/v2.
// A user's SCIM id is their Entra object ID, so SCIM and sign-in share one `entra:<school>:<oid>`
// row and SCIM can never rebind an account. Groups are keyed on their object ID the same way.
// Deactivation and deletion turn accounts off but keep them, so playlists survive.

const USER = "urn:ietf:params:scim:schemas:core:2.0:User"
const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group"
const LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse"
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp"
const ERROR = "urn:ietf:params:scim:api:messages:2.0:Error"
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Attributes a provisioning request may carry without being reported as dropped.
const structural = new Set(["schemas", "id", "meta"])

class ScimError extends Error {
  constructor(
    readonly status: number,
    detail: string,
    readonly scimType?: string,
  ) {
    super(detail)
  }
}
// Entra retries 5xx but not 4xx, so every refusal of bad input is a 4xx with a reason.
const scim = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/scim+json" },
  })
const failure = (status: number, detail: string, scimType?: string) =>
  scim(
    { schemas: [ERROR], status: String(status), ...(scimType ? { scimType } : {}), detail },
    status,
  )

interface UserRow {
  id: string
  email: string
  name: string | null
  active: number
  scimUserName: string
}
interface Settings {
  scimKeepName: number
  scimKeepEmail: number
  scimIgnored: string
}
// The parts of a user or group a request sets; anything else is dropped and reported by name.
interface Changes {
  externalId?: string
  userName?: string
  active?: boolean
  displayName?: string
  email?: string
  members?: { op: "add" | "remove" | "replace" | "clear"; ids: string[] }[]
}

const oidOf = (userId: string) => userId.slice(userId.lastIndexOf(":") + 1)
// Report an attribute by its root, such as phoneNumbers or department, never its value.
const rootOf = (path: string) =>
  path.startsWith("urn:")
    ? path.slice(path.lastIndexOf(":") + 1).split(/[.[]/)[0]
    : path.split(/[.[]/)[0]

function bool(value: unknown) {
  // Entra sends booleans as "True" and "False" strings in some PATCH requests.
  if (typeof value === "boolean") return value
  if (typeof value === "string" && /^(true|false)$/i.test(value.trim()))
    return value.trim().toLowerCase() === "true"
  throw new ScimError(400, "active must be true or false.", "invalidValue")
}
function text(value: unknown, field: string, max = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new ScimError(400, `${field} must be text of 1–${max} characters.`, "invalidValue")
  return value.trim()
}
function memberIds(value: unknown) {
  // A malformed member list is refused rather than read as "no members".
  if (!Array.isArray(value)) throw new ScimError(400, "members must be a list.", "invalidValue")
  return value.map((member) => {
    const id = member?.value
    if (typeof id !== "string" || !guid.test(id))
      throw new ScimError(400, "Each member value must be an Entra object ID.", "invalidValue")
    return id.toLowerCase()
  })
}
function work(emails: unknown) {
  if (!Array.isArray(emails)) return undefined
  const chosen =
    emails.find((e) => e?.type === "work") ?? emails.find((e) => e?.primary === true) ?? emails[0]
  return typeof chosen?.value === "string" ? text(chosen.value, "email") : undefined
}

// Reads one attribute (from a resource body or a PATCH path) into changes.
function apply(changes: Changes, ignored: Set<string>, path: string, value: unknown) {
  const name = path.toLowerCase()
  if (name === "externalid") changes.externalId = text(value, "externalId")
  else if (name === "username") changes.userName = text(value, "userName")
  else if (name === "active") changes.active = bool(value)
  else if (name === "displayname") changes.displayName = text(value, "displayName", 256)
  else if (name === "emails") changes.email = work(value)
  else if (/^emails\[type eq "work"\]\.value$/.test(name)) changes.email = text(value, "email")
  else if (name === "members") changes.members = [{ op: "add", ids: memberIds(value) }]
  else if (path.startsWith("urn:") && value && typeof value === "object" && !Array.isArray(value))
    for (const key of Object.keys(value)) ignored.add(key)
  else if (!structural.has(path)) ignored.add(rootOf(path))
}
function fromResource(body: Record<string, unknown>) {
  const changes: Changes = {}
  const ignored = new Set<string>()
  for (const [key, value] of Object.entries(body)) apply(changes, ignored, key, value)
  return { changes, ignored }
}
function fromPatch(body: Record<string, unknown>) {
  if (
    !Array.isArray(body.schemas) ||
    !body.schemas.includes(PATCH) ||
    !Array.isArray(body.Operations)
  )
    throw new ScimError(400, "Expected a PatchOp with Operations.", "invalidSyntax")
  const changes: Changes = {}
  const ignored = new Set<string>()
  const members: NonNullable<Changes["members"]> = []
  for (const operation of body.Operations as Record<string, unknown>[]) {
    const op = String(operation?.op ?? "").toLowerCase()
    const path = typeof operation?.path === "string" ? operation.path.trim() : ""
    if (!["add", "replace", "remove"].includes(op))
      throw new ScimError(400, `Unsupported op ${String(operation?.op)}.`, "invalidSyntax")
    const member = /^members\[value eq "([^"]+)"\]$/i.exec(path)
    if (member) {
      if (op !== "remove")
        throw new ScimError(400, "Only remove may target one member.", "invalidPath")
      members.push({ op: "remove", ids: memberIds([{ value: member[1] }]) })
    } else if (path.toLowerCase() === "members") {
      if (op === "remove")
        members.push(
          operation.value === undefined
            ? { op: "clear", ids: [] }
            : { op: "remove", ids: memberIds(operation.value) },
        )
      else {
        const ids = memberIds(operation.value)
        // Entra sends membership deltas as `replace members`; only an empty list clears.
        members.push(op === "replace" && !ids.length ? { op: "clear", ids } : { op: "add", ids })
      }
    } else if (op === "remove") {
      if (!path) throw new ScimError(400, "remove needs a path.", "noTarget")
      if (path.toLowerCase() === "active") changes.active = false
      else ignored.add(rootOf(path))
    } else if (path) apply(changes, ignored, path, operation.value)
    else if (operation.value && typeof operation.value === "object")
      for (const [key, value] of Object.entries(operation.value))
        apply(changes, ignored, key, value)
    else
      throw new ScimError(400, "An operation without a path needs an object value.", "invalidValue")
  }
  if (members.length) changes.members = members
  return { changes, ignored }
}

// Only `eq` on the attributes Entra matches on; anything else is refused, never "match all".
function filterOf(raw: string | null, allowed: string[]) {
  if (!raw) return null
  const pair = /^id eq "([^"]+)" and members\[value eq "([^"]+)"\]$/i.exec(raw.trim())
  if (pair && allowed.includes("id")) return { attribute: "id", value: pair[1], member: pair[2] }
  const match = /^(\w+) eq "((?:[^"\\]|\\.)*)"$/i.exec(raw.trim())
  const attribute = match && allowed.find((a) => a.toLowerCase() === match[1].toLowerCase())
  if (!match || !attribute)
    throw new ScimError(
      400,
      `Unsupported filter. Use ${allowed.join(", ")} eq "…".`,
      "invalidFilter",
    )
  return { attribute, value: match[2].replace(/\\(.)/g, "$1"), member: undefined }
}

export async function scimRequest(request: Request, env: Env, school: School) {
  try {
    return await handle(request, env, school)
  } catch (error) {
    if (error instanceof ScimError) return failure(error.status, error.message, error.scimType)
    console.error("SCIM request failed", school.id, error instanceof Error ? error.name : "Unknown")
    return failure(500, "yt4l couldn't complete this request. Entra will retry it.")
  }
}

async function handle(request: Request, env: Env, school: School) {
  const db = env.DB
  // The bearer check comes before any routing, so even discovery needs a token.
  const bearer = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1]
  const token = bearer
    ? await db
        .prepare("SELECT id FROM scim_tokens WHERE hash = ? AND schoolId = ?")
        .bind(await sha256(bearer), school.id)
        .first<{ id: string }>()
    : null
  if (!token) return failure(401, "Use a SCIM token from this school's yt4l settings.")
  const now = Date.now()
  await db
    .prepare(
      "UPDATE scim_tokens SET lastUsedAt = ? WHERE id = ? AND (lastUsedAt IS NULL OR lastUsedAt < ?)",
    )
    .bind(now, token.id, now - 60_000)
    .run()

  const url = new URL(request.url)
  const path = url.pathname.replace(/\/+$/, "").slice("/scim/v2".length)
  const base = `${url.origin}/scim/v2`
  const method = request.method
  let body: Record<string, unknown> = {}
  if (["POST", "PUT", "PATCH"].includes(method)) {
    const raw = await request.text()
    if (raw.length > 1024 * 1024) return failure(413, "Request too large.", "tooMany")
    try {
      body = JSON.parse(raw)
    } catch {
      return failure(400, "Invalid JSON.", "invalidSyntax")
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return failure(400, "Expected a JSON object.", "invalidSyntax")
  }
  const settings = (await db
    .prepare("SELECT scimKeepName, scimKeepEmail, scimIgnored FROM schools WHERE id = ?")
    .bind(school.id)
    .first<Settings>())!

  // Names of dropped attributes (never values), so the mapping screen can show what to remove.
  async function note(ignored: Set<string>) {
    const known = JSON.parse(settings.scimIgnored) as string[]
    const added = [...ignored].filter((name) => name && !known.includes(name))
    if (!added.length) return
    settings.scimIgnored = JSON.stringify([...known, ...added].slice(0, 40))
    await db
      .prepare("UPDATE schools SET scimIgnored = ? WHERE id = ?")
      .bind(settings.scimIgnored, school.id)
      .run()
  }

  if (method === "GET" && path === "/ServiceProviderConfig")
    return scim({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 100 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        { type: "oauthbearertoken", name: "Bearer token", description: "A yt4l SCIM token" },
      ],
    })
  if (method === "GET" && path === "/ResourceTypes")
    return list(
      [
        { name: "User", endpoint: "/Users", schema: USER },
        { name: "Group", endpoint: "/Groups", schema: GROUP },
      ].map((type) => ({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
        id: type.name,
        ...type,
      })),
      2,
      1,
    )
  if (method === "GET" && path === "/Schemas")
    return list(
      [
        {
          id: USER,
          name: "User",
          attributes: ["userName", "externalId", "active", "displayName", "emails"],
        },
        { id: GROUP, name: "Group", attributes: ["displayName", "externalId", "members"] },
      ].map(({ attributes, ...schema }) => ({
        ...schema,
        attributes: attributes.map((name) => ({
          name,
          type: name === "active" ? "boolean" : "string",
        })),
      })),
      2,
      1,
    )

  const start = Math.max(1, Number(url.searchParams.get("startIndex")) || 1)
  const count = Math.min(100, Math.max(0, Number(url.searchParams.get("count") ?? 100) || 0))

  function list(resources: unknown[], total: number, startIndex = start) {
    return scim({
      schemas: [LIST],
      totalResults: total,
      startIndex,
      itemsPerPage: resources.length,
      Resources: resources,
    })
  }

  // Users
  const userPath = /^\/Users(?:\/([^/]+))?$/.exec(path)
  if (userPath) {
    const render = (row: UserRow) => ({
      schemas: [USER],
      id: oidOf(row.id),
      externalId: oidOf(row.id),
      userName: row.scimUserName,
      active: Boolean(row.active),
      ...(settings.scimKeepName && row.name ? { displayName: row.name } : {}),
      ...(settings.scimKeepEmail
        ? { emails: [{ value: row.email, type: "work", primary: true }] }
        : {}),
      meta: { resourceType: "User", location: `${base}/Users/${oidOf(row.id)}` },
    })
    const columns = "id, email, name, active, scimUserName"
    const find = (oid: string) =>
      guid.test(oid)
        ? db
            .prepare(
              `SELECT ${columns} FROM users WHERE id = ? AND schoolId = ? AND scimUserName IS NOT NULL`,
            )
            .bind(`entra:${school.id}:${oid.toLowerCase()}`, school.id)
            .first<UserRow>()
        : Promise.resolve(null)

    if (!userPath[1] && method === "GET") {
      const filter = filterOf(url.searchParams.get("filter"), ["userName", "externalId", "id"])
      if (filter) {
        const row =
          filter.attribute === "userName"
            ? await db
                .prepare(
                  `SELECT ${columns} FROM users WHERE schoolId = ? AND lower(scimUserName) = lower(?)`,
                )
                .bind(school.id, filter.value)
                .first<UserRow>()
            : await find(filter.value)
        return list(row && count ? [render(row)] : [], row ? 1 : 0)
      }
      const [rows, total] = await Promise.all([
        db
          .prepare(
            `SELECT ${columns} FROM users WHERE schoolId = ? AND scimUserName IS NOT NULL ORDER BY id LIMIT ? OFFSET ?`,
          )
          .bind(school.id, count, start - 1)
          .all<UserRow>(),
        db
          .prepare(
            "SELECT count(*) AS n FROM users WHERE schoolId = ? AND scimUserName IS NOT NULL",
          )
          .bind(school.id)
          .first<{ n: number }>(),
      ])
      return list(rows.results.map(render), total?.n ?? 0)
    }

    if (!userPath[1] && method === "POST") {
      const { changes, ignored } = fromResource(body)
      const oid = changes.externalId?.toLowerCase()
      // The externalId must be the Entra object ID; a reused address can't take over an account.
      if (!oid || !guid.test(oid))
        return failure(400, "Map externalId from objectId in Entra.", "invalidValue")
      if (!changes.userName) return failure(400, "userName is required.", "invalidValue")
      const id = `entra:${school.id}:${oid}`
      const clash = await db
        .prepare(
          "SELECT 1 FROM users WHERE schoolId = ? AND scimUserName IS NOT NULL AND (id = ? OR lower(scimUserName) = lower(?))",
        )
        .bind(school.id, id, changes.userName)
        .first()
      if (clash) return failure(409, "That user is already provisioned.", "uniqueness")
      await write(id, changes, true)
      await note(ignored)
      return scim(render((await find(oid))!), 201)
    }

    const oid = userPath[1]?.toLowerCase() ?? ""
    const existing = await find(oid)
    if (!existing) return failure(404, "User not found.", "noTarget")
    if (method === "GET") return scim(render(existing))
    if (method === "DELETE") {
      // Deletion releases the provisioning link and turns the account off; playlists stay.
      await db.batch([
        db
          .prepare("UPDATE users SET active = 0, scimUserName = NULL WHERE id = ?")
          .bind(existing.id),
        db
          .prepare(
            "DELETE FROM group_members WHERE schoolId = ? AND userId = ? AND source = 'scim'",
          )
          .bind(school.id, existing.id),
        db.prepare("DELETE FROM sessions WHERE userId = ?").bind(existing.id),
        ...syncTeams(db, school.id),
      ])
      return scim(null, 204)
    }
    if (method === "PUT" || method === "PATCH") {
      const { changes, ignored } = method === "PUT" ? fromResource(body) : fromPatch(body)
      if (changes.externalId && changes.externalId.toLowerCase() !== oid)
        return failure(400, "externalId is the Entra object ID and can't change.", "mutability")
      if (changes.members) return failure(400, "Users have no members.", "invalidPath")
      if (
        changes.userName &&
        changes.userName.toLowerCase() !== existing.scimUserName.toLowerCase()
      ) {
        const taken = await db
          .prepare(
            "SELECT 1 FROM users WHERE schoolId = ? AND id != ? AND lower(scimUserName) = lower(?)",
          )
          .bind(school.id, existing.id, changes.userName)
          .first()
        if (taken) return failure(409, "Another user has that userName.", "uniqueness")
      }
      await write(existing.id, changes, false)
      await note(ignored)
      return scim(render((await find(oid))!))
    }
    return failure(405, "Method not allowed.")
  }

  // Creates or updates a user row; turning an account off also ends its sessions.
  async function write(id: string, changes: Changes, create: boolean) {
    const name = settings.scimKeepName ? (changes.displayName ?? null) : null
    const email = settings.scimKeepEmail ? (changes.email ?? null) : null
    await db.batch([
      create
        ? db
            .prepare(`INSERT INTO users (id, email, schoolId, name, scimUserName, active)
            VALUES (?1, coalesce(?2, ?3), ?4, ?5, ?3, ?6)
            ON CONFLICT(id) DO UPDATE SET scimUserName = ?3, active = ?6,
              email = coalesce(?2, email), name = coalesce(?5, name)`)
            .bind(id, email, changes.userName!, school.id, name, changes.active === false ? 0 : 1)
        : db
            .prepare(`UPDATE users SET scimUserName = coalesce(?1, scimUserName),
            active = coalesce(?2, active), email = coalesce(?3, email), name = coalesce(?4, name)
            WHERE id = ?5`)
            .bind(
              changes.userName ?? null,
              changes.active === undefined ? null : Number(changes.active),
              email,
              name,
              id,
            ),
      ...(changes.active === false
        ? [db.prepare("DELETE FROM sessions WHERE userId = ?").bind(id)]
        : []),
      ...syncTeams(db, school.id),
    ])
  }

  // Groups
  const groupPath = /^\/Groups(?:\/([^/]+))?$/.exec(path)
  if (groupPath) {
    const withMembers = !/\bmembers\b/i.test(url.searchParams.get("excludedAttributes") ?? "")
    const render = async (group: { groupId: string; label: string }) => ({
      schemas: [GROUP],
      id: group.groupId,
      externalId: group.groupId,
      displayName: group.label,
      ...(withMembers
        ? {
            members: (
              await db
                .prepare(
                  "SELECT userId FROM group_members WHERE schoolId = ? AND groupId = ? AND source = 'scim' ORDER BY userId",
                )
                .bind(school.id, group.groupId)
                .all<{ userId: string }>()
            ).results.map((m) => ({ value: oidOf(m.userId) })),
          }
        : {}),
      meta: { resourceType: "Group", location: `${base}/Groups/${group.groupId}` },
    })
    const find = (groupId: string) =>
      guid.test(groupId)
        ? db
            .prepare(
              "SELECT groupId, label FROM directory_groups WHERE schoolId = ? AND groupId = ? AND scim = 1",
            )
            .bind(school.id, groupId.toLowerCase())
            .first<{ groupId: string; label: string }>()
        : Promise.resolve(null)
    // Membership changes for one group, applied in one batch with the team sync.
    const memberStatements = (groupId: string, members: NonNullable<Changes["members"]>) =>
      members.flatMap(({ op, ids }) =>
        op === "clear"
          ? [
              db
                .prepare(
                  "DELETE FROM group_members WHERE schoolId = ? AND groupId = ? AND source = 'scim'",
                )
                .bind(school.id, groupId),
            ]
          : ids.map((oid) =>
              op === "remove"
                ? db
                    .prepare(
                      "DELETE FROM group_members WHERE schoolId = ? AND groupId = ? AND userId = ? AND source = 'scim'",
                    )
                    .bind(school.id, groupId, `entra:${school.id}:${oid}`)
                : // Members yt4l doesn't know yet are skipped; they join when provisioned or at sign-in.
                  db
                    .prepare(`INSERT OR IGNORE INTO group_members (schoolId, groupId, userId, source, confirmedAt)
                    SELECT ?1, ?2, id, 'scim', ?3 FROM users WHERE id = ?4 AND schoolId = ?1`)
                    .bind(school.id, groupId, now, `entra:${school.id}:${oid}`),
            ),
      )

    if (!groupPath[1] && method === "GET") {
      const filter = filterOf(url.searchParams.get("filter"), ["displayName", "externalId", "id"])
      if (filter) {
        let group =
          filter.attribute === "displayName"
            ? await db
                .prepare(
                  "SELECT groupId, label FROM directory_groups WHERE schoolId = ? AND scim = 1 AND lower(label) = lower(?)",
                )
                .bind(school.id, filter.value)
                .first<{ groupId: string; label: string }>()
            : await find(filter.value)
        if (group && filter.member)
          group = (await db
            .prepare(
              "SELECT 1 FROM group_members WHERE schoolId = ? AND groupId = ? AND userId = ? AND source = 'scim'",
            )
            .bind(school.id, group.groupId, `entra:${school.id}:${filter.member.toLowerCase()}`)
            .first())
            ? group
            : null
        return list(group && count ? [await render(group)] : [], group ? 1 : 0)
      }
      const [rows, total] = await Promise.all([
        db
          .prepare(
            "SELECT groupId, label FROM directory_groups WHERE schoolId = ? AND scim = 1 ORDER BY groupId LIMIT ? OFFSET ?",
          )
          .bind(school.id, count, start - 1)
          .all<{ groupId: string; label: string }>(),
        db
          .prepare("SELECT count(*) AS n FROM directory_groups WHERE schoolId = ? AND scim = 1")
          .bind(school.id)
          .first<{ n: number }>(),
      ])
      return list(await Promise.all(rows.results.map(render)), total?.n ?? 0)
    }

    if (!groupPath[1] && method === "POST") {
      const { changes, ignored } = fromResource(body)
      const groupId = changes.externalId?.toLowerCase()
      if (!groupId || !guid.test(groupId))
        return failure(400, "Map the group's externalId from objectId in Entra.", "invalidValue")
      if (!changes.displayName) return failure(400, "displayName is required.", "invalidValue")
      if (await find(groupId))
        return failure(409, "That group is already provisioned.", "uniqueness")
      // A group first seen at sign-in is adopted, keeping any team it's linked to.
      await db.batch([
        db
          .prepare(`INSERT INTO directory_groups (schoolId, groupId, label, scim) VALUES (?1, ?2, ?3, 1)
          ON CONFLICT(schoolId, groupId) DO UPDATE SET label = ?3, scim = 1`)
          .bind(school.id, groupId, changes.displayName),
        ...memberStatements(groupId, changes.members ?? []),
        ...syncTeams(db, school.id),
      ])
      await note(ignored)
      return scim(await render((await find(groupId))!), 201)
    }

    const group = await find(groupPath[1] ?? "")
    if (!group) return failure(404, "Group not found.", "noTarget")
    if (method === "GET") return scim(await render(group))
    if (method === "DELETE") {
      // The team and its link stay; only SCIM's own membership rows go.
      await db.batch([
        db
          .prepare("UPDATE directory_groups SET scim = 0 WHERE schoolId = ? AND groupId = ?")
          .bind(school.id, group.groupId),
        ...memberStatements(group.groupId, [{ op: "clear", ids: [] }]),
        ...syncTeams(db, school.id),
      ])
      return scim(null, 204)
    }
    if (method === "PUT" || method === "PATCH") {
      const { changes, ignored } = method === "PUT" ? fromResource(body) : fromPatch(body)
      if (changes.externalId && changes.externalId.toLowerCase() !== group.groupId)
        return failure(400, "externalId is the Entra object ID and can't change.", "mutability")
      for (const field of ["userName", "active", "email"] as const)
        if (changes[field] !== undefined) ignored.add(field)
      // PUT is a full snapshot, so its member list replaces SCIM's rows outright.
      const members =
        method === "PUT" && changes.members
          ? [{ op: "clear" as const, ids: [] }, ...changes.members]
          : (changes.members ?? [])
      await db.batch([
        ...(changes.displayName
          ? [
              db
                .prepare("UPDATE directory_groups SET label = ? WHERE schoolId = ? AND groupId = ?")
                .bind(changes.displayName, school.id, group.groupId),
            ]
          : []),
        ...memberStatements(group.groupId, members),
        ...syncTeams(db, school.id),
      ])
      await note(ignored)
      return method === "PATCH" && !changes.displayName
        ? scim(null, 204)
        : scim(await render((await find(group.groupId))!))
    }
    return failure(405, "Method not allowed.")
  }

  return failure(404, "Not found.", "noTarget")
}
