import { createClient } from 'jsr:@supabase/supabase-js@2'
import { observeHandler } from '../_shared/observability.ts'
import { telegramCorsHeaders } from '../_shared/telegram-web.ts'
import { loginCodeHash, sha256Hex } from '../_shared/telegram-login-code.ts'
import { telegramSession } from '../telegram-auth/session.ts'

const failure = (status: number, error: string) => Response.json({ error }, { status })

Deno.serve(observeHandler('telegram-login-code', async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 })
  if (request.method !== 'POST') return failure(405, 'method_not_allowed')
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const secret = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')
  if (!url || !serviceKey || !secret) return failure(503, 'unavailable')

  const body = await request.json().catch(() => null)
  const verifier = body?.verifier
  const code = body?.code
  if (typeof verifier !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(verifier)
    || typeof code !== 'string' || !/^\d{8}$/.test(code)) return failure(400, 'invalid_code')

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
  const ip = request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
  const limit = await admin.rpc('consume_telegram_auth_rate_limit', {
    p_key: await sha256Hex('telegram-login-code:' + ip), p_limit: 20, p_window_seconds: 300, p_block_seconds: 300,
  })
  if (limit.error) return failure(503, 'unavailable')
  if (limit.data?.allowed !== true) return failure(429, 'rate_limited')

  const challenge = await sha256Hex(verifier)
  const { data: userId, error } = await admin.rpc('consume_telegram_login_code', {
    p_challenge: challenge, p_code_hash: await loginCodeHash(secret, challenge, code),
  })
  if (error) return failure(503, 'unavailable')
  if (!userId || typeof userId !== 'string') return failure(400, 'invalid_code')
  const session = await telegramSession(admin.auth.admin, userId)
  return Response.json(session, { headers: { 'Cache-Control': 'no-store' } })
}, telegramCorsHeaders))
