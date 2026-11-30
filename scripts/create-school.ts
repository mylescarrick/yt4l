// Creates a school (or reuses the one at that host) in the LOCAL database and prints a
// single-use setup link for its IT administrator. Never targets the deployed database.
//   bun run school:create --name "Ridgeview School" --host ridgeview.yt4l.example \
//     --tenant ridgeview.example.edu --email it.admin@ridgeview.example.edu
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { parseArgs } from "node:util"

const { values } = parseArgs({
  options: {
    name: { type: "string" },
    host: { type: "string" },
    tenant: { type: "string" },
    email: { type: "string" },
  },
})
if (!values.name || !values.host || !values.tenant || !values.email) {
  console.error(
    "Usage: bun run school:create --name <name> --host <host> --tenant <domain or tenant ID> --email <it admin>",
  )
  process.exit(1)
}
const host = values.host
  .toLowerCase()
  .replace(/^https?:\/\//, "")
  .replace(/\/.*$/, "")
// Resolve a domain to its tenant ID from Microsoft's public OpenID configuration.
const discovery = await fetch(
  `https://login.microsoftonline.com/${encodeURIComponent(values.tenant)}/v2.0/.well-known/openid-configuration`,
)
const issuer = discovery.ok ? ((await discovery.json()) as { issuer: string }).issuer : ""
const tenantId = /\/([0-9a-f-]{36})\/v2\.0$/.exec(issuer)?.[1]
if (!tenantId) {
  console.error(`Microsoft doesn't know a tenant called ${values.tenant}.`)
  process.exit(1)
}
const token = randomBytes(32).toString("base64url")
const hash = createHash("sha256").update(token).digest("base64url")
const sql = (value: string | number) =>
  typeof value === "number" ? String(value) : `'${value.replace(/'/g, "''")}'`
const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000
const run = (statements: string) =>
  spawnSync("bunx", ["void", "db", "execute", statements], { encoding: "utf8" })
const insert =
  run(`INSERT INTO schools (id, host, name, tenantId) VALUES (${sql(randomUUID())}, ${sql(host)}, ${sql(values.name)}, ${sql(tenantId)}) ON CONFLICT(host) DO NOTHING;
INSERT INTO setup_links (hash, schoolId, email, expiresAt) SELECT ${sql(hash)}, id, ${sql(values.email)}, ${expiresAt} FROM schools WHERE host = ${sql(host)} AND tenantId = ${sql(tenantId)};`)
// void db execute prints results only for a single statement, so check separately.
const check = run(`SELECT count(*) AS created FROM setup_links WHERE hash = ${sql(hash)}`)
if (insert.status !== 0 || !/created[\s\S]*\b1\b/.test(check.stdout)) {
  console.error(insert.stderr, check.stdout, check.stderr)
  console.error(`No setup link was created. Does ${host} already belong to a different tenant?`)
  process.exit(1)
}
console.log(`${values.name} at https://${host}, tenant ${tenantId}`)
console.log(`Setup link for ${values.email} (single use, expires in 7 days):`)
console.log(`https://${host}/setup?token=${token}`)
