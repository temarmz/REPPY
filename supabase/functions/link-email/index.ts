import { createClient } from 'jsr:@supabase/supabase-js@2'
import { observeHandler } from '../_shared/observability.ts'
import { telegramCorsHeaders } from '../_shared/telegram-web.ts'
import { deliver, handle } from './handler.ts'

Deno.serve(observeHandler('link-email', async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 })
  if (request.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405 })
  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const from = Deno.env.get('REPPY_EMAIL_FROM')
  if (!url || !serviceKey || !apiKey || !from) return Response.json({ error: 'unavailable' }, { status: 503 })

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  return handle(request, admin, serviceKey, (email, code) => deliver(email, code, apiKey, from))
}, telegramCorsHeaders))
