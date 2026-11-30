import type { Env } from "./index"
import { describeVideo, mediaPrefix } from "./library"

export interface Identity {
  id: string
  email: string
  // Set for staff who signed in through a school's own Entra app.
  schoolId?: string | null
}
export interface StaffUser extends Identity {
  role: "staff" | "admin"
  schoolId: string | null
  // /api/me only: the school has no active administrator, so its setup link was never finished.
  noAdministrator?: boolean
}
export interface Playlist {
  id: string
  ownerId: string | null
  teamId: string | null
  name: string
  description: string
  revision: number
  canEdit: boolean
}
export interface Team {
  id: string
  name: string
  role: "owner" | "editor" | "viewer"
}

export async function staffUser(db: D1Database, identity: Identity): Promise<StaffUser> {
  // Only verified Access subject + issuer identify a person; email is display/contact
  // information and must never transfer ownership when an address is reassigned.
  await db
    .prepare(`INSERT INTO users (id, email, schoolId) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email WHERE email != excluded.email`)
    .bind(identity.id, identity.email, identity.schoolId ?? null)
    .run()
  return (await db
    .prepare("SELECT id, email, role, schoolId FROM users WHERE id = ?")
    .bind(identity.id)
    .first<StaffUser>())!
}

const json = (data: unknown, status = 200) => Response.json(data, { status })
const denied = () => json({ error: "Not found or not permitted." }, 404)
const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9-]{36}$/.test(value)
const access = (edit = false) => `(ownerId = ? OR EXISTS (SELECT 1 FROM memberships m
  WHERE m.teamId = playlists.teamId AND m.userId = ?${edit ? " AND m.role IN ('owner', 'editor')" : ""}))`

export async function collections(
  request: Request,
  env: Env,
  identity: Identity | null,
): Promise<Response> {
  if (!identity) return json({ error: "Sign in with your staff account to manage playlists." }, 403)
  const db = env.DB
  const user = await staffUser(db, identity)
  const path = new URL(request.url).pathname
  if (path === "/api/me" && request.method === "GET") {
    const noAdministrator =
      user.schoolId !== null &&
      user.role !== "admin" &&
      !(await db
        .prepare("SELECT 1 FROM users WHERE schoolId = ? AND role = 'admin' AND active = 1 LIMIT 1")
        .bind(user.schoolId)
        .first())
    return json({ ...user, noAdministrator })
  }
  const write = !["GET", "HEAD"].includes(request.method)
  if (write && request.headers.get("Origin") !== new URL(request.url).origin)
    return json({ error: "Invalid origin" }, 403)
  let input: Record<string, unknown> = {}
  if (write && request.method !== "DELETE") {
    if (!request.headers.get("Content-Type")?.startsWith("application/json"))
      return json({ error: "Expected JSON" }, 415)
    const body = await request.text()
    if (body.length > 16384) return json({ error: "Request too large" }, 413)
    try {
      input = JSON.parse(body)
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error()
    } catch {
      return json({ error: "Invalid JSON" }, 400)
    }
  }
  if (path === "/api/teams") {
    if (request.method === "GET")
      return json(
        (
          await db
            .prepare(`SELECT t.id, t.name, m.role FROM teams t
      JOIN memberships m ON m.teamId = t.id WHERE m.userId = ? ORDER BY t.name`)
            .bind(user.id)
            .all()
        ).results,
      )
    if (request.method === "POST") {
      if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 120)
        return json({ error: "Enter a team name (1–120 characters)." }, 400)
      const id = crypto.randomUUID()
      await db.batch([
        db
          .prepare("INSERT INTO teams (id, name, schoolId) VALUES (?, ?, ?)")
          .bind(id, input.name.trim(), user.schoolId),
        db
          .prepare("INSERT INTO memberships (teamId, userId, role) VALUES (?, ?, 'owner')")
          .bind(id, user.id),
      ])
      return json({ id }, 201)
    }
  }
  const team = /^\/api\/teams\/([a-f0-9-]{36})\/members$/.exec(path)
  if (team) {
    if (request.method === "GET") {
      const member = await db
        .prepare("SELECT 1 FROM memberships WHERE teamId = ? AND userId = ?")
        .bind(team[1], user.id)
        .first()
      if (!member) return denied()
      return json(
        (
          await db
            .prepare(`SELECT u.id, u.email, m.role, m.source FROM memberships m JOIN users u ON u.id = m.userId
        WHERE m.teamId = ? ORDER BY u.email`)
            .bind(team[1])
            .all()
        ).results,
      )
    }
    if (request.method === "PUT") {
      if (
        !(await db
          .prepare("SELECT 1 FROM memberships WHERE teamId = ? AND userId = ? AND role = 'owner'")
          .bind(team[1], user.id)
          .first())
      )
        return denied()
      if (
        typeof input.email !== "string" ||
        !["owner", "editor", "viewer", "remove"].includes(String(input.role))
      )
        return json({ error: "Choose an existing staff email and a team role." }, 400)
      // Membership changes and last-owner protection are checked in the write itself.
      const owner = `EXISTS (SELECT 1 FROM memberships WHERE teamId = ? AND userId = ? AND role = 'owner')`
      const target = await db
        .prepare("SELECT id FROM users WHERE lower(email) = ? AND schoolId IS ?")
        .bind(input.email.trim().toLowerCase(), user.schoolId)
        .all<{ id: string }>()
      if (target.results.length !== 1)
        return json(
          { error: "Staff member must sign in first; email must identify one account." },
          400,
        )
      const targetId = target.results[0].id
      const safe = `(NOT EXISTS (SELECT 1 FROM memberships WHERE teamId = ? AND userId = ? AND role = 'owner')
        OR (SELECT count(*) FROM memberships WHERE teamId = ? AND role = 'owner') > 1)`
      const result =
        input.role === "remove"
          ? await db
              .prepare(
                `DELETE FROM memberships WHERE teamId = ? AND userId = ? AND ${owner} AND ${safe}`,
              )
              .bind(team[1], targetId, team[1], user.id, team[1], targetId, team[1])
              .run()
          : await db
              .prepare(`INSERT INTO memberships (teamId, userId, role) SELECT ?, ?, ? WHERE ${owner}
          AND (? = 'owner' OR ${safe})
          ON CONFLICT(teamId, userId) DO UPDATE SET role = excluded.role, source = 'manual'`)
              .bind(
                team[1],
                targetId,
                input.role,
                team[1],
                user.id,
                input.role,
                team[1],
                targetId,
                team[1],
              )
              .run()
      return result.meta.changes
        ? json({ saved: true })
        : json({ error: "Only a team owner can change members. Keep at least one owner." }, 403)
    }
  }
  if (path === "/api/playlists") {
    if (request.method === "GET") {
      const rows = await db
        .prepare(
          `SELECT *, ${access(true)} AS canEdit FROM playlists WHERE ${access()} ORDER BY name, id`,
        )
        .bind(user.id, user.id, user.id, user.id)
        .all<Playlist>()
      return json(rows.results.map((row) => ({ ...row, canEdit: Boolean(row.canEdit) })))
    }
    if (request.method === "POST") {
      if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 120)
        return json({ error: "Enter a playlist name (1–120 characters)." }, 400)
      if (input.teamId !== undefined && !uuid(input.teamId))
        return json({ error: "Invalid team" }, 400)
      const id = crypto.randomUUID()
      const result = input.teamId
        ? await db
            .prepare(`INSERT INTO playlists (id, teamId, name) SELECT ?, ?, ? WHERE EXISTS
          (SELECT 1 FROM memberships WHERE teamId = ? AND userId = ? AND role IN ('owner', 'editor'))`)
            .bind(id, input.teamId, input.name.trim(), input.teamId, user.id)
            .run()
        : await db
            .prepare("INSERT INTO playlists (id, ownerId, name) VALUES (?, ?, ?)")
            .bind(id, user.id, input.name.trim())
            .run()
      return result.meta.changes ? json({ id }, 201) : denied()
    }
  }
  const match = /^\/api\/playlists\/([a-f0-9-]{36})$/.exec(path)
  if (match) {
    const id = match[1]
    if (request.method === "GET") {
      const playlist = await db
        .prepare(`SELECT *, ${access(true)} AS canEdit FROM playlists WHERE id = ? AND ${access()}`)
        .bind(user.id, user.id, id, user.id, user.id)
        .first<Playlist>()
      if (!playlist) return denied()
      const items = await db
        .prepare("SELECT videoId FROM playlist_items WHERE playlistId = ? ORDER BY position")
        .bind(id)
        .all<{ videoId: string }>()
      const videos = await Promise.all(
        items.results.map(async ({ videoId }) => {
          const prefix = mediaPrefix(user.schoolId)
          const object = await env.VIDEOS.head(`${prefix}${videoId}.mp4`)
          return {
            id: videoId,
            video:
              object && !(await env.VIDEOS.head(`${prefix}deleted/${videoId}`))
                ? describeVideo(object, user.role === "admin")
                : null,
          }
        }),
      )
      return json({ ...playlist, canEdit: Boolean(playlist.canEdit), items: videos })
    }
    if (request.method === "DELETE") {
      const result = await db
        .prepare(`DELETE FROM playlists WHERE id = ? AND ${access(true)}`)
        .bind(id, user.id, user.id)
        .run()
      return result.meta.changes ? json({ deleted: true }) : denied()
    }
    if (request.method === "PUT") {
      const { name, description, videoIds, revision } = input
      if (
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 120 ||
        typeof description !== "string" ||
        description.length > 2000 ||
        !Number.isSafeInteger(revision) ||
        Number(revision) < 0 ||
        !Array.isArray(videoIds) ||
        videoIds.length > 100 ||
        !videoIds.every(uuid) ||
        new Set(videoIds).size !== videoIds.length
      )
        return json(
          {
            error:
              "Use a name up to 120 characters, notes up to 2000 characters, and up to 100 distinct videos.",
          },
          400,
        )
      // Atomic compare-and-swap: every statement checks the same revision and current
      // permission; only the final statement advances it. Stale edits change nothing.
      const guard = `SELECT 1 FROM playlists WHERE id = ? AND revision = ? AND ${access(true)}`
      const args = [id, revision as number, user.id, user.id]
      const results = await db.batch([
        db
          .prepare(`DELETE FROM playlist_items WHERE playlistId = ? AND EXISTS (${guard})`)
          .bind(id, ...args),
        ...videoIds.map((videoId, position) =>
          db
            .prepare(`INSERT INTO playlist_items (playlistId, videoId, position)
          SELECT ?, ?, ? WHERE EXISTS (${guard})`)
            .bind(id, videoId, position, ...args),
        ),
        db
          .prepare(
            `UPDATE playlists SET name = ?, description = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND ${access(true)}`,
          )
          .bind(name.trim(), description.trim(), ...args),
      ])
      return results.at(-1)!.meta.changes
        ? json({ saved: true, revision: Number(revision) + 1 })
        : json(
            { error: "Playlist changed or access was removed. Reload it before editing again." },
            409,
          )
    }
  }
  return json({ error: "Not found" }, 404)
}
