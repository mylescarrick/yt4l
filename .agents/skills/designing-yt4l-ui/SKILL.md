---
name: designing-yt4l-ui
description: "yt4l's visual design language, shared with Portona: a calm, neutral, dense dashboard built with shadcn/ui (base-nova), Tailwind CSS v4 and Lucide icons, modelled on reference.png. Use when building, restyling or reviewing any yt4l screen or component: the library, preparing a video, playback, playlists and teams, school settings, the platform console or the server-rendered sign-in and setup pages."
---

# yt4l UI design

`reference.png` in this directory is the design reference: a light, near-monochrome dashboard. Open it with view_media before designing a new screen. Match its feel, not its content; yt4l's screens show saved videos, preparations, playlists, teams, Entra settings and schools.

yt4l and Portona share this language, so the two products look the same. Portona's copy is `.agents/skills/designing-portona-ui` in its repository; keep the two in step.

## Stack

- shadcn/ui, style `base-nova` (Base UI primitives), configured in `components.json`. Add components with `bunx shadcn@4.23.0 add <name> -y`; they land in `src/components/ui` and are ours to edit. Compose them; do not hand-roll a button, input, dialog, alert dialog or table that shadcn has. Base UI composes with `render` where Radix uses `asChild`.
- Tailwind CSS v4. Theme tokens live in `src/styles.css`; there is no `tailwind.config`. Use token classes (`bg-card`, `text-muted-foreground`, `border-border`) rather than raw palette colours such as `zinc-500`.
- Icons: `lucide-react` only, imported per icon.
- Fonts: Geist for text and Geist Mono for machine values, both self-hosted through `@fontsource-variable`. Never load a font, script or image from another origin; the CSP forbids it, and so does yt4l's privacy promise.
- Shared pieces: `src/components/dashboard.tsx` (`PageHeader`, `CardHead`, `IconTile`, `StatusPill`, `Notice`, `Segmented`, `headCell`, `sectionLabel`). Class merging: `cn` from `@/lib/utils`.

## Palette

Rams/Braun colours, defined as tokens in `src/styles.css`: charcoal `#221f1a` for text, Braun orange `#cc461a` as `primary` (the one main button per view), `brand` and `warning`, and signal red `#c02820` as `destructive`. The greys are lifted and desaturated (`background #fcfbf9`, `muted #f1f0ec`, `border #e3e1dc`, `muted-foreground #67655f`), so surfaces read off-white, not beige. When adding a grey, stay close to neutral. `success` (`#3d7a4f`) and `info` (`#36679a`) are muted to sit beside them.

## Principles

- **Neutral first, colour means something.** Colour appears only as a signal: `success` for done and in use, `warning` for attention, `destructive` for failures and deletion, `info` for progress, such as a live preparation. The exceptions are the primary button and the `bg-brand` logo tile. Never use colour for decoration.
- **Quiet type, sentence case.** Body text is `text-sm`. Titles are `font-medium`, never bold: page title `text-xl font-medium`, card titles `text-sm font-medium`. Secondary lines are `text-sm text-muted-foreground` directly under the line they describe. Labels and buttons are sentence case, not lowercase.
- **Mono for machine values.** Durations, sizes, dates, IDs, tenant and client IDs, URLs, SCIM attributes and table column headers use `font-mono`. Numbers that line up use `tabular-nums`.
- **Light borders, almost no shadow.** Cards are white with a 1px border and `rounded-xl`. Only buttons, segmented-control thumbs and floating layers get `shadow-xs` or more.
- **Dense but airy.** Small text, generous padding: card rows `px-5 py-3`/`py-4`, table rows about `h-14` with two-line cells, `gap-6` between cards.
- **Never display a stored credential.** Once yt4l has stored a secret it never shows it again: client secrets appear only as their last four characters, and secret inputs are `type="password"` with `autoComplete="off"`. The two exceptions are credentials yt4l issues for someone to copy elsewhere: a new SCIM token and a platform setup link. Each is shown once, at the moment it's created, with a warning that it can't be shown again; yt4l keeps only a hash.
- **No video platform in the browser.** No YouTube or Vimeo embeds, scripts, thumbnails or posters. A video's tile is an icon, not a frame of the video.

## Layout

- **App shell:** the page is `h-svh bg-muted/60`. A left sidebar (`w-60`) sits on it with no border. The main area is a white panel inset from the edges (`m-2 rounded-2xl border bg-background`) that scrolls on its own.
- **Sidebar:** the logo tile and product name at the top, then a nav list: Library, Playlists, and School settings for school administrators. Each item is an icon (`size-4 text-muted-foreground`) and a `text-sm` label in a `h-8 rounded-lg px-2` row; the active one is `bg-background shadow-xs font-medium`. The signed-in identity and sign out sit at the bottom. Below `md` the sidebar hides: a segmented control switches views and the account moves to the end of the page.
- **Logo:** a plain `size-7 rounded-lg bg-brand` tile until yt4l has a logo. Put the logo in that tile when it exists.
- **Top bar:** inside the panel, `h-14 border-b px-6`: a breadcrumb (`yt4l / Library`) with muted `/` separators and the current page in `text-foreground`; actions on the right, outline icon buttons then one primary button with a leading `Plus` (Prepare video on the library).
- **Phones:** below `sm`, tables keep one column and stack the other values under the row's label, titles wrap instead of truncating (touch has no tooltip), icon tiles hide, and row actions go icon-only with an `aria-label`. Check every screen at 390px and 320px wide.
- **Views stay mounted.** Switching views hides the others with `hidden`, so unsaved playlist edits survive.
- **Server-rendered pages** (`src/schools.ts` `layout`, used by sign-in, setup and the platform console) repeat the same tokens in inline CSS, because signed-out visitors load no app code. They are a centred card on the muted background with the logo tile and a caption; the platform console uses the wide layout with a table. Fonts there fall back to the system UI font, since signed-out requests can't fetch app assets.

## Components

- **Stat strip:** one card split into equal cells by `divide-x`. Each cell has a muted label, a value in `text-3xl font-medium tabular-nums`, and a muted detail. An attention or reassurance line spans the bottom, `border-t bg-muted/40`, with an icon and the sentence.
- **Card with a table:** `CardHead` holds a title and muted subtitle on the left, and search or outline actions on the right. The table fills the card edge to edge, header row `bg-muted/40` with `headCell` (`font-mono text-[11px] uppercase tracking-wide`). The first cell shows an `IconTile`, then a two-line label. Row actions are right-aligned `outline size="sm"` buttons, or `ghost size="icon-sm"` for icon-only actions such as delete or reorder.
- **Section label:** `sectionLabel` splits a card into parts, such as Videos or Tokens.
- **Icon tile:** `size-8 rounded-lg`, neutral `bg-muted text-muted-foreground` unless the colour carries meaning, such as `info` for a running preparation or `warning` for one that stopped.
- **Status pill:** `StatusPill`: a `bg-muted` pill with a `size-1.5` dot in the status colour and a `text-xs` label, such as Live, In use or Not linked.
- **Preparation status:** a card with the phase as its title, a Live pill, and four `h-1.5 rounded-full` stage bars (queued, starting, downloading, saving) filled `bg-info` as the job reaches them, never a made-up percentage.
- **Notice:** `Notice` reports the result of the last action: a check in `success` or an alert in `destructive`, on `bg-muted/40`.
- **Segmented control:** `Segmented` in `dashboard.tsx`, styled like shadcn's `TabsList` (a `bg-muted` track, white `shadow-xs` thumb). It switches views (with `aria-current="page"`) or filters (with `aria-pressed`), such as the views on phones and whose playlists (Private or a team). Use shadcn `Tabs` only for real, linked tab panels.
- **Buttons:** one primary (`default`, Braun orange) per view: Prepare video on the library, Save changes in the playlist editor, Save when linking a group. Everything else is `outline`, or `ghost` for icon-only actions in dense rows. Actions that delete or revoke something someone may still rely on confirm through `AlertDialog`, never `window.confirm`: deleting a saved video or a playlist, revoking a SCIM token, removing an older Entra client secret. Show a failure inside the open dialog, because the page behind a modal is hidden from assistive technology. Reversible edits, such as removing a video from an unsaved playlist or unlinking a group, don't confirm. When a dialog closes, return focus to the control that opened it, or to a nearby control if that one is gone.
- **Empty states:** a single muted sentence inside the card, plus the action that fills it.

## Check your work

Render every changed state in a browser at 2x and compare it with `reference.png`: the neutral palette, the font weights, the mono values, the border weight, and colour used only for status.
