import { defineEnv, string } from "void/env"

export default defineEnv({
  // Optional orb transport; production always uses the Container binding.
  LOCAL_DOWNLOADER_URL: string().optional(),
  // The Cloudflare Access application in front of the library: its team domain, such as
  // "example.cloudflareaccess.com", and its audience tag. Public identifiers, not credentials;
  // set them per deployment. Without them, every request outside a school host gets 503.
  ACCESS_TEAM_DOMAIN: string().optional(),
  ACCESS_AUD: string().optional(),
  // Secret AES-GCM key ring for school client secrets and sign-in state:
  // {"active":"k1","keys":{"k1":"<32 random bytes, base64>"}}. Required only for school hosts.
  VAULT_KEYS: string().optional(),
  // Platform console: the Access-protected host that serves it, the comma-separated emails of
  // platform administrators, and the parent domain every school address must sit under.
  PLATFORM_HOST: string().optional(),
  PLATFORM_ADMINS: string().optional(),
  SCHOOL_DOMAIN: string().optional(),
})
