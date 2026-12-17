import { webRedirectUris } from '../_shared/telegram-web.ts'
export { telegramCorsHeaders as telegramAuthCorsHeaders } from '../_shared/telegram-web.ts'

// Keep these exact. Prefix/origin matching would turn the public code exchange
// into a redirect oracle. New clients must register their callback in BotFather.
const telegramRedirectUris = new Set([
  ...webRedirectUris,
  'reppy://auth/telegram',
])

export function isAllowedTelegramRedirect(uri: string): boolean {
  return telegramRedirectUris.has(uri)
}
