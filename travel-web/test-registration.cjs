const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { DatabaseSync } = require('node:sqlite')

async function main() {
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
  const root = mkdtempSync(path.join(tmpdir(), 'travel-registration-'))
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { windowsHide: true,
    env: { ...process.env, TRAVEL_WEB_HOST: '127.0.0.1', TRAVEL_WEB_PORT: String(port), TRAVEL_WEB_DB: path.join(root, 'test.sqlite'),
      TRAVEL_WEB_ADMIN_PASSWORD: 'test-password-8321', TRAVEL_WEB_SESSION_SECRET: 'registration-test-secret',
      TRAVEL_AUTH_CENTER_URL: '', AUTH_CENTER_URL: '', TRAVEL_WEB_PUBLIC_BASE_URL: '', TRAVEL_INTEGRATION_TOKEN: 'test-integration', TRAVEL_SYNC_TOKEN: '' } })
  let output = ''; child.stdout.on('data', d => output += d); child.stderr.on('data', d => output += d)
  let cookie = ''
  const request = async (url, body, auth = true, method) => {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: method || (body ? 'POST' : 'GET'), headers: {
      'Content-Type': 'application/json', ...(auth && cookie ? { Cookie: cookie } : {}),
      ...(url.startsWith('/api/integration') ? { Authorization: 'Bearer test-integration' } : {}),
    }, body: body ? JSON.stringify(body) : undefined })
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    return { status: res.status, ...(await res.json()) }
  }
  try {
    let ready = false
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw Error(output)
      try { await request('/api/health'); ready = true; break } catch { await new Promise(r => setTimeout(r, 100)) }
    }
    assert.ok(ready, output)
    assert.equal((await request('/api/auth/me', null, false)).data, null)
    assert.equal((await request('/api/auth/login', { username: 'admin', password: 'test-password-8321' })).success, true)
    assert.match(cookie, /^travel_session=/) // existing unified portal forwards this cookie to /travel/
    assert.equal((await request('/api/auth/me')).data.username, 'admin')
    const school = (await request('/api/schools', { school_code: 'test-school', school_name: '测试学校' })).data
    assert.ok(school?.id)
    // R-GZ-20261017-03: a public QR must not disclose the authorization-center credential.
    // Seed only this isolated test database, including an unknown future private column,
    // so the public contract is protected by a whitelist rather than one deleted key.
    const seed = new DatabaseSync(path.join(root, 'test.sqlite'))
    try {
      seed.exec('ALTER TABLE schools ADD COLUMN test_private_token TEXT')
      seed.prepare(`UPDATE schools SET auth_source = 'authorization-center', auth_product_key = 'payroll',
        auth_license_key = ?, auth_customer_code = 'test-school', auth_status = 'active',
        auth_expires_at = '2099-12-31', auth_synced_at = '2026-01-01', test_private_token = ? WHERE id = ?`)
        .run('TEST-ONLY-LICENSE-DO-NOT-USE', 'TEST-ONLY-PRIVATE-TOKEN', school.id)
    } finally { seed.close() }
    const publicSchool = await request(`/api/public/schools/${school.qr_slug}`, null, false)
    assert.equal(publicSchool.success, true, publicSchool.error)
    assert.deepEqual(publicSchool.data.school, { id: school.id, school_name: '测试学校' }, 'R-GZ-20261017-03 public school fields')
    const managementSchool = (await request('/api/schools')).data.find(item => item.id === school.id)
    assert.equal(managementSchool.school_code, 'test-school')
    assert.equal(managementSchool.auth_expires_at, '2099-12-31')
    assert.equal(managementSchool.auth_source, 'authorization-center')
    assert.equal(managementSchool.eligible, true)
    assert.ok(managementSchool.qr_url.includes(school.qr_slug))
    for (const field of ['auth_license_key', 'test_private_token']) assert.equal(Object.hasOwn(managementSchool, field), false)
    const payload = { school_id: school.id, applicant_name: '测试教师', lines: [{ travel_date: '2026-09-16', start_place: '学校', end_place: '县城', purpose: '培训', days: 1, transport_fee: 20 }] }
    const created = await request('/api/travel/applications', payload)
    assert.equal(created.success, true, created.error)
    assert.equal(created.data.status, 'registered')
    const id = created.data.id
    for (const action of ['submit', 'approve', 'reject', 'reimbursed', 'archive']) {
      assert.equal((await request(`/api/travel/applications/${id}/${action}`, {})).success, false)
    }
    assert.equal((await request(`/api/travel/applications/${id}`, { ...payload, remark: '登记后可编辑' }, true, 'PUT')).success, true)
    assert.equal((await request(`/api/travel/print-data?ids=${id}`)).data.applications[0].id, id)
    for (const type of ['school-expense', 'school-audit']) assert.equal((await request('/api/travel/print/mark', { ids: [id], type })).success, true)
    assert.equal((await request(`/api/travel/applications/${id}`)).data.status, 'registered')
    assert.ok((await request('/api/integration/applications?school_code=test-school')).data.applications.some(a => a.id === id))
    assert.equal((await request(`/api/integration/applications/${id}/reimbursed`, { school_code: 'test-school' })).success, false)
    // 补助标准明确送 0 = 不发旧版出差补助（补助已拆成伙食补助和市内交通补助，手填包食宿时要能真的归零）；
    // 省略该字段的老调用仍回退到单位默认标准。
    const zeroStandard = await request('/api/travel/applications', { ...payload, lines: [{ ...payload.lines[0], days: 2, allowance_standard: 0, meal_allowance: 0, city_transport_fee: 160 }] })
    const zeroLine = (await request(`/api/travel/applications/${zeroStandard.data.id}`)).data.lines[0]
    assert.equal(zeroLine.allowance_amount, 0)
    assert.equal(zeroLine.meal_allowance, 0)
    assert.equal(zeroLine.line_amount, 180)
    const defaultStandard = await request('/api/travel/applications', payload)
    assert.equal((await request(`/api/travel/applications/${defaultStandard.data.id}`)).data.lines[0].allowance_amount, 40)
    const publicSaved = await request('/api/public/applications', { ...payload, school_slug: school.qr_slug, slug: school.qr_slug }, false)
    assert.equal(publicSaved.success, true, publicSaved.error)
    assert.equal(publicSaved.data.status, 'registered')
    // 扫码登记的会务费须落库、计入合计，并经集成接口交给客户端打印。
    const meetingPayload = { ...payload, lines: [{ ...payload.lines[0], allowance_standard: 0, meeting_fee: 125.50 }] }
    const meetingSaved = await request('/api/public/applications', { ...meetingPayload, school_slug: school.qr_slug, slug: school.qr_slug }, false)
    assert.equal(meetingSaved.success, true, meetingSaved.error)
    const meetingId = meetingSaved.data.id
    const meetingDetail = (await request(`/api/travel/applications/${meetingId}`)).data
    assert.equal(meetingDetail.lines[0].meeting_fee, 125.5)
    assert.equal(meetingDetail.lines[0].line_amount, 145.5)
    assert.equal(meetingDetail.total_amount, 145.5)
    const integrated = (await request('/api/integration/applications?school_code=test-school')).data.applications.find(a => a.id === meetingId)
    assert.equal(integrated.lines[0].meeting_fee, 125.5)
    assert.equal(integrated.total_amount, 145.5)
    const edited = await request(`/api/travel/applications/${meetingId}`, { ...meetingPayload, lines: [{ ...meetingPayload.lines[0], meeting_fee: 30.25 }] }, true, 'PUT')
    assert.equal(edited.success, true, edited.error)
    const printed = (await request(`/api/travel/print-data?ids=${meetingId}`)).data.applications[0]
    assert.equal(printed.lines[0].meeting_fee, 30.25)
    assert.equal(printed.total_amount, 50.25)
    assert.equal((await request(`/api/travel/applications/${id}`)).data.lines[0].meeting_fee, 0)
    // R-GZ-20261017-09: explicit hotel nights survive public/admin saves, relay and print data.
    for (const nights of [0, 1, 2]) {
      const hotelPayload = { ...payload, lines: [{ ...payload.lines[0], days: 3,
        allowance_standard: 0, hotel_nights: nights, hotel_fee: 120 }] }
      const saved = await request('/api/public/applications', { ...hotelPayload, school_slug: school.qr_slug }, false)
      assert.equal(saved.success, true, saved.error)
      assert.equal(saved.data.lines[0].hotel_nights, nights, `R-GZ-20261017-09 public nights ${nights}`)
      assert.equal(saved.data.lines[0].hotel_fee, 120)
      const relayed = (await request('/api/integration/applications?school_code=test-school')).data.applications.find(a => a.id === saved.data.id)
      assert.equal(relayed.lines[0].hotel_nights, nights)
      const nextNights = (nights + 1) % 3
      const updated = await request(`/api/travel/applications/${saved.data.id}`, {
        ...hotelPayload, lines: [{ ...hotelPayload.lines[0], hotel_nights: nextNights }]
      }, true, 'PUT')
      assert.equal(updated.success, true, updated.error)
      const printData = (await request(`/api/travel/print-data?ids=${saved.data.id}`)).data.applications[0]
      assert.equal(printData.lines[0].hotel_nights, nextNights, `R-GZ-20261017-09 edited nights ${nextNights}`)
      assert.equal(printData.lines[0].hotel_fee, 120)
      assert.equal(printData.total_amount, 140)
    }
    for (const missing of [undefined, null, '']) {
      const saved = await request('/api/travel/applications', { ...payload, lines: [{ ...payload.lines[0],
        days: 3, hotel_nights: missing, hotel_fee: 120 }] })
      assert.equal(saved.success, true, saved.error)
      assert.equal(saved.data.lines[0].hotel_nights, 2, 'R-GZ-20261017-09 old callers retain fallback')
    }
    // R-GZ-20261128-40: 畸形请求路径与未编码百分号 Cookie 不崩溃，且日期倒置/0天明确拒绝而非掩盖为1天
    const invertedRes = await request('/api/travel/applications', {
      ...payload,
      lines: [{ ...payload.lines[0], start_date: '2026-09-20', end_date: '2026-09-18', days: 0 }]
    })
    assert.equal(invertedRes.success, false)
    const zeroDaysRes = await request('/api/travel/applications', {
      ...payload,
      lines: [{ ...payload.lines[0], days: 0 }]
    })
    assert.equal(zeroDaysRes.success, false)
    const badCookieRes = await fetch(`http://127.0.0.1:${port}/api/auth/me`, {
      headers: { Cookie: 'bad=%E0%A4%A; ' + cookie }
    })
    assert.equal(badCookieRes.status, 200)
    const badRawUrlStatus = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
        sock.write('GET //[invalid HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
      })
      let resp = ''
      sock.on('data', (chunk) => { resp += chunk.toString('utf8') })
      sock.on('end', () => {
        const m = /^HTTP\/1\.\d (\d{3})/.exec(resp)
        resolve(m ? Number(m[1]) : 0)
      })
      sock.on('error', reject)
    })
    assert.equal(badRawUrlStatus, 400)
    assert.equal((await request('/api/health', null, false)).success, true)
    console.log('差旅登记回归通过：统一入口原生会话契约、登记即打印、停用状态流转、打印留痕、集成读取、扫码登记。')
  } finally {
    child.kill()
    await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve))
    rmSync(root, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
