export const reppyWebUrl = 'https://reppyapp.ru/'
const webOrigin = new URL(reppyWebUrl).origin

export function telegramCorsHeaders(request: Request): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  })
  if (request.headers.get('Origin') === webOrigin) headers.set('Access-Control-Allow-Origin', webOrigin)
  return headers
}

export function telegramMessage(chatId: number, text: string) {
  return {
    chat_id: chatId,
    text,
    reply_markup: { inline_keyboard: [[{ text: 'Открыть REPPY', url: reppyWebUrl }]] },
  }
}
