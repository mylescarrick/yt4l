import { defineMiddleware } from "void"
import { env } from "void/env"
import worker, { type Env } from "../src/index"

declare global {
  interface VoidGeneratedEnvBindings {
    DB: Env["DB"]
    VIDEOS: Env["VIDEOS"]
    DOWNLOADER: Env["DOWNLOADER"]
    SOURCES: Env["SOURCES"]
    ADMISSION: Env["ADMISSION"]
    INGEST: Env["INGEST"]
  }
}

// Production validates JWTs; local dev can use Cloudflare's simulated Access context.
export default defineMiddleware((c) =>
  worker.fetch(
    c.req.raw,
    {
      ...c.env,
      DB: c.env.DB,
      ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
      ACCESS_AUD: env.ACCESS_AUD,
      VAULT_KEYS: env.VAULT_KEYS,
      PLATFORM_HOST: env.PLATFORM_HOST,
      PLATFORM_ADMINS: env.PLATFORM_ADMINS,
      SCHOOL_DOMAIN: env.SCHOOL_DOMAIN,
    },
    // Hono's context type does not yet include Cloudflare's Access extension.
    c.executionCtx as ExecutionContext,
  ),
)
