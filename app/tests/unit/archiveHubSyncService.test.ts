import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/config/developmentIsolation', () => ({
  isIsolatedDevelopment: () => false,
  assertDevelopmentFilePath: () => undefined
}))
vi.mock('../../src/main/config/paths', () => ({
  dataRoot: join(tmpdir(), 'mock-archive-hub-data'),
  archiveOriginalsRoot: join(tmpdir(), 'mock-archive-hub-originals'),
  getUniqueDataOutputPath: (name: string) => join(tmpdir(), name)
}))

import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import {
  ensureArchiveUnit,
  importArchiveBatchFiles,
  recordArchiveOcrRun,
  saveArchivePageYearOverride,
  saveArchiveBatchMetadata
} from '../../src/main/services/archiveService'
import { autoMatchArchivePageRows } from '../../src/main/services/archiveAutoMatchService'
import {
  connectArchiveHubByLicense,
  DEFAULT_ARCHIVE_HUB_BASE_URL,
  getArchiveHubStatus,
  loginArchiveHubUser,
  listArchiveAutomaticSyncTargets,
  matchTeacherToHubPersonUid,
  publishArchivePageToHub,
  recallArchiveBatchFromHub,
  saveArchiveHubConfig,
  type HubRosterItem
} from '../../src/main/services/archiveHubSyncService'

const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8d' +
    'b00000000049454e44ae426082',
  'hex'
)

const FAKE_JPEG_1 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x11), Buffer.from([0xff, 0xd9])])
const FAKE_JPEG_2 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x22), Buffer.from([0xff, 0xd9])])

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('服务中台档案查验图推送与撤回（client/v1 + R2 预签名直传）', () => {
  let root = ''
  let db: Database.Database
  let originalsRoot = ''
  let configPath = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'archive-hub-sync-'))
    originalsRoot = join(root, 'originals')
    configPath = join(root, 'hub-client.json')
    db = new Database(join(root, 'test.sqlite'))
    db.pragma('foreign_keys = ON')
    ensureArchiveSchema(db)
    db.exec(`
      CREATE TABLE "在职工资" (
        "人员编号" TEXT, "姓名" TEXT, "性别" TEXT, "身份证号" TEXT,
        "参加工作年月" TEXT, "工资类别名称" TEXT
      );
      INSERT INTO "在职工资" VALUES
        ('0001', '张明', '男', '321322198801011111', '2010.09', '事业'),
        ('0002', '李雷', '男', '321322199002022222', '2014.09', '事业');
    `)
  })

  afterEach(() => {
    try {
      db.close()
    } catch {
      // ignore
    }
    const unlockAll = (dir: string): void => {
      if (!existsSync(dir)) return
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) unlockAll(full)
        else {
          try {
            chmodSync(full, 0o666)
          } catch {
            // ignore
          }
        }
      }
    }
    unlockAll(root)
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // ignore windows temp cleanup lock
    }
  })

  it('1. 人员映射按身份证哈希 > 脱敏掩码 > 唯一姓名精准匹配，拒绝重名错绑', () => {
    const roster: HubRosterItem[] = [
      { personUid: 'p-1', name: '王芳', inSchool: true, identityMasked: '321***********1111' },
      { personUid: 'p-2', name: '王芳', inSchool: true, identityMasked: '321***********2222' },
      { personUid: 'p-3', name: '张明', inSchool: true, identityMasked: '321***********3333' }
    ]

    expect(
      matchTeacherToHubPersonUid(
        {
          key: 'k1',
          name: '王芳',
          gender: '女',
          category: '在职',
          department: '',
          workStartMonth: '',
          personnelNo: '1',
          identityHash: null,
          identityMask: '321***********2222',
          identityLast4: '2222',
          sourceLabel: '在职',
          earliestMonth: 202401
        },
        roster
      )
    ).toBe('p-2')

    // 重名且无掩码区分时必须返回 null，绝不错绑
    expect(
      matchTeacherToHubPersonUid(
        {
          key: 'k2',
          name: '王芳',
          gender: '女',
          category: '在职',
          department: '',
          workStartMonth: '',
          personnelNo: '2',
          identityHash: null,
          identityMask: '',
          identityLast4: '',
          sourceLabel: '在职',
          earliestMonth: 202401
        },
        roster
      )
    ).toBeNull()
  })

  it.each([0, 1, 2])('2. 首次上传、同图更新、换图及整批撤回（旧页前 %i 次撤回失败）', async (failures) => {
    let attempts = 0
    const oldRequests = new Set<string>()
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2026-12-16 自动采集',
      actor: '财务甲',
      files: [{ fileName: 'p1.png', pageNo: 1, bytes: VALID_PNG }]
    })
    const pageId = imp.items[0].pageId!
    const run = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId,
      engine: 'test-ocr',
      template: 'grid-7col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['1', '0001', '张明', '2010.09', '专技十级', '2024.07', '354'] },
        { kind: 'continuation', cells: ['', '', '', '', '专技九级', '2024.10', '380'] },
        { kind: 'main', cells: ['2', '0002', '李雷', '2014.09', '专技九级', '2024.07', '318'] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-hub-1', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      pageId,
      JSON.stringify({
        runId: run.runId,
        template: 'grid-7col',
        turn: 0,
        angle: 0,
        width: 2000,
        height: 1400,
        xs: [100, 200, 360, 600, 900, 1200, 1500, 1900],
        bands: [
          [320, 420],
          [420, 520],
          [520, 620]
        ],
        headings: ['序号', '人员编号', '姓名', '工作时间', '岗位等级', '起薪时间', '月增资额'],
        warnings: ['', '', ''],
        suspectedVoidIndices: []
      })
    )
    autoMatchArchivePageRows(db, unit.unitId, pageId, unit.unitKey, '财务甲')
    saveArchiveBatchMetadata(
      db,
      unit.unitId,
      {
        batchId: '2026-12-16 自动采集',
        archiveYear: 2024,
        changeType: 'salary_standard',
        title: '2024年调整工资标准'
      },
      '财务甲'
    )

    const calls: Array<{ method: string; url: string; body?: unknown }> = []
    let pageSeq = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ method, url, body: parsedBody })

      if (url.startsWith('https://r2-presigned.example.invalid/')) {
        return new Response(null, { status: 200 })
      }
      if (url.endsWith('/api/client/v1/bootstrap')) {
        return jsonRes({
          ok: true,
          data: {
            school: { schoolUid: 'sch-01', name: '塘沟高级中学', financeCode: '618200' },
            account:
              (init?.headers as Record<string, string>)?.Authorization === 'Bearer usr-tok-1'
                ? { accountUid: 'acc-1', loginName: 'fin01', displayName: '财务甲', roles: ['school_finance'] }
                : null,
            capabilities: {
              archiveImages: { platformEnabled: true, schoolEnabled: true, teacherSelfViewEnabled: true, maxBytes: 1_048_576 }
            }
          }
        })
      }
      if (url.endsWith('/api/client/v1/auth/login')) {
        return jsonRes({
          ok: true,
          data: {
            token: 'usr-tok-1',
            tokenType: 'Bearer',
            expiresAt: Date.now() + 3_600_000,
            account: { accountUid: 'acc-1', loginName: 'fin01', displayName: '财务甲', roles: ['school_finance'] }
          }
        })
      }
      if (url.includes('/hr/roster')) {
        return jsonRes({
          ok: true,
          data: {
            total: 2,
            items: [
              { personUid: 'per-zm', name: '张明', inSchool: true, identityMasked: '321***********1111' },
              { personUid: 'per-ll', name: '李雷', inSchool: true, identityMasked: '321***********2222' }
            ]
          }
        })
      }
      if (url.endsWith('/archive-images/upload-url')) {
        return jsonRes({
          ok: true,
          data: {
            alreadyExists: false,
            objectKey: `archive/reg1/sch-01/aa/${parsedBody.cloudSha256}.jpg`,
            existingPageUid: null,
            upload: {
              method: 'PUT',
              url: `https://r2-presigned.example.invalid/${parsedBody.cloudSha256}.jpg`,
              headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(parsedBody.contentLength) },
              expiresAt: Date.now() + 300_000
            }
          }
        })
      }
      if (url.endsWith('/archive-images/pages') && method === 'POST') {
        pageSeq += 1
        return jsonRes(
          {
            ok: true,
            data: { page: { pageUid: `apg-remote-${pageSeq}`, objectKey: `archive/reg1/sch-01/aa/p${pageSeq}.jpg` } }
          },
          201
        )
      }
      if (url.includes('/archive-images/pages/') && method === 'PATCH') {
        return jsonRes({ ok: true, data: { page: { pageUid: 'apg-remote-1' } } })
      }
      if (url.endsWith('/revoke') && method === 'POST') {
        if (url.endsWith('/apg-remote-1/revoke')) {
          oldRequests.add(JSON.stringify([new Headers(init?.headers).get('X-Idempotency-Key'), parsedBody]))
        }
        if (url.endsWith('/apg-remote-1/revoke') && ++attempts <= failures) {
          return jsonRes({ ok: false, error: { code: 'unavailable', message: '服务繁忙' } }, 503)
        }
        return jsonRes({ ok: true, data: { page: { status: 'revoked' }, r2Deleted: true } })
      }
      return jsonRes({ ok: false, error: { code: 'unexpected', message: `${method} ${url}` } }, 404)
    }

    const opts = { configPath, fetchImpl: mockFetch, clientVersion: '2.6.80' }

    const initialStatus = await getArchiveHubStatus({ ...opts, probeRemote: false })
    expect(initialStatus.configured).toBe(false)
    expect(initialStatus.baseUrl).toBe(DEFAULT_ARCHIVE_HUB_BASE_URL)
    expect(DEFAULT_ARCHIVE_HUB_BASE_URL).toBe('https://jyj.yunbg.vip')

    const cfg = await saveArchiveHubConfig(
      { baseUrl: 'https://hub.example.invalid', instanceUid: 'inst-01', instanceToken: 'inst-tok-1' },
      opts
    )
    expect(cfg.configured).toBe(true)
    expect(cfg.schoolName).toBe('塘沟高级中学')
    expect(cfg.schoolEnabled).toBe(true)

    const logged = await loginArchiveHubUser({ loginName: 'fin01', password: 'secret' }, opts)
    expect(logged.loggedIn).toBe(true)
    expect(logged.userDisplayName).toBe('财务甲')

    const firstTarget=listArchiveAutomaticSyncTargets(db,unit.unitId,unit.unitKey)[0]
    expect(firstTarget?.pageId).toBe(pageId)
    // 1) 首次发布：上传 JPEG 至 R2 并登记，张明的主行+续行合并为 2 段 bands，坐标等比缩放到 1000×700
    const res1 = await publishArchivePageToHub(
      db,
      unit.unitId,
      unit.unitKey,
      { batchId: '2026-12-16 自动采集', pageId, jpegBase64: FAKE_JPEG_1.toString('base64'), width: 1000, height: 700, expectedRevision:firstTarget.revision },
      '财务甲',
      opts
    )
    expect(res1.action).toBe('created')
    expect(res1.uploadedImage).toBe(true)
    expect(res1.mappedRowCount).toBe(2)
    expect(res1.remotePageUid).toBe('apg-remote-1')
    expect(listArchiveAutomaticSyncTargets(db,unit.unitId,unit.unitKey)).toEqual([])

    const registerCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/archive-images/pages'))!
    const regBody = registerCall.body as Record<string, unknown>
    expect(regBody.title).toBe('2024年调整工资标准')
    expect(regBody.effectiveDate).toBe('2024-07')
    expect(regBody.maskLayout).toEqual({
      headerArea: { x1: 50, y1: 0, x2: 950, y2: 160 },
      tableArea: { x1: 50, y1: 160, x2: 950, y2: 310 }
    })
    const regRows = regBody.rows as Array<{ personUid: string; bands: unknown[] }>
    expect(regRows.find((r) => r.personUid === 'per-zm')?.bands).toHaveLength(2)
    expect(regRows.find((r) => r.personUid === 'per-ll')?.bands).toHaveLength(1)

    // 2) 人工整页归属变更：同图再次发布走 PATCH，真实起薪日期不变。
    saveArchivePageYearOverride(db, unit.unitId, { pageId, archiveYear: 2023 }, '财务甲')
    const changedTarget=listArchiveAutomaticSyncTargets(db,unit.unitId,unit.unitKey)[0]
    expect(changedTarget.revision).not.toBe(firstTarget.revision)
    await expect(publishArchivePageToHub(db,unit.unitId,unit.unitKey,{batchId:'2026-12-16 自动采集',pageId,jpegBase64:FAKE_JPEG_1.toString('base64'),width:1000,height:700,expectedRevision:firstTarget.revision},'财务甲',opts)).rejects.toThrow('档案已修改')
    const res2 = await publishArchivePageToHub(
      db,
      unit.unitId,
      unit.unitKey,
      { batchId: '2026-12-16 自动采集', pageId, jpegBase64: FAKE_JPEG_1.toString('base64'), width: 1000, height: 700, expectedRevision:changedTarget.revision },
      '财务甲',
      opts
    )
    expect(res2.action).toBe('updated')
    expect(res2.uploadedImage).toBe(false)
    expect(listArchiveAutomaticSyncTargets(db,unit.unitId,unit.unitKey)).toEqual([])
    expect(calls.some((c) => c.method === 'PATCH' && c.url.endsWith('/archive-images/pages/apg-remote-1'))).toBe(true)
    const patch = calls.find((c) => c.method === 'PATCH' && c.url.endsWith('/archive-images/pages/apg-remote-1'))!
    expect(patch.body).toMatchObject({ title: '归属2023年 · 2024年调整工资标准', effectiveDate: '2024-07' })


    // 3) 图片内容变动（如重转重识）：上传新图登记 apg-remote-2 并自动撤回旧页 apg-remote-1
    const change = publishArchivePageToHub(
      db,
      unit.unitId,
      unit.unitKey,
      { batchId: '2026-12-16 自动采集', pageId, jpegBase64: FAKE_JPEG_2.toString('base64'), width: 1000, height: 700 },
      '财务甲',
      opts
    )
    if (failures) {
      await expect(change).rejects.toThrow('旧页撤回未完成')
    } else {
      expect(await change).toMatchObject({ action: 'created', remotePageUid: 'apg-remote-2' })
    }
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/archive-images/pages/apg-remote-1/revoke'))).toBe(true)

    // 4) 撤回整批：自动撤回最新页 apg-remote-2
    const recalled = await recallArchiveBatchFromHub(db, unit.unitId, '2026-12-16 自动采集', '财务甲', '核对撤回', opts)
    expect(recalled.revokedCount).toBe(failures === 1 ? 2 : 1)
    expect(recalled.failedCount).toBe(failures === 2 ? 1 : 0)
    const retry = await recallArchiveBatchFromHub(db, unit.unitId, '2026-12-16 自动采集', '财务甲', '核对撤回', opts)
    expect(retry).toMatchObject({ revokedCount: failures === 2 ? 1 : 0, failedCount: 0 })
    expect(attempts).toBe(failures + 1)
    expect(oldRequests.size).toBe(1)
    expect(calls.filter(c => c.url.endsWith('/apg-remote-2/revoke'))).toHaveLength(1)
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/archive-images/pages/apg-remote-2/revoke'))).toBe(true)
  })

  it('3. 通过 6 位财政编码 + 本机软件授权码零配置自动直连服务中台', async () => {
    const receivedBodies: unknown[] = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === `${DEFAULT_ARCHIVE_HUB_BASE_URL}/api/client/v1/auth/license-session`) {
        receivedBodies.push(JSON.parse(String(init?.body ?? '{}')))
        return jsonRes({
          ok: true,
          data: {
            instanceUid: 'ci-auto-1',
            token: 'ptk_auto_session_token',
            tokenType: 'Bearer',
            expiresAt: Date.now() + 3_600_000,
            school: { schoolUid: 'school-24', name: '沭阳塘沟高级中学', financeCode: '019124' },
            account: { accountUid: 'acc-cw', loginName: '019124cw', displayName: '沭阳塘沟高级中学财务', roles: ['school_finance'] },
            capabilities: {
              archiveImages: { platformEnabled: true, schoolEnabled: true, teacherSelfViewEnabled: true, maxBytes: 1_048_576 }
            }
          }
        })
      }
      return jsonRes({ ok: false, error: { code: 'not_found', message: url } }, 404)
    }

    const st = await connectArchiveHubByLicense(undefined, {
      configPath: join(root, 'hub-license-only.json'),
      fetchImpl: mockFetch,
      clientVersion: '2.6.81',
      licenseProvider: async () => ({
        financeCode: '019124',
        licenseKey: 'LIC-TEST-019124',
        deviceId: 'dev-hw-001',
        deviceName: 'FIN-PC-01',
        hardware: 'hw-fp-001'
      })
    })
    expect(st.loggedIn).toBe(true)
    expect(st.schoolUid).toBe('school-24')
    expect(st.financeCode).toBe('019124')
    expect(st.schoolEnabled).toBe(true)
    expect(receivedBodies).toHaveLength(1)
    expect((receivedBodies[0] as Record<string, unknown>).financeCode).toBe('019124')
    expect((receivedBodies[0] as Record<string, unknown>).licenseKey).toBe('LIC-TEST-019124')
  })

  it('4. 服务中台人事花名册为 0 人时，自动改传 personName + identityNumber（迁移 048）完成 R2 上传与登记', async () => {
    const unit = ensureArchiveUnit(db, 'TEST-SCHOOL-01')
    const imp = importArchiveBatchFiles(db, originalsRoot, {
      unitId: unit.unitId,
      batchId: '2024-空人事库直推',
      actor: '财务甲',
      files: [{ fileName: 'p1.png', pageNo: 1, bytes: VALID_PNG }]
    })
    const pageId = imp.items[0].pageId!
    const run = recordArchiveOcrRun(db, {
      unitId: unit.unitId,
      pageId,
      engine: 'test-ocr',
      template: 'grid-7col',
      rotation: 0,
      actor: '财务甲',
      rows: [
        { kind: 'main', cells: ['1', '0001', '张明', '2010.09', '专技十级', '2024.07', '354'] },
        { kind: 'continuation', cells: ['', '', '', '', '专技九级', '2024.10', '380'] }
      ]
    })
    db.prepare(
      `INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, attempts, created_by)
       VALUES(?, 'ocr-job-hub-048', 'ocr', 'succeeded', ?, 'test-ocr', ?, 1, '财务甲')`
    ).run(
      unit.unitId,
      pageId,
      JSON.stringify({
        runId: run.runId,
        template: 'grid-7col',
        turn: 0,
        angle: 0,
        width: 1000,
        height: 700,
        xs: [50, 120, 220, 340, 500, 680, 820, 950],
        bands: [
          [160, 210],
          [210, 260]
        ],
        headings: ['序号', '人员编号', '姓名', '工作时间', '岗位等级', '起薪时间', '月增资额'],
        warnings: ['', ''],
        suspectedVoidIndices: []
      })
    )
    autoMatchArchivePageRows(db, unit.unitId, pageId, unit.unitKey, '财务甲')

    let registeredBody: Record<string, unknown> | null = null
    let r2PutCalled = false
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      if (url.startsWith('https://r2-presigned.example.invalid/')) {
        r2PutCalled = true
        return new Response(null, { status: 200 })
      }
      if (url.endsWith('/api/client/v1/auth/license-session')) {
        return jsonRes({
          ok: true,
          data: {
            instanceUid: 'ci-auto-048',
            token: 'ptk_048',
            tokenType: 'Bearer',
            expiresAt: Date.now() + 3_600_000,
            school: { schoolUid: 'school-24', name: '沭阳塘沟高级中学', financeCode: '019124' },
            account: { accountUid: 'acc-cw', loginName: '019124cw', displayName: '财务', roles: ['school_finance'] },
            capabilities: {
              archiveImages: {
                platformEnabled: true,
                schoolEnabled: true,
                teacherSelfViewEnabled: true,
                supportsIdentityBinding: true,
                maxBytes: 1_048_576
              }
            }
          }
        })
      }
      if (url.includes('/hr/roster')) {
        // 模拟中台人事花名册 0 人
        return jsonRes({ ok: true, data: { total: 0, items: [] } })
      }
      if (url.endsWith('/archive-images/upload-url')) {
        return jsonRes({
          ok: true,
          data: {
            alreadyExists: false,
            objectKey: `archive/reg1/school-24/aa/${parsedBody.cloudSha256}.jpg`,
            existingPageUid: null,
            upload: {
              method: 'PUT',
              url: `https://r2-presigned.example.invalid/${parsedBody.cloudSha256}.jpg`,
              headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(parsedBody.contentLength) },
              expiresAt: Date.now() + 300_000
            }
          }
        })
      }
      if (url.endsWith('/archive-images/pages') && method === 'POST') {
        registeredBody = parsedBody as Record<string, unknown>
        return jsonRes({ ok: true, data: { page: { pageUid: 'apg-048-1', objectKey: 'archive/reg1/school-24/aa/p1.jpg' } } }, 201)
      }
      return jsonRes({ ok: false, error: { code: 'unexpected', message: `${method} ${url}` } }, 404)
    }

    const res = await publishArchivePageToHub(
      db,
      unit.unitId,
      unit.unitKey,
      { batchId: '2024-空人事库直推', pageId, jpegBase64: FAKE_JPEG_1.toString('base64'), width: 1000, height: 700 },
      '财务甲',
      {
        configPath: join(root, 'hub-048.json'),
        fetchImpl: mockFetch,
        clientVersion: '2.6.82',
        licenseProvider: async () => ({
          financeCode: '019124',
          licenseKey: 'LIC-019124',
          deviceId: 'dev-048',
          deviceName: 'PC-048',
          hardware: 'hw-048'
        })
      }
    )

    expect(r2PutCalled).toBe(true)
    expect(res.action).toBe('created')
    expect(res.uploadedImage).toBe(true)
    expect(res.mappedRowCount).toBe(1)
    expect(res.unmappedNames).toEqual([])
    expect(registeredBody).not.toBeNull()
    const rows = (registeredBody as unknown as { rows: Array<Record<string, unknown>> }).rows
    expect(rows).toHaveLength(1)
    expect(rows[0].personUid).toBeUndefined()
    expect(rows[0].personName).toBe('张明')
    expect(rows[0].identityNumber).toBe('321322198801011111')
    expect(rows[0].bands).toHaveLength(2)
  })
})
