type User = { id: string; email?: string; email_confirmed_at?: string }
type Result = { data: { user: User | null }; error: { code?: string } | null }
type Admin = {
  auth: {
    getUser(token: string): Promise<Result>
    admin: { updateUserById(id: string, attrs: { email: string; email_confirm: true }): Promise<Result> }
  }
  rpc(name: 'email_link_challenge', args: {
    p_profile_id: string; p_email: string; p_code_hash: string; p_verify: boolean
  }): PromiseLike<{ data: unknown; error: unknown }>
}

const reply = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function issueCode() {
  const sample = new Uint32Array(1)
  do { crypto.getRandomValues(sample) } while (sample[0] >= 4_294_000_000)
  return String(sample[0] % 1_000_000).padStart(6, '0')
}

async function proof(secret: string, user: string, email: string, code: string) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const payload = encoder.encode(JSON.stringify(['reppy:first-email:v1', user, email, code]))
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, payload))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export async function deliver(email: string, code: string, apiKey: string, from: string, send = fetch) {
  const response = await send('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to: [email], subject: 'Привязка почты к аккаунту REPPY',
      text: 'Код привязки почты к аккаунту REPPY — ' + code +
        '. Он действует 10 минут. Никому его не сообщай. Если ты не запрашивал код, проигнорируй это письмо.',
    }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error('Delivery unavailable')
}

export async function handle(request: Request, admin: Admin, secret: string,
  send: (email: string, code: string) => Promise<void>) {
  try {
    const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    if (!token) return reply(401, { error: 'unauthorized' })
    const { data: { user }, error } = await admin.auth.getUser(token)
    if (error || !user) return reply(401, { error: 'unauthorized' })

    const body = await request.json().catch(() => null)
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    const parts = email.split('@')
    if (email.length > 254 || parts.length !== 2 || parts[0].length > 64 ||
      !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(parts[0]) || /^\.|\.$|\.\./.test(parts[0]) ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(parts[1]) || email.endsWith('.invalid')) {
      return reply(400, { error: 'invalid_email' })
    }
    const verify = Object.hasOwn(body, 'code')
    const code = verify ? body.code : issueCode()
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return reply(400, { error: 'invalid_code' })
    const result = await admin.rpc('email_link_challenge', {
      p_profile_id: user.id, p_email: email,
      p_code_hash: await proof(secret, user.id, email, code), p_verify: verify,
    })
    if (result.error || !result.data) return reply(503, { error: 'unavailable' })
    const claim = result.data as { status: string; retryAfterSeconds?: number }
    switch (claim.status) {
      case 'forbidden': return reply(403, { error: 'forbidden' })
      case 'email_unavailable': return reply(409, { error: 'email_unavailable' })
      case 'invalid_code': return reply(400, { error: 'invalid_code' })
      case 'rate_limited': return reply(429, { error: 'rate_limited', retryAfterSeconds: claim.retryAfterSeconds })
      case 'linked': return reply(200, { status: 'linked' })
      case 'send':
        if (verify) break
        await send(email, code)
        return reply(200, { status: 'sent' })
      case 'verified': {
        if (!verify) break
        const update = await admin.auth.admin.updateUserById(user.id, { email, email_confirm: true })
        if (['email_exists', 'user_already_exists'].includes(update.error?.code ?? '')) {
          return reply(409, { error: 'email_unavailable' })
        }
        const linked = update.data.user
        if (!update.error && linked?.id === user.id && linked.email?.toLowerCase() === email && linked.email_confirmed_at) {
          return reply(200, { status: 'linked' })
        }
      }
    }
  } catch {
    // Never log provider errors, addresses, tokens or codes.
  }
  return reply(503, { error: 'unavailable' })
}
