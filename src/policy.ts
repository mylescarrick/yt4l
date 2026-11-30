export function videoURL(value: unknown): string | null {
  if (typeof value !== "string") return null
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null
    if (["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(url.hostname)) {
      // Unlisted videos need their hash. Only the player URL downloads without a login.
      const match =
        url.hostname === "player.vimeo.com"
          ? /^\/video\/(\d{1,12})$/.exec(url.pathname)
          : /^\/(\d{1,12})(?:\/([\da-f]{6,32}))?$/.exec(url.pathname)
      // Vimeo shares unlisted links as /<id>/<hash> or /<id>?h=<hash>.
      const hash = match?.[2] ?? url.searchParams.get("h")
      if (!match || (hash && !/^[\da-f]{6,32}$/.test(hash))) return null
      return `https://player.vimeo.com/video/${match[1]}${hash ? `?h=${hash}` : ""}`
    }
    let id: string | null = null
    if (url.hostname === "youtu.be") id = url.pathname.slice(1)
    if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
      if (url.pathname === "/watch") id = url.searchParams.get("v")
      else id = /^\/(?:shorts|embed)\/([\w-]{11})$/.exec(url.pathname)?.[1] ?? null
    }
    return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null
  } catch {
    return null
  }
}

export function byteRange(header: string, size: number): { offset: number; length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2]) || size === 0) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size)
    return null
  return { offset: start, length: end - start + 1 }
}
