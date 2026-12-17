type Hook = {
  sms?: { phone?: string; otp?: string }
  user?: { phone?: string; phone_change?: string }
}

export async function deliver(payload: unknown, apiId: string, sender?: string, send = fetch) {
  const { sms, user } = payload as Hook
  // Current Auth supplies the actual destination. Older versions may expose
  // only user.phone. Never send to an ambiguous pending change.
  const target = sms?.phone ?? (user?.phone_change && user.phone ? null : user?.phone_change || user?.phone)
  const code = sms?.otp
  if (typeof target !== 'string' || !/^\+?79\d{9}$/.test(target) ||
      typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new Error('Invalid SMS request')
  const to = target.replace(/^\+/, '')
  const body = new URLSearchParams({
    api_id: apiId, to, json: '1', ttl: '5',
    msg: `Код REPPY: ${code}. Никому его не сообщайте.`,
  })
  if (sender) body.set('from', sender)
  const response = await send('https://sms.ru/sms/send', {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(3500),
  })
  if (!response.ok) throw new Error('SMS gateway unavailable')
  const result = await response.json()
  if (result?.status !== 'OK' || result?.sms?.[to]?.status !== 'OK') throw new Error('SMS rejected')
}
