import { reppyWebUrl } from '../_shared/telegram-web.ts'
export { telegramCorsHeaders as telegramAuthCorsHeaders } from '../_shared/telegram-web.ts'

// Keep these exact. Prefix/origin matching would turn the public code exchange
// into a redirect oracle. New clients must register their callback in BotFather.
export function isAllowedTelegramRedirect(uri: string): boolean {
  return uri === reppyWebUrl || uri === 'reppy://auth/telegram'
}
