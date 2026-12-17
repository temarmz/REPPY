import { Webhook } from 'npm:standardwebhooks@1.0.0'
import { handle } from './handler.ts'

Deno.test('Only an authentic recent hook can submit the signed SMS', async () => {
  const secret = btoa('fixture-only-secret')
  const env = (key: string) => ({ SEND_SMS_HOOK_SECRET: 'v1,whsec_' + secret, SMS_RU_API_ID: 'test' })[key]
  const raw = JSON.stringify({ sms: { phone: '+79000000001', otp: '012345' } })
  let sent = 0
  const send = async () => {
    sent++
    return Response.json({ status: 'OK', sms: { '79000000001': { status: 'OK' } } })
  }
  for (const [age, modified, expected] of [[0, true, 401], [600, false, 401], [0, false, 200]] as const) {
    const date = new Date(Date.now() - age * 1000)
    const request = new Request('https://example.invalid', {
      method: 'POST', body: modified ? raw + ' ' : raw,
      headers: {
        'webhook-id': 'id', 'webhook-timestamp': String(Math.floor(date.getTime() / 1000)),
        'webhook-signature': new Webhook(secret).sign('id', date, raw),
      },
    })
    const response = await handle(request, env, send)
    if (response.status !== expected) throw new Error('Unexpected hook status ' + response.status)
  }
  if (sent !== 1) throw new Error('Unexpected send count')
})
