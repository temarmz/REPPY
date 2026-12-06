// Keep these exact. Prefix/origin matching would turn the public code exchange
// into a redirect oracle. New clients must register their callback in BotFather.
const webRedirectUris = [
  'https://temarmz.github.io/REPPY/',
  'https://temarmz-reppy-fd37.twc1.net/',
]
const telegramRedirectUris = new Set([
  ...webRedirectUris,
  'reppy://auth/telegram',
])
const webOrigins = new Set(webRedirectUris.map((uri) => new URL(uri).origin))

export function isAllowedTelegramRedirect(uri: string): boolean {
  return telegramRedirectUris.has(uri)
}

export function telegramAuthCorsHeaders(request: Request): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  })
  const origin = request.headers.get('Origin')
  if (origin && webOrigins.has(origin)) headers.set('Access-Control-Allow-Origin', origin)
  return headers
}
