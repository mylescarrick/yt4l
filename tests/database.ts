import { globSync, readFileSync } from "node:fs"
import type { Miniflare } from "miniflare"

export async function migrateDatabase(runtime: Miniflare) {
  const db = await runtime.getD1Database("DB")
  for (const path of globSync("db/migrations/*.sql").sort()) {
    for (const statement of readFileSync(path, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await db.prepare(statement).run()
    }
  }
  return db
}
