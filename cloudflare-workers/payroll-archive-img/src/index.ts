import { teacherImage, type TeacherEnv } from './teacher'

export interface Env extends TeacherEnv {
  ARCHIVE_BUCKET: R2Bucket
  R2_SIGNING_SECRET: string
}

const MAX_KEY_LENGTH = 256
const MAX_TTL_SECONDS = 3600
const SAFE_KEY_PATTERN = /^archive\/[A-Za-z0-9._/-]+$/
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow'
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS
    }
  })
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!HEX_SHA256_PATTERN.test(hex)) return null
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function isSafeArchiveKey(key: string): boolean {
  if (!key || key.length > MAX_KEY_LENGTH) return false
  if (key.includes('..') || key.includes('//') || key.includes('\\')) return false
  return SAFE_KEY_PATTERN.test(key)
}

async function verifySignature(
  secret: string,
  objectKey: string,
  expSeconds: number,
  sigHex: string
): Promise<boolean> {
  const sigBytes = hexToBytes(sigHex.toLowerCase())
  if (!sigBytes || !secret) return false

  const enc = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  )
  return crypto.subtle.verify(
    'HMAC',
    cryptoKey,
    sigBytes,
    enc.encode(`${objectKey}:${expSeconds}`)
  )
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/teacher-image') return teacherImage(request, env)

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse({ error: 'method_not_allowed' }, 405)
    }

    if (url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'payroll-archive-img' }, 200)
    }

    if (url.pathname !== '/archive-img') {
      return jsonResponse({ error: 'not_found' }, 404)
    }

    if (!env.R2_SIGNING_SECRET) {
      console.error(JSON.stringify({ event: 'missing_signing_secret' }))
      return jsonResponse({ error: 'service_misconfigured' }, 500)
    }

    const key = (url.searchParams.get('k') ?? '').trim()
    const expRaw = (url.searchParams.get('exp') ?? '').trim()
    const sig = (url.searchParams.get('sig') ?? '').trim()

    if (!isSafeArchiveKey(key) || !/^\d{10,12}$/.test(expRaw) || !sig) {
      return jsonResponse({ error: 'invalid_parameters' }, 403)
    }

    const expSeconds = Number(expRaw)
    const nowSeconds = Math.floor(Date.now() / 1000)
    if (!Number.isSafeInteger(expSeconds) || expSeconds < nowSeconds || expSeconds - nowSeconds > MAX_TTL_SECONDS) {
      return jsonResponse({ error: 'link_expired' }, 403)
    }

    const valid = await verifySignature(env.R2_SIGNING_SECRET, key, expSeconds, sig)
    if (!valid) {
      console.warn(JSON.stringify({ event: 'invalid_signature', keyPrefix: key.slice(0, 32) }))
      return jsonResponse({ error: 'invalid_signature' }, 403)
    }

    const object = await env.ARCHIVE_BUCKET.get(key, {
      onlyIf: request.headers
    })
    if (!object) {
      return jsonResponse({ error: 'image_not_found' }, 404)
    }

    const headers = new Headers(SECURITY_HEADERS)
    object.writeHttpMetadata(headers)
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'image/jpeg')
    }
    headers.set('ETag', object.httpEtag)
    headers.set('Content-Disposition', 'inline')
    headers.set('Cache-Control', 'private, max-age=60')

    if (!('body' in object) || object.body === null) {
      return new Response(null, { status: 304, headers })
    }

    return new Response(request.method === 'HEAD' ? null : object.body, {
      status: 200,
      headers
    })
  }
} satisfies ExportedHandler<Env>
