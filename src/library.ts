import { videoURL } from "./policy"

export interface Preparation {
  id: string
  status: "saved" | "preparing"
  reused: boolean
}

export interface LibraryVideo {
  id: string
  title: string
  creator: string
  duration: number | null
  size: number
  savedAt: string
  source: string | null
  media: string
}

export interface LibraryPage {
  videos: LibraryVideo[]
  cursor: string | null
}

// Each school's media, tombstones and job links live under its own R2 prefix. The Access host
// keeps the unprefixed pilot layout, so deployed keys and Agent names never move.
export const mediaPrefix = (school?: string | null) => (school ? `schools/${school}/` : "")

// Source Agents are named prefix + canonical URL, so schools never share preparation state.
export function sourceScope(name: string) {
  const school = /^schools\/([^/]+)\//.exec(name)?.[1] ?? null
  const prefix = mediaPrefix(school)
  return { school, prefix, source: name.slice(prefix.length) }
}

// Only top-level `<id>.mp4` keys under the prefix are videos; the delimiter skips other schools,
// tombstones and job links without listing them.
export const listVideos = (bucket: R2Bucket, prefix: string, cursor?: string) =>
  bucket.list({ prefix, delimiter: "/", limit: 100, cursor, include: ["customMetadata"] })
export const isVideoKey = (key: string, prefix: string) =>
  key.startsWith(prefix) && /^[a-f0-9-]{36}\.mp4$/.test(key.slice(prefix.length))

export function describeVideo(object: R2Object, admin: boolean): LibraryVideo {
  const id = object.key.slice(object.key.lastIndexOf("/") + 1, -4)
  const metadata = object.customMetadata ?? {}
  const source = videoURL(metadata.source)
  const sourceId = source
    ? (new URL(source).searchParams.get("v") ?? source.split("/video/")[1]?.split("?")[0])
    : id.slice(0, 8)
  const duration = Number(metadata.duration)
  return {
    id,
    title: metadata.title || `Saved video · ${sourceId}`,
    creator: metadata.creator || "Private classroom copy",
    duration: Number.isFinite(duration) && duration > 0 ? duration : null,
    size: object.size,
    savedAt: object.uploaded.toISOString(),
    source: source && visibleSource(source, admin),
    media: `/media/${id}.mp4`,
  }
}

// Vimeo's unlisted hash grants access to the original; only administrators see it.
export const visibleSource = (source: string, admin: boolean) =>
  admin ? source : source.replace(/^(https:\/\/player\.vimeo\.com\/video\/\d+)\?h=.*$/, "$1")

// The signed-in staff member's own outstanding preparations, from GET /api/jobs.
export interface ActivePreparation {
  id: string
  link: string
}
