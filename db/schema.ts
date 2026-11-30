import { sql } from "void/db"
import { sqliteTable, text, integer, primaryKey, check, index } from "void/schema-d1"

// A school owns a hostname and signs staff in through its own Entra app registration.
// Rows without a school are the Access-protected pilot's staff and teams.
export const schools = sqliteTable("schools", {
  id: text().primaryKey(),
  host: text().notNull().unique(),
  name: text().notNull(),
  tenantId: text().notNull(),
  clientId: text(),
  // Set once an Entra admin grants Group.ReadBasic.All on Microsoft's admin consent page.
  graphConsent: integer().notNull().default(0),
  // SCIM mapping: which optional attributes yt4l keeps, and names of ones it dropped.
  scimKeepName: integer().notNull().default(1),
  scimKeepEmail: integer().notNull().default(1),
  scimIgnored: text().notNull().default("[]"),
})

// SCIM bearer tokens for Entra provisioning; only the SHA-256 hash is stored. At most two
// per school, so a new one can be pasted into Entra before the old one is revoked.
export const scimTokens = sqliteTable(
  "scim_tokens",
  {
    id: text().primaryKey(),
    schoolId: text()
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    hash: text().notNull().unique(),
    label: text().notNull(),
    createdAt: integer().notNull(),
    lastUsedAt: integer(),
  },
  (table) => [index("scim_tokens_school").on(table.schoolId)],
)

// Client secrets are AES-GCM envelopes (see src/vault.ts); sign-in uses the newest.
export const schoolSecrets = sqliteTable(
  "school_secrets",
  {
    id: text().primaryKey(),
    schoolId: text()
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    envelope: text().notNull(),
    last4: text().notNull(),
    expiresAt: text(),
    addedAt: integer().notNull(),
  },
  (table) => [index("school_secrets_school").on(table.schoolId)],
)

// Single-use setup links; only the SHA-256 hash of the token is stored.
export const setupLinks = sqliteTable("setup_links", {
  hash: text().primaryKey(),
  schoolId: text()
    .notNull()
    .references(() => schools.id, { onDelete: "cascade" }),
  email: text().notNull(),
  expiresAt: integer().notNull(),
  usedBy: text(),
})

export const users = sqliteTable("users", {
  id: text().primaryKey(),
  email: text().notNull(),
  role: text({ enum: ["staff", "admin"] })
    .notNull()
    .default("staff"),
  schoolId: text(),
  name: text(),
  // SCIM deactivation turns an account off without deleting it, so its playlists stay.
  active: integer().notNull().default(1),
  // The userName Entra provisioned; null for people only known from sign-in.
  scimUserName: text(),
})

// Session cookies are random tokens; only their SHA-256 hash is stored.
export const sessions = sqliteTable(
  "sessions",
  {
    hash: text().primaryKey(),
    schoolId: text()
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id),
    expiresAt: integer().notNull(),
  },
  (table) => [index("sessions_user").on(table.userId)],
)

export const teams = sqliteTable("teams", {
  id: text().primaryKey(),
  name: text().notNull(),
  schoolId: text(),
})

// Entra groups seen in sign-ins, keyed by object ID. The label is set by a school admin.
export const directoryGroups = sqliteTable(
  "directory_groups",
  {
    schoolId: text()
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    groupId: text().notNull(),
    label: text().notNull().default(""),
    // Provisioned by SCIM, so Entra can find it by name and owns its scim membership rows.
    scim: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.schoolId, table.groupId] })],
)

// Each source only replaces its own rows. Sign-in rows lapse; SCIM rows last until removed.
export const groupMembers = sqliteTable(
  "group_members",
  {
    schoolId: text()
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    groupId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id),
    source: text({ enum: ["signin", "scim"] }).notNull(),
    confirmedAt: integer().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.schoolId, table.groupId, table.userId, table.source] }),
    index("group_members_user").on(table.userId),
  ],
)

export const groupLinks = sqliteTable(
  "group_links",
  {
    schoolId: text()
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    groupId: text().notNull(),
    teamId: text()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    role: text({ enum: ["viewer", "editor"] }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.schoolId, table.groupId] })],
)

export const memberships = sqliteTable(
  "memberships",
  {
    teamId: text()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id),
    role: text({ enum: ["owner", "editor", "viewer"] }).notNull(),
    // Group rows are derived from group_links; manual rows are never changed by sync.
    source: text({ enum: ["manual", "group"] })
      .notNull()
      .default("manual"),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.userId] })],
)

export const playlists = sqliteTable(
  "playlists",
  {
    id: text().primaryKey(),
    ownerId: text().references(() => users.id),
    teamId: text().references(() => teams.id),
    name: text().notNull(),
    description: text().notNull().default(""),
    revision: integer().notNull().default(0),
  },
  (table) => [
    check("one_owner", sql`(${table.ownerId} IS NULL) != (${table.teamId} IS NULL)`),
    index("playlists_owner").on(table.ownerId),
    index("playlists_team").on(table.teamId),
  ],
)

// R2 remains authoritative for media. Keep references when an administrator deletes
// a copy so lessons can display an unavailable item rather than silently losing it.
export const playlistItems = sqliteTable(
  "playlist_items",
  {
    playlistId: text()
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    videoId: text().notNull(),
    position: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.playlistId, table.videoId] })],
)
