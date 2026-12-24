type Box = { x1: number; y1: number; x2: number; y2: number }
type Plan = {
  pageKind: 'personal' | 'collective'
  width: number; height: number; byteSize: number; objectKey: string; sha256: string
  maskLayout: { tableArea: Box; headerArea: Box } | null
  bands: Array<Pick<Box, 'y1' | 'y2'> & Partial<Box>>
  schoolName: string; personName: string
}

export interface TeacherEnv {
  ARCHIVE_BUCKET: R2Bucket
  TEACHER_ORIGIN?: string
  TEACHER_EDGE_SECRET?: string
  TEACHER_FONT_URL?: string
  IMAGES?: ImagesBinding & {
    text(value: string, options: { size: number; color: string; font: { url: string } }): ImageTransformer
  }
}

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid teacher image')
}

// 1-bit indexed PNG. Index 1 is solid white, 0 is transparent.
// Build a mask only, never decode the unredacted JPEG in JavaScript.
function pngChunk(name: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length)
  chunk.set(new TextEncoder().encode(name), 4)
  chunk.set(data, 8)
  let crc = 0xffffffff
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  view.setUint32(chunk.length - 4, ~crc)
  return chunk
}

export async function teacherMask(plan: Plan) {
  const { width, height, bands, maskLayout } = plan
  requireValid(maskLayout && bands.length > 0 && bands.length <= 128)
  const { tableArea: table, headerArea: header } = maskLayout
  const valid = (b: Box) => [b.x1, b.x2, b.y1, b.y2].every(Number.isSafeInteger) &&
    b.x1 >= 0 && b.x1 < b.x2 && b.x2 <= width && b.y1 >= 0 && b.y1 < b.y2 && b.y2 <= height
  requireValid(valid(table) && valid(header))
  requireValid(header.y2 <= Math.min(...bands.map(b => b.y1)))
  const stride = 1 + Math.ceil(width / 8)
  const pixels = new Uint8Array(stride * height)
  function paint(b: Box, white: boolean) {
    for (let y = b.y1; y < b.y2; ++y) {
      const offset = y * stride + 1
      let x = b.x1
      function bit() {
        const mask = 128 >> (x % 8)
        if (white) pixels[offset + (x >> 3)] |= mask
        else pixels[offset + (x >> 3)] &= ~mask
        x++
      }
      while (x < b.x2 && x % 8) bit()
      const end = Math.floor(b.x2 / 8) * 8
      if (end > x) {
        pixels.fill(white ? 255 : 0, offset + x / 8, offset + end / 8)
        x = end
      }
      while (x < b.x2) bit()
    }
  }
  paint(table, true)
  paint(header, false)
  for (const band of bands) {
    const b = { ...band, x1: band.x1 ?? table.x1, x2: band.x2 ?? table.x2 }
    requireValid(valid(b) && b.x1 >= table.x1 && b.x2 <= table.x2 &&
      b.y1 >= table.y1 && b.y2 <= table.y2)
    paint(b, false)
  }
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr.set([1, 3], 8)
  const deflated = new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'))
  const data = new Uint8Array(await new Response(deflated).arrayBuffer())
  return new Blob([new Uint8Array([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr),
    pngChunk('PLTE', new Uint8Array([0,0,0,255,255,255])), pngChunk('tRNS', new Uint8Array([0,255])),
    pngChunk('IDAT', data), pngChunk('IEND', new Uint8Array())], { type: 'image/png' })
}

async function render(plan: Plan, env: TeacherEnv) {
  const { IMAGES: images, TEACHER_FONT_URL: font } = env
  requireValid(images && font && new URL(font).protocol === 'https:')
  const { width, height, objectKey, sha256, byteSize } = plan
  requireValid([width, height, byteSize].every(Number.isSafeInteger) &&
    width > 0 && height > 0 && width <= 10000 && height <= 10000 && width * height <= 40_000_000 &&
    byteSize > 0 && byteSize <= 5242880 && /^[0-9a-f]{64}$/.test(sha256) &&
    objectKey.length <= 256 && !objectKey.includes('..') &&
    /^archive\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/[a-f0-9]{2}\/[a-f0-9]{64}\.jpg$/.test(objectKey) &&
    objectKey.endsWith('/' + sha256 + '.jpg'))
  requireValid(plan.pageKind === 'collective' || plan.pageKind === 'personal')
  const overlay = plan.pageKind === 'collective' ? await teacherMask(plan) : null
  const object = await env.ARCHIVE_BUCKET.get(objectKey)
  requireValid(object && object.size === byteSize)
  const bytes = await object.arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  requireValid(Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === sha256)
  const source = new Blob([bytes])
  const info = await images.info(source.stream())
  requireValid('width' in info && info.width === width && info.height === height && info.format === 'image/jpeg')
  let image = images.input(source.stream())
  if (overlay) image = image.draw(overlay.stream(), { left: 0, top: 0, opacity: 1 })
  requireValid(plan.schoolName?.trim() && plan.personName?.trim())
  const label = plan.schoolName + ' ' + plan.personName + ' 仅供个人核对'
  const size = Math.min(42, Math.floor(width / (label.length + 2)))
  requireValid(size >= 10)
  requireValid(size + Math.floor(height / 2) <= height)
  const mark = images.text(label, { font: { url: font }, size, color: '#333333' })
  const result = await image.draw(mark, { top: Math.floor(height / 2), left: 4, opacity: 0.28 })
    .output({ format: 'image/jpeg', quality: 90 })
  const response = result.response()
  requireValid(response.ok && response.body && response.headers.get('Content-Type') === 'image/jpeg')
  return response.body
}

export async function teacherImage(request: Request, env: TeacherEnv): Promise<Response> {
  const origin = env.TEACHER_ORIGIN
  const headers = new Headers({ 'Cache-Control': 'private, no-store', Vary: 'Origin',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' })
  const denied = () => new Response(null, { status: 403, headers })
  if (!origin || !/^https:\/\/[a-z0-9.-]+$/i.test(origin) || request.headers.get('Origin') !== origin) return denied()
  headers.set('Access-Control-Allow-Origin', origin)
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods', 'POST')
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Cache-Control, Pragma')
    return new Response(null, { status: 204, headers })
  }
  try {
    if (request.method !== 'POST' || !env.TEACHER_EDGE_SECRET || env.TEACHER_EDGE_SECRET.length < 32 ||
        request.headers.get('Content-Length') !== '36' || new URL(request.url).search) return denied()
    const ticket = await request.text()
    if (!/^[0-9a-f-]{36}$/.test(ticket)) return denied()
    const grant = await fetch(origin + '/api/teacher-image/redeem', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + env.TEACHER_EDGE_SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket })
    })
    if (!grant.ok) return denied()
    const body = await render(await grant.json<Plan>(), env)
    headers.set('Content-Type', 'image/jpeg')
    return new Response(body, { headers })
  } catch {
    // No fallback to the source image; do not log credentials, names or the page key.
    return denied()
  }
}
