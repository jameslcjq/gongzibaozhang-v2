// 报账端删除差旅登记（软删除）的回归。
//
// 盯三件事：
//   1. 集成令牌是全局一把，所以删除必须再按 school_code 兜一道，不能靠 id 串号删别校的；
//   2. 删掉之后，网页列表 / 集成拉取 / 详情 / 编辑 / 附件 全都要当它不存在；
//   3. 行还在库里（软删除），重复删只报「已删除」，application_no 不被回收重用。
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const net = require('node:net')

async function main() {
  const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) }) })
  const root = mkdtempSync(path.join(tmpdir(), 'travel-delete-'))
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { windowsHide: true,
    env: { ...process.env, TRAVEL_WEB_HOST: '127.0.0.1', TRAVEL_WEB_PORT: String(port), TRAVEL_WEB_DB: path.join(root, 'test.sqlite'),
      TRAVEL_WEB_ADMIN_PASSWORD: 'test-password-8321', TRAVEL_WEB_SESSION_SECRET: 'delete-test-secret',
      TRAVEL_AUTH_CENTER_URL: '', AUTH_CENTER_URL: '', TRAVEL_WEB_PUBLIC_BASE_URL: '', TRAVEL_INTEGRATION_TOKEN: 'test-integration', TRAVEL_SYNC_TOKEN: '' } })
  let output = ''; child.stdout.on('data', d => output += d); child.stderr.on('data', d => output += d)
  let cookie = ''
  const request = async (url, body, opts = {}) => {
    const { auth = true, method, token = true } = opts
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: method || (body ? 'POST' : 'GET'), headers: {
      'Content-Type': 'application/json', ...(auth && cookie ? { Cookie: cookie } : {}),
      ...(token && url.startsWith('/api/integration') ? { Authorization: 'Bearer test-integration' } : {}),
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
    assert.equal((await request('/api/auth/login', { username: 'admin', password: 'test-password-8321' })).success, true)

    const schoolA = (await request('/api/schools', { school_code: 'school-a', school_name: '甲校' })).data
    const schoolB = (await request('/api/schools', { school_code: 'school-b', school_name: '乙校' })).data
    assert.ok(schoolA?.id && schoolB?.id)

    const line = { travel_date: '2026-09-16', start_place: '学校', end_place: '县城', purpose: '培训', days: 1, transport_fee: 20 }
    const created = (await request('/api/travel/applications', { school_id: schoolA.id, applicant_name: '张三', lines: [line] })).data
    const keep = (await request('/api/travel/applications', { school_id: schoolA.id, applicant_name: '李四', lines: [line] })).data
    assert.ok(created?.id && keep?.id, '两条登记都要建起来')
    const del = `/api/integration/applications/${created.id}`

    // 1. 没令牌不行
    assert.equal((await request(del, null, { method: 'DELETE', token: false })).status, 403)

    // 2. 不带 school_code 不行：范围确认不了就不删
    let res = await request(del, null, { method: 'DELETE' })
    assert.equal(res.success, false, '缺 school_code 必须失败')
    assert.match(res.error, /school_code/)

    // 3. 带别校的 school_code 不行 —— 这是全局集成令牌下最要命的那个口子
    res = await request(`${del}?school_code=school-b`, null, { method: 'DELETE' })
    assert.match(res.error, /不属于本校/)
    assert.equal((await request(`/api/integration/applications?school_code=school-a`)).data.applications.length, 2, '失败的删除不能动数据')

    // 4. 本校删除成功，回报摘要供提示和留痕
    res = await request(`${del}?school_code=school-a`, null, { method: 'DELETE' })
    assert.equal(res.success, true, res.error)
    assert.equal(res.data.id, created.id)
    assert.equal(res.data.applicant_name, '张三')
    assert.ok(res.data.application_no)
    assert.ok(res.data.deleted_at)

    // 5. 删掉之后到处都看不见，但没被删的那条一条不少
    const integration = (await request('/api/integration/applications?school_code=school-a')).data.applications
    assert.deepEqual(integration.map(a => a.id), [keep.id], '集成拉取只剩没删的那条')
    const web = (await request(`/api/travel/applications?school_id=${schoolA.id}`)).data
    assert.deepEqual(web.map(a => a.id), [keep.id], '网页列表也看不到')
    assert.match((await request(`/api/travel/applications/${created.id}`)).error, /不存在/, '详情要 404')
    assert.match(
      (await request(`/api/travel/applications/${created.id}`, { school_id: schoolA.id, applicant_name: '张三', lines: [line] }, { method: 'PUT' })).error,
      /不存在或已删除/, '已删的不能再编辑'
    )
    assert.match(
      (await request('/api/travel/attachments', { application_id: created.id, file_name: 'a.txt', data_url: 'data:text/plain;base64,YQ==' })).error,
      /不存在或已删除/, '已删的不能再传附件'
    )

    // 6. 重复删只报已删除，不炸也不改数据
    assert.match((await request(`${del}?school_code=school-a`, null, { method: 'DELETE' })).error, /不存在或已删除/)

    // 7. 软删除：单号不回收，新建的仍然往后排
    const after = (await request('/api/travel/applications', { school_id: schoolA.id, applicant_name: '王五', lines: [line] })).data
    assert.notEqual(after.application_no, res.data.application_no, '已删登记的单号不能被重新占用')

    console.log('travel delete: ok')
  } finally {
    child.kill()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
}

main().catch(error => { console.error(error); process.exit(1) })
