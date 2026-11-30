import { fileURLToPath } from "node:url"
import { defineConfig } from "void/config"

// The defaults suit local development. A deployment sets these in the deploy environment (see
// README, "Deploying") and keeps its own void.lock.json, which is not committed here.
//   YT4L_NAME: Worker name; also prefixes the bucket, D1 database, Container and Workflow.
//   YT4L_DOMAINS: comma-separated Custom Domains, such as "yt4l.example.edu".
//   CLOUDFLARE_ACCOUNT_ID: the Cloudflare account to deploy to.
const name = process.env.YT4L_NAME || "yt4l"
const domains = (process.env.YT4L_DOMAINS ?? "")
  .split(",")
  .map((domain) => domain.trim())
  .filter(Boolean)
const account = process.env.CLOUDFLARE_ACCOUNT_ID

export default defineConfig({
  inference: { appType: "void" },
  routing: { isr: false },
  cloudflare: {
    name,
    ...(account ? { account_id: account } : {}),
    compatibility_date: "2026-11-07",
    compatibility_flags: ["nodejs_compat"],
    // Keep the simulated identity out of the deployment configuration.
    ...(process.env.NODE_ENV === "development"
      ? { access: { dev: { aud: "yt4l-local", identity: { email: "teacher@example.test" } } } }
      : {}),
    workers_dev: true,
    preview_urls: false,
    ...(domains.length
      ? { routes: domains.map((pattern) => ({ pattern, custom_domain: true })) }
      : {}),
    version_metadata: { binding: "CF_VERSION_METADATA" },
    assets: {
      directory: "public",
      binding: "ASSETS",
      run_worker_first: true,
    },
    r2_buckets: [
      {
        binding: "VIDEOS",
        bucket_name: `${name}-private`,
      },
    ],
    containers: [
      {
        // Durable-Object-managed: Downloader starts the named image itself (src/index.ts).
        // Admission's two slots cap concurrent instances, as max_instances did.
        name: `${name}-downloader`,
        class_name: "Downloader",
        scheduling_policy: "durable_object",
        // Absolute: the Vite plugin copies named-image paths into dist/ssr unresolved.
        images: {
          downloader: {
            dockerfile: fileURLToPath(new URL("container/Dockerfile", import.meta.url)),
          },
        },
      },
    ],
    durable_objects: {
      bindings: [
        {
          name: "DOWNLOADER",
          class_name: "Downloader",
        },
        {
          name: "SOURCES",
          class_name: "VideoSource",
        },
        {
          name: "ADMISSION",
          class_name: "AdmissionAgent",
        },
      ],
    },
    migrations: [
      {
        tag: "v1",
        new_sqlite_classes: ["Downloader"],
      },
      {
        tag: "v2",
        new_sqlite_classes: ["VideoSource"],
      },
      {
        tag: "v3",
        new_sqlite_classes: ["AdmissionAgent"],
      },
    ],
    workflows: [
      {
        name: `${name}-ingest`,
        binding: "INGEST",
        class_name: "Ingest",
      },
    ],
    observability: {
      enabled: true,
    },
  },
})
