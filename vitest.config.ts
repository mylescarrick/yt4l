import { defineConfig } from "vitest/config"

// Unit and Miniflare integration tests manage their own runtime, not Vite's.
export default defineConfig({})
