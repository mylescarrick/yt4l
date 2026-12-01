# yt4l — YouTube for Learning

A private classroom video library for schools. Staff paste a YouTube or Vimeo link; yt4l
downloads it once in a Cloudflare Container, stores an MP4 in a private R2 bucket, and plays it
through an authenticated Worker. Students' browsers never load YouTube or Vimeo scripts, embeds,
thumbnails, recommendations or ads. Staff collect videos into personal or team lesson playlists.

It is a small, early project: one school has used it in a pilot, and multi-school sign-in through
each school's own Microsoft Entra tenant has been tested against a real tenant but not yet run in
production. See [Limitations](#limitations) and [Roadmap](#roadmap).

## Responsible use

yt4l downloads videos with [yt-dlp](https://github.com/yt-dlp/yt-dlp). Downloading may breach a
platform's terms of service, and a video's copyright stays with its owner. Each school running
yt4l is responsible for saving only videos it is permitted to copy for teaching, under its own
licences and local copyright exceptions. yt4l keeps copies private to the school's signed-in
staff and never republishes them. It supports no personal cookies, logins, restricted videos,
DRM-protected videos or playlist imports.

## Scope

- HTTPS YouTube single-video links; query parameters are discarded.
- HTTPS Vimeo single-video links, including unlisted links. They are stored as
  `player.vimeo.com/video/<id>?h=<hash>`, the only form yt-dlp downloads without a Vimeo login.
  Only admins see the hash in library and playlist responses, and the source Agent does not send
  its name to live-status clients. DRM-protected and owner-restricted (embed-only or login-only)
  videos fail with a specific message; a Vimeo link that answers 401 without its hash asks for the
  full share link. Vimeo's HLS audio reports an unknown codec, so the
  downloader also accepts MP4 audio.
- Maximum 30 minutes, 720p H.264 MP4, 500 MiB final output, 20-minute downloader timeout.
- No playlist imports, live streams, personal cookies, restricted videos or automatic retries.
  A failed job needs a new submission, so there is no retry storm against YouTube.
- Personal and team lesson playlists reference existing school-wide videos without copying media.
- R2 access goes through the Worker, including byte-range requests for seeking. Never use a public
  R2 URL.
- Agents own admission and live status; Workflows execute admitted jobs. The browser can close
  and reopen the job URL.

## Development

Use the Node version in `.node-version`, Bun's `packageManager` version in `package.json`,
Python 3 (downloader protocol tests), and Docker. Bun manages dependencies and scripts; Void's CLI
still runs on Node, and the application runs on Workers.

```sh
bun install --frozen-lockfile
bun run lint
bun run fmt:check
bun run check
bun run test
```

`bun run fmt` applies Oxfmt; `bun run lint` runs Oxlint. `bun run test` builds the Void app before
running Vitest, including real workerd tests of authenticated assets, R2 byte ranges and Workflow
uploads. Use `bun run test`, not Bun's native `bun test`: these tests use Vitest's mocking and
Miniflare. GitHub's `Checks` workflow runs the same checks on pushes to `main` and pull requests.
It uses no Cloudflare secrets and never deploys.

`bun run dev` applies pending D1 migrations locally, starts Vite with Void and builds the
downloader image. Docker must be running and accessible to your user. Open the local URL Vite
prints. No Cloudflare login is needed: `cloudflare.access.dev` in `void.config.ts` simulates
`teacher@example.test` with audience `yt4l-local`, using Cloudflare's
[local Access identity simulation](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#test-ctxaccess-locally).
D1, R2 and Workflows use local state; downloads run in local Docker and still contact YouTube.

Only the Vite development build accepts that simulated identity. Production builds require a
signed Access JWT and keep the strict script and network CSP; Vite development alone allows the
React refresh preamble and HMR WebSocket. Keep the development server on loopback. To test
signed-out behaviour locally, remove `access.dev` and restart Vite.

A small Bun patch for Void 1.6.2 (`patches/void@1.6.2.patch`) preserves local Dockerfile paths in
its Cloudflare configuration adapter and builds single-image Containers before deployment output
validation. Remove it when upgrading to a Void release with both fixes, after testing local
startup and deployment packaging.

### Amp orbs

`.agents/setup` installs the pinned Node and Bun versions, Docker tooling and locked dependencies.
It performs no login, download or deployment. `amp orb services ensure` starts supervised Docker,
the downloader and Vite, checks `/api/videos`, and prints a portal for the local simulated teacher
and local storage. The orb kernel lacks the socket match Cloudflare's local container proxy needs,
so the orb runs the same downloader image directly on loopback port 30801;
`LOCAL_DOWNLOADER_URL` selects that transport only in development. Use
`amp orb service logs downloader` and `amp orb service logs web` for errors. Stop `web` before
building or testing, because both regenerate Void files.

## How it fits together

- `src/app.tsx`, `src/components/`: the React library UI (shadcn Base UI, Kibo's Media Chrome
  player). Fonts and assets are bundled locally.
- `middleware/01.app.ts`: Void's request adapter. Every app, API and media request, including
  assets, reaches `src/index.ts`.
- `src/index.ts`: Access JWT checks, catalogue, byte ranges, job submission, and the Workflow and
  Container classes.
- `container/server.py`: a bounded yt-dlp subprocess that streams the MP4 and its metadata.
- `src/policy.ts`: which links are accepted and their canonical form.
- `src/video-source.ts`: one `VideoSource` Agent per canonical source URL serialises preparation
  and deletion, deduplicates concurrent requests and publishes live status.
- `src/admission.ts`: one internal `AdmissionAgent` owns a FIFO backlog and two reusable
  downloader containers, `slot-0` and `slot-1`.
- `src/library.ts`: the catalogue, read from R2 metadata.
- `src/collections.ts`, `db/schema.ts`: D1 staff identities, teams and playlists.
- `src/schools.ts`, `src/scim.ts`, `src/platform.ts`, `src/vault.ts`: multi-school sign-in,
  provisioning, the platform console and secret encryption.

Void owns builds, D1 migrations and deployment. There is deliberately no root Wrangler config
and no competing `cloudflare.config.ts`; generated `.void/`, `.cloudflare/` and `dist/` are not
source.

## Deploying

Each deployment keeps its own settings and `void.lock.json` outside this repository, in a private
directory or repository. `void.lock.json` records the deployment's resource IDs, such as its D1
database, and its Durable Object migration history, so never lose it or share it between
deployments. `scripts/deployment.sh <directory> <command>` copies that deployment's lock file in,
loads its `deploy.env`, runs the command, and copies the lock file back.

A `deploy.env` holds non-secret settings:

```sh
YT4L_NAME=yt4l                          # Worker name; prefixes the bucket, D1, Container and Workflow
YT4L_DOMAINS=yt4l.example.edu           # comma-separated Custom Domains, optional
CLOUDFLARE_ACCOUNT_ID=<account ID>
CLOUDFLARE_WORKERS_SUBDOMAIN=<your workers.dev subdomain>
```

For a new deployment:

1. Use a Cloudflare account with Workers Paid, Containers, Workflows and R2.
2. Create the private R2 bucket `<YT4L_NAME>-private`. Keep public development URLs and custom
   bucket domains disabled, and choose a location appropriate for school policy.
3. Create a Cloudflare Access application covering the Worker's workers.dev hostname and every
   Custom Domain, with an explicit allow policy and no bypass. Add a hostname to Access before
   connecting it.
4. Set the Access team domain and audience, and any school settings below, as Worker secrets:
   `scripts/deployment.sh <dir> bunx void secret put ACCESS_TEAM_DOMAIN`, then `ACCESS_AUD`.
   Without them the Worker fails closed with 503.
5. Build and test, then run `scripts/deployment.sh <dir> bun run deploy` with Docker running and
   Cloudflare credentials in the environment. For Void's readiness check through Access, also
   pass `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` from an Access service token.
   Without `CLOUDFLARE_WORKERS_SUBDOMAIN`, Void withholds that token from the workers.dev
   readiness URL, the check fails, and Void keeps the previous version live. Void provisions D1
   and applies `db/migrations/` on deploy: review the SQL first. Commit the updated lock file to
   the deployment's private repository.
6. Test with a video you may copy: submit, close and reopen the job link, wait for it to be
   ready, play and seek. Confirm a signed-out browser and an unapproved account cannot load the
   page, API or MP4, and that the browser's network log contains no YouTube or Vimeo requests.
7. Confirm extraction works from Cloudflare's network. A successful local download does not prove
   this; YouTube may reject datacenter requests.

The downloader is a Durable-Object-managed Container (`scheduling_policy: "durable_object"`,
named image `downloader`): once a Worker has secrets, Void 1.6.2 uploads only that kind.
`Downloader` passes the image to `start()` itself, because `@cloudflare/containers` 0.3.7 doesn't.
Its Dockerfile path is absolute in `void.config.ts`, because the Vite plugin copies named-image
paths into `dist/ssr` unresolved. An existing scheduler-backed Container app can't change policy:
drain its jobs and delete it before deploying.

Preserve the `Downloader`, `Ingest`, `VideoSource` and `AdmissionAgent` exports, their binding
names and the Durable Object migration order (`v1`, `v2`, `v3`). Drain active jobs before any
rollback.

## Schools and sign-in

There are two ways in:

- **Cloudflare Access** (any host that isn't a school's): the Worker checks the Access JWT's
  signature, issuer and audience on every request, including assets and video. Identity is the
  verified issuer and subject, never a client-supplied email header. Access service tokens may
  read the library and play video, but cannot prepare, delete, join teams or own playlists.
- **A school's own Microsoft Entra tenant** (a host in `schools.host`): OpenID Connect with PKCE
  and a nonce; ID token signature, `iss`, `aud` and `tid` checked against the school; identity
  keyed on the Entra `oid`; and a 12-hour `__Host-` session cookie stored as a SHA-256 hash in D1.

### Platform console

`src/platform.ts` creates schools and issues single-use setup links on `PLATFORM_HOST`, behind
Cloudflare Access. Only people whose Access email is in `PLATFORM_ADMINS` (comma-separated) can
use it; service tokens can't. School addresses must sit under `SCHOOL_DOMAIN` and can't be the
console's own host, because school hosts skip Access. Tenants resolve through Microsoft's public
OpenID configuration. The console lists each school's connection state and counts, never media,
playlists or staff, and its host never reaches the library routes. Locally, put
`PLATFORM_HOST=localhost`, `PLATFORM_ADMINS=teacher@example.test` and `SCHOOL_DOMAIN=<portal or
local domain>` in `.env` and open `http://localhost:<port>/`; `127.0.0.1` stays the Access
library. `bun run school:create` creates a school in the local database only.

### Setting up a school

The school's IT admin creates an Entra enterprise app, enters its client ID and secret at the
setup link (yt4l checks them with a client-credentials request), then signs in once and becomes
the school's first admin. School admins rotate secrets and link groups to teams under **school
settings**.

- Client secrets and sign-in state are AES-256-GCM envelopes (`src/vault.ts`) under the
  `VAULT_KEYS` key ring: `{"active":"k1","keys":{"k1":"<32 random bytes, base64>"}}`. Put it in
  the local `.env`, or set it per deployment with `void secret put VAULT_KEYS`. Never reuse one
  deployment's key ring in another.
- Teams follow the groups claim ("Groups assigned to the application", group IDs). Each sign-in
  replaces that person's sign-in group rows; a missing claim changes nothing; rows lapse after 14
  days without a confirming sign-in. Group links grant viewer or editor, never owner.
- Sign-in requests only `openid profile email` until the school grants group names, because
  requesting Graph's `.default` fails the whole sign-in (AADSTS650056) when the app registration
  lists no Graph permissions. School admins request delegated `Group.ReadBasic.All` through
  Microsoft's admin consent page (**show entra group names**); `schools.graphConsent` records the
  grant, and sign-in then adds `.default`. yt4l then looks up only the claim's group IDs, within
  2 seconds, to name them. The access token is used once and never stored.
- Each school's media lives under `schools/<schoolId>/` in R2: `<id>.mp4`, `deleted/<id>`
  tombstones and `jobs/<id>` links. The Access host keeps the unprefixed layout. `VideoSource`
  Agents are named `schools/<schoolId>/<canonical URL>`, so schools never share a copy or a
  preparation. Admission stays one shared queue with two slots, with at most 10 queued jobs per
  school.

### SCIM provisioning

`src/scim.ts` serves SCIM 2.0 at `https://<school host>/scim/v2` for the school's Entra enterprise
app. School admins create bearer tokens in **school settings** (shown once, stored as SHA-256
hashes, at most two per school for rotation) and choose whether yt4l keeps display names and
emails.

- A user's SCIM `id` is their Entra object ID, so SCIM and sign-in share one
  `entra:<school>:<oid>` row. `externalId` must be the object ID; anything else is refused.
- Group membership rows have `source = 'scim'` and don't lapse. `replace members` is treated as a
  delta (Entra's behaviour); an empty list clears. Members yt4l doesn't know yet are skipped until
  provisioned or signed in.
- Deactivation or deletion sets `users.active = 0`, ends sessions, refuses sign-in and drops
  group-derived team access, but keeps the account and its playlists.
- Filters support only `eq` on `userName`, `externalId`, `id` and `displayName`.

## Staff, teams and lesson playlists

All signed-in staff can play school-wide media, prepare videos, create private playlists and
create teams. Personal playlists are private even from administrators. Team playlists belong to
the team and survive a creator's departure. Team owners manage members; owners and editors manage
playlists; viewers can read and play them. The last owner cannot be removed or demoted. Removing
membership blocks later playlist requests but does not restrict school-wide playback. There are
no anonymous share links.

Playlists support names, lesson notes, up to 100 distinct videos, manual ordering, removal and
deletion. Edits save atomically with revision checks: a stale editor gets a conflict instead of
overwriting someone else's changes. Deleting a playlist or removing an item never deletes media.

New staff default to `staff`. There is no automatic first administrator on the Access host: have
the person sign in, find their row with `bunx void db execute` (`SELECT id, email, role FROM
users`), and update only that row's `role` to `admin`. On a school host, the IT admin who finishes
setup becomes the first admin. Only admins can permanently delete a saved copy; deletion removes
the MP4 for everyone but keeps its `deleted/<id>` marker, which stops Workflow replays restoring it.

Schema source is `db/schema.ts`; run `bunx void db generate` and review the generated SQL. `bunx
void db migrate` applies locally. Never add `--remote` to setup, dev or CI.

## Preparation, admission and status

Preparation deduplicates canonical source URLs: concurrent requests share one Workflow, and
completed copies are found across all R2 pages. Failed preparations and deleted copies can be
prepared again under a new ID.

The `AdmissionAgent` persists a FIFO backlog and reserves two reusable containers. At most 20
jobs may be outstanding, including at most 3 per staff member; excess submissions get HTTP 429.
A durable five-second interval dispatches and reconciles work, including after restarts.
Containers can stay allocated for 25 minutes after activity, so budget for idle compute.

The scheduler claims a slot with a job token before creating its Workflow, and a lost create
response retries the same Workflow ID. The downloader rejects duplicate starts and stale tokens. A
terminal Workflow alone does not release its slot: the downloader must confirm its subprocess and
response stream are idle and revoke the token. A 20-minute subprocess timeout kills the process
group; socket writes have a 60-second inactivity timeout. Unknown failures keep the reservation
and retry reconciliation rather than risk overlapping work.

Each admitted job first checks its link inside its slot: one yt-dlp metadata extraction, with no
media, rejects unavailable, private, owner-restricted, DRM-protected, live and over-30-minute
videos within seconds. The download then reuses that metadata (`--load-info-json`), so the source
sees one extraction per job. The check runs in the slot, not before admission, because only the
container may contact YouTube or Vimeo, and a metadata check outside the queue would be an extra
extraction per submission, even for jobs refused at the limit.

Agents publish queued, starting, checking, downloading, saving, ready and error states. While a
slot works, the source Agent polls the downloader's `/progress` every two seconds, fenced by the
slot's job token, and publishes bytes, total, speed and ETA in its state. The downloader logs each
job's phase durations (check, download, merge, send) without its link or title. `GET /api/jobs`
lists the signed-in staff member's own outstanding jobs; the library shows each with its own live
connection and keeps finished or failed ones in that browser until dismissed. Job links resolve
through small private `jobs/<id>` R2 records; browsers take one HTTP snapshot, then receive
WebSocket updates. A dropped connection shows as reconnecting; the page reports an error only
when the server refuses the status check or three checks in a row fail. The live endpoint checks authentication and same-origin upgrades, connections
are read-only, and no preparation or deletion method is client-callable. A durable 30-second Agent
check catches terminations that bypass callbacks. `FixedLengthStream` gives R2 the known stream
length that Durable Object RPC loses.

Downloads use temporary disk. An interrupted attempt may fail and need resubmission; a completed
R2 upload survives and is reused if the Workflow step replays. Diagnostic output is not sent to
users; failures report a generic or specific message (DRM, restricted, needs its share link,
unavailable, live, too long, too large).

## Limitations

- The library lists R2 directly, 100 objects per page. Search and newest-first ordering cover
  loaded videos only, and duplicate lookup scans R2. A larger library needs an indexed catalogue.
- Persistent infrastructure failure or a paused Workflow can hold a downloader slot. There is no
  forced recovery, queue cancellation or operator dashboard yet.
- No retention policy or audit log yet.
- Deletion does not recall bytes a viewer has already buffered.
- YouTube may block downloads from Cloudflare's network at any time.

## Roadmap

1. Prove fresh downloads from Cloudflare's network on the current build, for YouTube and unlisted
   Vimeo links.
2. Prove SCIM and the groups claim against a real Entra tenant.
3. A yt4l logo, replacing the placeholder tile in the sidebar and the server-rendered pages.
4. Operator basics: failed and stuck jobs for admins, queue cancellation, forced slot release,
   and an alert when admission stalls.
5. Retention and audit: per-school retention for unused videos, and an audit log of preparations,
   deletions and role changes.
6. An indexed catalogue in D1, replacing R2 listing for search, ordering and duplicate lookup.
7. Playlists: deep links, next and previous playback, and copying to another audience.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE) or
  <https://www.apache.org/licenses/LICENSE-2.0>)
- MIT license ([LICENSE-MIT](LICENSE-MIT) or <https://opensource.org/licenses/MIT>)

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in
the work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any
additional terms or conditions.
