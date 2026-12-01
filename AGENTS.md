# yt4l

Private classroom video playback, not public publishing. Read README.md for scope,
deployment and known limitations. Never use public R2 URLs or load
YouTube or Vimeo embeds, thumbnails, scripts or media in the browser.

This repository is public and dual licensed MIT OR Apache-2.0. Never add deployment-specific
values anywhere here: account IDs, hostnames, Access audiences, resource IDs, school or staff
names, or `void.lock.json`. Deployments keep those in their own private repositories.

## Start here

- Bun owns packages/scripts; Node version is in `.node-version`. Use `bun install --frozen-lockfile`.
- Load the Void skill and read installed `node_modules/void/docs/` before changing framework configuration.
- Load the `designing-yt4l-ui` skill before changing UI; it is the source of yt4l's design rules,
  shared with Portona. Server-rendered pages in `src/schools.ts` repeat its tokens inline.
- Run `bun run lint`, `bun run fmt:check`, `bun run check`, `bun run test`.
  `bun run test` builds first and runs Vitest/workerd. Do not use `bun test`.
- Oxfmt uses `semi: false`. Use `bun run fmt`; do not introduce another formatter.
- In an orb, `.agents/setup` installs prerequisites. `amp orb services ensure`
  starts supervised Docker and the dev server, with a portal to local data.
  No resume hook is needed: services survive pause/resume. Do not start duplicates.
- For ordinary local development, start Docker and run `bun run dev`.
  Cloudflare's simulated teacher identity needs no service token. Never enable
  simulated authentication in production or trust a client-supplied identity header.
- Orbs run the same downloader image directly on loopback via `.agents/downloader`:
  workerd's container proxy requires an unavailable kernel socket match.
  `LOCAL_DOWNLOADER_URL` is dev-only. Do not expose this service through a portal.

## Ownership and contracts

- `src/app.tsx`, `src/components/`: React app shell (sidebar views: library, playlists, school
  settings), shadcn `base-nova` (Base UI), shared dashboard pieces in `components/dashboard.tsx`, Kibo player.
- `middleware/01.app.ts`: Void request adapter. All app/API/media requests reach `src/index.ts`.
- `src/index.ts`: production JWT checks, catalog, ranges, job submission, Workflow and Container classes.
- `container/server.py`: bounded yt-dlp subprocess and streaming MP4/metadata response.
- `src/library.ts`: catalog from R2 metadata; pagination/search are limited to loaded pages.
- `src/collections.ts`, `db/schema.ts`: D1 staff identities, team membership and playlists.
  Videos remain school-wide. Personal playlists are owner-only; team playlists use membership.
  Use verified Access issuer/subject for identity, never a caller email header. Service tokens
  are read-only. Only D1 `admin` users permanently delete media; no automatic first admin.
  Playlist writes use atomic revision checks; removing playlists/items never removes R2 media.
  Void owns D1 migration generation/deployment. Dev applies migrations locally, never remotely.
- `src/video-source.ts`: Agent state/live status and serialized preparation/deletion per canonical source URL
  (`src/policy.ts`: YouTube watch URL or Vimeo player URL with unlisted hash; `container/server.py` allow-lists the same forms).
- `src/admission.ts`: internal singleton Agent owns FIFO admission and reusable `slot-0`/`slot-1` containers. Release only after terminal Workflow status and successful downloader token revocation; an RPC timeout never proves a slot idle.
- Preserve `Downloader`/`Ingest`/`VideoSource`/`AdmissionAgent` exports, binding names and migration order (`v1`, `v2`, `v3`). Drain legacy jobs and their per-job containers before deploying the scheduler; drain scheduled jobs before rollback.
- `deleted/<id>` R2 markers prevent Workflow replay from restoring deleted copies; retain them.
- `jobs/<id>` R2 records resolve resumable links to source Agents. Keep live connections read-only
  behind JWT and Origin checks; never expose coordination methods as client-callable RPC.
- Agent startup adopts legacy KV reservations. Keep the Workflow payload compatible and drain
  active jobs before any rollback to raw-DO reservation storage.
- Preserve `FixedLengthStream`: Durable Object RPC loses the known stream length R2 requires.
- The downloader Container uses the `durable_object` scheduling policy, and `Downloader` names its
  image at start; Void can't upload a scheduler-backed Container once secrets exist. An existing
  scheduler-backed app must be drained and deleted before deploying this config over it.
- Keep production-bundle auth/range tests and Workflow upload tests when changing Void.
- `patches/void@1.6.2.patch` fixes Dockerfile conversion and image building for deployment.
  Do not remove it without testing both local startup and deployment packaging.
- Stop the dev service (`amp orb service stop web`) before build/tests: both regenerate `.void/`.

## Shared-state safety and handoff

- Void owns deployment; `cf` is for administration. No root Wrangler
  or competing `cloudflare.config.ts`. Generated `.void/`, `.cloudflare/`, `dist/` are ignored.
- `void.config.ts` takes deployment values from `YT4L_NAME`, `YT4L_DOMAINS` and
  `CLOUDFLARE_ACCOUNT_ID`; its defaults suit local development. `void.lock.json` is ignored here:
  run deployment commands through `scripts/deployment.sh <deployment dir> <command>`, which swaps
  in that deployment's lock and settings and copies the lock back. Never commit a lock file here.
- Deployment and any `--remote` database command require explicit authorization. Setup, dev and
  CI must not deploy or authenticate. Local storage must stay isolated from any deployment.
- Never log credentials or copy login caches into setup snapshots. Authenticate only at runtime.
- Existing playback/seek success does not prove a new yt-dlp extraction will succeed.
- Keep README "Roadmap" current. Before finishing, distinguish local, committed, pushed and
  deployed state; update README when changing setup or deployment behaviour. Keep durable
  handoff facts here, not thread IDs or temporary paths.
