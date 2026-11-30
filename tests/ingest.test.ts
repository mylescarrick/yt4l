import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { build } from "esbuild"
import { Miniflare, convertV4MiniflareOptions } from "miniflare"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

describe.each([false, true])("Workflow download (local transport: %s)", (local) => {
  let runtime: Miniflare
  let downloader: Server

  beforeAll(async () => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
        import { DurableObject } from "cloudflare:workers";
        export { Ingest } from "./src/index.ts";
        export class DownloadFixture extends DurableObject {
          async fetch(request) {
            const { url, slot, job } = await request.json();
            if (url === "scheduled" && (slot !== "slot-0" || job !== url ||
              this.ctx.id.toString() !== this.env.DOWNLOADER.idFromName("slot-0").toString()))
              return new Response("Wrong reusable slot or token", { status: 409 });
            const body = new ReadableStream({ start(controller) {
              controller.enqueue(new Uint8Array([7, 2]));
              controller.enqueue(new Uint8Array([19, 4, 13]));
              controller.close();
            }});
            return new Response(body, { headers: {
              "Content-Type": "video/mp4",
              "X-Video-Title": encodeURIComponent("Light & colour — 光"),
              "X-Video-Creator": encodeURIComponent("Science"),
              "X-Video-Duration": "73.5",
              "Content-Length": url === "truncated" ? "8" : "5"
            }});
          }
        }
        export default { async fetch(request, env) {
          const id = new URL(request.url).pathname.slice(1);
          const instance = request.method === "POST"
            ? await env.INGEST.create({ id, params: { url: id, ...(id === "scheduled" ? { slot: 0 } : {}) } })
            : await env.INGEST.get(id);
          return Response.json(await instance.status());
        }};
      `,
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      banner: {
        js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
      },
      conditions: ["workerd", "browser"],
      mainFields: ["browser", "module", "main"],
      define: { "import.meta.env.DEV": String(local) },
      external: ["cloudflare:*", "node:*"],
    })
    // A real HTTP connection must close on truncated bodies, like the Python server.
    downloader = createServer(async (request, response) => {
      let body = ""
      for await (const chunk of request) body += chunk
      const { url, slot, job } = JSON.parse(body)
      if (
        url === "scheduled" &&
        (slot !== "slot-0" || job !== url || request.url !== "/download")
      ) {
        response.writeHead(409)
        response.end("Wrong reusable slot or token")
        return
      }
      response.writeHead(200, {
        Connection: "close",
        "Content-Type": "video/mp4",
        "Content-Length": url === "truncated" ? "8" : "5",
        "X-Video-Title": encodeURIComponent("Light & colour — 光"),
        "X-Video-Creator": "Science",
        "X-Video-Duration": "73.5",
      })
      response.end(new Uint8Array([8, 3, 20, 5, 14]))
    })
    await new Promise<void>((resolve) => downloader.listen(0, "127.0.0.1", resolve))
    const { port } = downloader.address() as AddressInfo
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        name: "ingest-test",
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: "2026-11-07",
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: {
          DOWNLOADER: { className: "DownloadFixture", useSQLite: true },
        },
        workflows: { INGEST: { name: "ingest-test", className: "Ingest" } },
        r2Buckets: ["VIDEOS"],
        // Also set in production mode: it must still use the Container binding.
        bindings: { LOCAL_DOWNLOADER_URL: `http://127.0.0.1:${port}/download` },
      }),
    )
    await runtime.ready
  }, 20_000)

  afterAll(async () => {
    await runtime?.dispose()
    await new Promise<void>((resolve, reject) =>
      downloader?.close((error) => (error ? reject(error) : resolve())),
    )
  })

  it.each(["complete", "scheduled"])(
    "stores exact bytes and metadata into R2 (%s)",
    async (id) => {
      await runtime.dispatchFetch(`https://test/${id}`, { method: "POST" })
      await vi.waitFor(
        async () => {
          const result = await runtime.dispatchFetch(`https://test/${id}`)
          expect(await result.json()).toMatchObject({ status: "complete" })
        },
        { timeout: 15_000 },
      )
      const bucket = await runtime.getR2Bucket("VIDEOS")
      const object = await bucket.get(`${id}.mp4`)
      expect(object?.httpMetadata?.contentType).toBe("video/mp4")
      expect(object?.customMetadata).toMatchObject({
        title: "Light & colour — 光",
        creator: "Science",
        duration: "73.5",
      })
      expect([...new Uint8Array(await object!.arrayBuffer())]).toEqual(
        local ? [8, 3, 20, 5, 14] : [7, 2, 19, 4, 13],
      )
    },
    20_000,
  )

  it("does not mark a truncated download ready or store a partial video", async () => {
    await runtime.dispatchFetch("https://test/truncated", { method: "POST" })
    await vi.waitFor(
      async () => {
        const result = await runtime.dispatchFetch("https://test/truncated")
        expect(await result.json()).toMatchObject({ status: "errored" })
      },
      { timeout: 15_000 },
    )
    const bucket = await runtime.getR2Bucket("VIDEOS")
    expect(await bucket.get("truncated.mp4")).toBeNull()
  }, 20_000)
})
