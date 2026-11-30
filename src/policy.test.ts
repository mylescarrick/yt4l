import { describe, expect, it } from "vitest"
import { byteRange, videoURL } from "./policy"

describe("submitted links", () => {
  it("keeps only the video ID, never playlist or tracking parameters", () => {
    for (const url of [
      "https://youtu.be/Abcde_12-34?t=7",
      "https://www.youtube.com/watch?v=Abcde_12-34&list=PL123",
      "https://m.youtube.com/shorts/Abcde_12-34",
    ]) {
      expect(videoURL(url)).toBe("https://www.youtube.com/watch?v=Abcde_12-34")
    }
  })
  it("keeps a Vimeo unlisted hash and canonicalizes to the player URL", () => {
    expect(videoURL("https://vimeo.com/1226830834/b2516fa755?share=copy&fl=cl&fe=ci")).toBe(
      "https://player.vimeo.com/video/1226830834?h=b2516fa755",
    )
    expect(videoURL("https://vimeo.com/1226830834?h=b2516fa755&share=copy")).toBe(
      "https://player.vimeo.com/video/1226830834?h=b2516fa755",
    )
    expect(videoURL("https://player.vimeo.com/video/1226830834?h=b2516fa755&autoplay=1")).toBe(
      "https://player.vimeo.com/video/1226830834?h=b2516fa755",
    )
    expect(videoURL("https://www.vimeo.com/76979871?share=copy")).toBe(
      "https://player.vimeo.com/video/76979871",
    )
  })
  it("rejects arbitrary hosts, credentials, playlists and malformed input", () => {
    for (const url of [
      "https://vimeo.com.attacker.test/76979871",
      "https://vimeo.com/channels/staffpicks/76979871",
      "https://vimeo.com/showcase/123",
      "https://player.vimeo.com/video/76979871?h=../../x",
      "https://vimeo.com/76979871?h=../../x",
      "https://vimeo.com/76979871/notahash",
      "http://youtu.be/Abcde_12-34",
      "https://youtube.com.attacker.test/watch?v=Abcde_12-34",
      "https://user@youtube.com/watch?v=Abcde_12-34",
      "https://youtube.com/playlist?list=123",
      "https://127.0.0.1/",
      null,
      {},
      "https://youtu.be/abc",
    ])
      expect(videoURL(url)).toBeNull()
  })
})

describe("playback seeking", () => {
  it("supports bounded, open-ended and suffix ranges", () => {
    expect(byteRange("bytes=10-29", 100)).toEqual({ offset: 10, length: 20 })
    expect(byteRange("bytes=70-", 100)).toEqual({ offset: 70, length: 30 })
    expect(byteRange("bytes=-12", 100)).toEqual({ offset: 88, length: 12 })
    expect(byteRange("bytes=90-200", 100)).toEqual({ offset: 90, length: 10 })
    expect(byteRange("bytes=-200", 100)).toEqual({ offset: 0, length: 100 })
  })
  it("rejects unsatisfiable and unsupported multipart ranges", () => {
    for (const range of [
      "bytes=100-",
      "bytes=20-10",
      "bytes=-0",
      "bytes=-",
      "bytes=0-1,4-5",
      "items=0-1",
    ])
      expect(byteRange(range, 100)).toBeNull()
    expect(byteRange("bytes=0-", 0)).toBeNull()
  })
})
