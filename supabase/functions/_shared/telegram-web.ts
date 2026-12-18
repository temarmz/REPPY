const reppyWebUrl = 'https://temarmz-reppy-fd37.twc1.net/'
export const webRedirectUris = ['https://reppyapp.ru/', reppyWebUrl, 'https://temarmz.github.io/REPPY/'] as const
const webOrigins = new Set(webRedirectUris.map((uri) => new URL(uri).origin))

export function telegramCorsHeaders(request: Request): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  })
  const origin = request.headers.get('Origin')
  if (origin && webOrigins.has(origin)) headers.set('Access-Control-Allow-Origin', origin)
  return headers
}

export function telegramMessage(chatId: number, text: string) {
  return {
    chat_id: chatId,
    text,
    reply_markup: { inline_keyboard: [[{ text: 'Открыть REPPY', url: reppyWebUrl }]] },
  }
}
