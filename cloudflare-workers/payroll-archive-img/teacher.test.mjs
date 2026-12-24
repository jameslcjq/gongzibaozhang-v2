// Run with Node 24 and the existing Sharp dependency from the hub worktree.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { teacherImage, teacherMask } from './src/teacher.ts'

const sharp = createRequire(resolve(process.env.HUB_ROOT, 'package.json'))('sharp')
const width = 601, height = 400
const plan = {
  width, height, pageKind: 'collective', schoolName: '模拟学校', personName: '模拟甲',
  maskLayout: {
    tableArea: { x1: 3, x2: 598, y1: 60, y2: 290 },
    headerArea: { x1: 3, x2: 598, y1: 60, y2: 110 }
  },
  bands: [{ y1: 110, y2: 170 }, { x1: 21, x2: 29, y1: 233, y2: 245 }]
}
test('所有像素均按本人行、窄列、表头、印章和表格边界遮挡', async () => {
  const blob = await teacherMask(plan)
  const raw = await sharp(Buffer.from(await blob.arrayBuffer())).ensureAlpha().raw().toBuffer()
  assert.equal(raw.length, width * height * 4)
  for (let y = 0; y < height; ++y) for (let x = 0; x < width; ++x) {
    const hidden = x >= 3 && x < 598 && y >= 170 && y < 290 &&
      !(x >= 21 && x < 29 && y >= 233 && y < 245)
    const i = (y * width + x) * 4
    assert.equal(raw[i + 3], hidden ? 255 : 0)
    if (hidden) assert.equal(raw.readUInt32BE(i), 0xffffffff)
  }
})
test('无本人行、越界及缺坐标拒绝生成', async () => {
  for (const bad of [[], [{ y1: 10, y2: 20 }], [{ y1: 111, y2: 112.2 }], [{ y1: 110, y2: 600 }]]) {
    await assert.rejects(teacherMask({ ...plan, bands: bad }))
  }
  await assert.rejects(teacherMask({ ...plan, maskLayout: null }))
  await assert.rejects(teacherMask({ ...plan, maskLayout: {
    ...plan.maskLayout, headerArea: { ...plan.maskLayout.headerArea, y2: 190 }
  } }))
})
test('模拟私有桶和 Images 接口，真实 JPEG 合成，拒绝过期授权、错误源、被替换图片及处理失败', async t => {
  const bytes = await sharp({ create: { width, height, channels: 3, background: '#ed1515' } }).jpeg().toBuffer()
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const objectKey = 'archive/region/school/' + sha256.slice(0, 2) + '/' + sha256 + '.jpg'
  const origin = 'https://test.invalid', ticket = randomUUID(), secret = randomUUID()
  let active = true, corrupt = false, marked = false, reads = 0, personal = false
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, origin + '/api/teacher-image/redeem')
    assert.equal(opts.headers.Authorization, 'Bearer ' + secret)
    assert.deepEqual(JSON.parse(opts.body), { ticket })
    if (!active) return new Response(null, { status: 403 })
    return Response.json({ ...plan, sha256, objectKey, byteSize: bytes.length,
      ...(personal ? {pageKind: 'personal', bands: [], maskLayout: null} : {}) })
  })
  const env = {
    TEACHER_ORIGIN: origin, TEACHER_FONT_URL: origin + '/font.ttf', TEACHER_EDGE_SECRET: secret,
    ARCHIVE_BUCKET: { async get(key) {
      assert.equal(key, objectKey)
      reads++
      return { size: bytes.length, arrayBuffer: async () => corrupt ? new ArrayBuffer(0) : bytes }
    }},
    IMAGES: {
      info: async () => ({ width, height, format: 'image/jpeg' }),
      text(label) { assert.ok(label.includes(plan.personName));marked = true;return 'mark' },
      input(stream) {
        const overlays = []
        return {
          draw(input, options) { if (input !== 'mark') overlays.push({ input, options }); return this },
          async output() {
            const src = Buffer.from(await new Response(stream).arrayBuffer())
            assert.equal(overlays.length, personal ? 0 : 1)
            const image = sharp(src)
            if (overlays.length) {
              const png = Buffer.from(await new Response(overlays[0].input).arrayBuffer())
              image.composite([{ input: png }])
            }
            const result = await image.jpeg().toBuffer()
            return { response: () => new Response(result, { headers: { 'Content-Type': 'image/jpeg' } }) }
          }
        }
      }
    }
  }
  const render = (site = origin) => teacherImage(new Request('https://worker.invalid/teacher-image', {
    method: 'POST', body: ticket, headers: { Origin: site, 'Content-Length': '36' }
  }), env)
  assert.equal((await render('https://other.invalid')).status, 403)
  active = false
  assert.equal((await render()).status, 403)
  assert.equal(reads, 0)
  active = true
  const response = await render()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin)
  assert.ok(marked)
  const rgb = await sharp(Buffer.from(await response.arrayBuffer())).raw().toBuffer()
  assert.ok(rgb[(width * 150 + 200) * 3 + 1] < 50)
  assert.ok(rgb[(width * 220 + 200) * 3 + 1] > 240)
  personal = true
  marked = false
  assert.equal((await render()).status, 200)
  assert.equal(marked, true)
  personal = false
  corrupt = true
  assert.equal((await render()).status, 403)
  corrupt = false
  env.IMAGES.text = () => { throw Error('font unavailable') }
  const failed = await render()
  assert.equal(failed.status, 403)
  assert.equal((await failed.arrayBuffer()).byteLength, 0)
})
