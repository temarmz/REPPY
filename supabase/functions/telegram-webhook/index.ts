import { observeHandler } from '../_shared/observability.ts'
import { loginChallenge, loginCodeHash, randomLoginCode } from '../_shared/telegram-login-code.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

type TelegramMessage = {
  chat?: { id?: number; type?: string }
  from?: { id?: number; username?: string; first_name?: string }
  text?: string
}

type TelegramUpdate = { message?: TelegramMessage }

const telegramApi = (token: string, method: string) => `https://api.telegram.org/bot${token}/${method}`
const reppyWebUrl = 'https://temarmz-reppy-fd37.twc1.net/'
const iphoneInstructions = 'На iPhone открой REPPY в Safari. Если ссылка открылась в Telegram, скопируй её и вставь в Safari. Нажми «Поделиться» → «На экран „Домой“» → «Добавить». Если есть пункт «Открыть как веб-приложение», включи его перед добавлением.'

function hasExpectedSecret(request: Request, expectedSecret: string): boolean {
  const receivedSecret = request.headers.get('x-telegram-bot-api-secret-token') ?? ''
  if (receivedSecret.length !== expectedSecret.length) return false

  let mismatch = 0
  for (let index = 0; index < expectedSecret.length; index += 1) {
    mismatch |= receivedSecret.charCodeAt(index) ^ expectedSecret.charCodeAt(index)
  }
  return mismatch === 0
}

async function sendMessage(token: string, chatId: number, text: string): Promise<void> {
  const response = await fetch(telegramApi(token, 'sendMessage'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: `${text}\n\n${iphoneInstructions}`,
      reply_markup: { inline_keyboard: [[{ text: 'Открыть REPPY', url: reppyWebUrl }]] },
    }),
  })

  if (!response.ok) throw new Error(`Telegram sendMessage failed with ${response.status}`)
}

Deno.serve(observeHandler('telegram-webhook', async (request) => {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN')
  const webhookSecret = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!botToken || !webhookSecret || !supabaseUrl || !serviceRoleKey) {
    return new Response('Webhook is not configured', { status: 503 })
  }

  if (!hasExpectedSecret(request, webhookSecret)) return new Response('Unauthorized', { status: 401 })

  let update: TelegramUpdate
  try {
    update = await request.json()
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }

  const message = update.message
  const chatId = message?.chat?.id
  const telegramUserId = message?.from?.id
  const firstName = message?.from?.first_name
  if (message?.chat?.type !== 'private' || !chatId || !telegramUserId || !firstName) {
    return new Response('ok')
  }

  const command = message.text?.trim() ?? ''
  const challenge = loginChallenge(command)
  if (challenge) {
    if (chatId !== telegramUserId || !Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) return new Response('ok')
    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
    const code = randomLoginCode()
    const { data: issued, error } = await admin.rpc('issue_telegram_login_code', {
      p_challenge: challenge, p_code_hash: await loginCodeHash(webhookSecret, challenge, code), p_telegram_user_id: telegramUserId,
    })
    if (error) throw error
    const text = issued === true
      ? `Код для входа в REPPY: <code>${code}</code>\n\nВернись в REPPY на устройстве, где запросил код. Он действует 5 минут. Никому его не сообщай, даже поддержке. Если ты не начинал вход, проигнорируй сообщение.`
      : 'Код не выдан. Для уже привязанного аккаунта запроси новый код в REPPY через 30 секунд. Для первого входа используй обычный вход через Telegram или приглашение тренера.'
    const response = await fetch(telegramApi(botToken, 'sendMessage'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
    })
    if (!response.ok) throw new Error('Telegram login code delivery failed')
    return new Response('ok')
  }
  const startCode = command.match(/^\/start\s+([a-f0-9]{48})$/i)?.[1]?.toLowerCase()
  if (!startCode) {
    await sendMessage(botToken, chatId, 'Привет! Нажми «Открыть REPPY», чтобы перейти в приложение. Чтобы получать уведомления здесь, выбери «Подключить Telegram» в профиле REPPY.')
    return new Response('ok')
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
  const { data: linked, error } = await supabase.rpc('consume_telegram_link_code', {
    p_code: startCode,
    p_telegram_user_id: telegramUserId,
    p_chat_id: chatId,
    p_username: message.from?.username ?? null,
    p_first_name: firstName,
  })

  if (error) throw error
  await sendMessage(
    botToken,
    chatId,
    linked === true
      ? 'Telegram успешно подключён к REPPY. Здесь будут приходить уведомления о тренировках.'
      : 'Эта ссылка уже использована или устарела. Вернись в REPPY и создай новую ссылку для подключения.',
  )

  return new Response('ok')
}))
