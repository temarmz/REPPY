const encoder = new TextEncoder()
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(value: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}

// Telegram's /start parameter accepts at most 64 base64url characters.
// The browser keeps the verifier. Only its SHA-256 digest travels to the bot.
export function loginChallenge(command: string) {
  const match = command.match(/^\/start\s+login_([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/)
  if (!match) return null
  const digest = atob(match[1].replace(/-/g, '+').replace(/_/g, '/') + '=')
  return hex(Uint8Array.from(digest, char => char.charCodeAt(0)))
}

export function randomLoginCode() {
  const sample = new Uint32Array(1)
  do { crypto.getRandomValues(sample) } while (sample[0] >= 4_200_000_000)
  return String(sample[0] % 100_000_000).padStart(8, '0')
}

export async function loginCodeHash(secret: string, challenge: string, code: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const payload = encoder.encode('reppy:telegram-login:v1:' + challenge + ':' + code)
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, payload)))
}
