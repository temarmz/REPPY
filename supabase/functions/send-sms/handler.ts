import { Webhook } from 'npm:standardwebhooks@1.0.0'
import { deliver } from './provider.ts'

const failure = (status: number) => Response.json({
  error: { http_code: status, message: 'SMS delivery unavailable' },
}, { status })

export async function handle(request: Request, env: (key: string) => string | undefined, send = fetch) {
  if (request.method !== 'POST') return failure(405)
  const secret = env('SEND_SMS_HOOK_SECRET')?.replace(/^v1,whsec_/, '')
  const apiId = env('SMS_RU_API_ID')
  if (!secret || !apiId) return failure(503)
  let payload: unknown
  try {
    const raw = await request.text()
    payload = new Webhook(secret).verify(raw, Object.fromEntries(request.headers))
  } catch {
    return failure(401)
  }
  try {
    await deliver(payload, apiId, env('SMS_RU_FROM'), send)
    return Response.json({})
  } catch {
    return failure(502)
  }
}
