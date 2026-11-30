import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"
import { voidPlugin } from "void"

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [
    react(),
    tailwindcss(),
    voidPlugin(),
    {
      name: "yt4l-worker-exports",
      // Keep the deployed native classes while Void owns the fetch entrypoint.
      transform(code, id) {
        if (id.endsWith("/.void/entry.ts")) {
          return {
            code: `${code}\nexport { Downloader, Ingest, VideoSource, AdmissionAgent } from "../src/index.ts";`,
            map: null,
          }
        }
      },
    },
  ],
})
