// AES-256-GCM envelopes for values yt4l must read back, such as a school's client secret.
// VAULT_KEYS is a Worker secret: {"active":"k1","keys":{"k1":"<32 bytes base64>"}}.
// The AAD binds each envelope to its key and purpose, so it can't be replayed elsewhere.

interface KeyRing {
  active: string
  keys: Record<string, string>
}
interface Envelope {
  v: 1
  k: string
  n: string
  c: string
}

const encoder = new TextEncoder()
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

export const base64url = (bytes: Uint8Array) =>
  b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)))
export async function sha256(text: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))))
}

function ring(keys: string | undefined): KeyRing {
  const parsed = keys ? (JSON.parse(keys) as KeyRing) : null
  if (!parsed?.keys?.[parsed.active]) throw new Error("VAULT_KEYS is not configured.")
  return parsed
}
const importKey = (raw: string) =>
  crypto.subtle.importKey("raw", unb64(raw), "AES-GCM", false, ["encrypt", "decrypt"])
const aad = (keyId: string, purpose: string[]) =>
  encoder.encode(JSON.stringify([1, keyId, ...purpose]))

export async function seal(keys: string | undefined, purpose: string[], value: unknown) {
  const { active, keys: all } = ring(keys)
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad(active, purpose) },
    await importKey(all[active]),
    encoder.encode(JSON.stringify(value)),
  )
  const envelope: Envelope = { v: 1, k: active, n: b64(nonce), c: b64(new Uint8Array(ciphertext)) }
  return JSON.stringify(envelope)
}

// Returns null for anything that doesn't decrypt: tampered, wrong purpose or retired key.
export async function open<T>(keys: string | undefined, purpose: string[], sealed: string) {
  try {
    const envelope = JSON.parse(sealed) as Envelope
    const raw = ring(keys).keys[envelope.k]
    if (envelope.v !== 1 || !raw) return null
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(envelope.n), additionalData: aad(envelope.k, purpose) },
      await importKey(raw),
      unb64(envelope.c),
    )
    return JSON.parse(new TextDecoder().decode(plain)) as T
  } catch {
    return null
  }
}
