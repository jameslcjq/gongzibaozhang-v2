import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import { runAutomaticArchiveBackup } from '../../src/main/services/archiveAutomaticBackup'
import { guardArchiveRestore } from '../../src/main/services/archiveRestoreGuard'
import {
  ARCHIVE_CACHE_DIR_NAME,
  ARCHIVE_MAX_ORIGINAL_BYTES,
  ARCHIVE_STAGING_DIR_NAME,
  auditArchiveOriginals,
  readArchiveOriginal,
  storeAndRegisterArchiveOriginal,
  storeArchiveOriginal,
  validateArchiveStorageRoot
} from '../../src/main/services/archiveStorage'
import {
  createArchiveOfflineBackup,
  inspectArchiveOfflineBackup,
  restoreArchiveOfflineBackup
} from '../../src/main/services/archiveBackup'

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

// 最小合法 JPEG / PNG 魔数字节（供离线测试，不含任何真实扫描件）。
const SAMPLE_JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF-SYNTHETIC-A')])
const SAMPLE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('PNG-SYNTHETIC-B')
])
const SAMPLE_JPG_V2 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF-SYNTHETIC-C')])

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'archive-storage-backup-'))
})

afterEach(() => {
  // 清理只读原件文件前恢复写权限
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // ignore
  }
})

function initPayrollAndArchiveDb(dbPath: string, payrollMarker = 'payroll-v1') {
  const db = new Sqlite(dbPath)
  db.pragma('foreign_keys = ON')
  db.exec(`CREATE TABLE payroll_salary_check(id INTEGER PRIMARY KEY, label TEXT NOT NULL, amount INTEGER NOT NULL);
    INSERT INTO payroll_salary_check VALUES(1, '${payrollMarker}', 10000);`)
  ensureArchiveSchema(db)
  return db
}

function seedUnitAndHistory(db: import('better-sqlite3').Database, originalsRoot: string, unitId = 'u_school_a', unitKey = 'SCHOOL_A', schoolUid = 'hub_school_a') {
  db.prepare('INSERT INTO archive_units(unit_id, unit_key, school_uid) VALUES(?, ?, ?)').run(unitId, unitKey, schoolUid)
  db.prepare('INSERT INTO archive_people(unit_id, person_id, archive_no, person_uid) VALUES(?, ?, ?, ?)').run(
    unitId,
    'p_001',
    '0001',
    'hub_person_001'
  )
  db.prepare(
    'INSERT INTO archive_positions(unit_id, position_id, person_id, historical_name, personnel_no, first_month, last_month) VALUES(?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'pos_001', 'p_001', '模拟教师甲', '0001', 202401, null)

  const f1 = storeAndRegisterArchiveOriginal(db, originalsRoot, unitId, SAMPLE_JPG)
  const f2 = storeAndRegisterArchiveOriginal(db, originalsRoot, unitId, SAMPLE_PNG)

  db.prepare('INSERT INTO archive_pages(unit_id, page_id, file_id, batch_id, page_no) VALUES(?, ?, ?, ?, ?)').run(
    unitId,
    'page_1',
    f1.fileId,
    'batch_2026',
    1
  )
  db.prepare('INSERT INTO archive_pages(unit_id, page_id, file_id, batch_id, page_no) VALUES(?, ?, ?, ?, ?)').run(
    unitId,
    'page_2',
    f2.fileId,
    'batch_2026',
    2
  )
  db.prepare('INSERT INTO archive_runs(unit_id, page_id, run_id, engine, template, rotation) VALUES(?, ?, ?, ?, ?, ?)').run(
    unitId,
    'page_1',
    'run_1',
    'm5',
    '24',
    0
  )
  db.prepare('INSERT INTO archive_rows(unit_id, page_id, row_id, run_id, kind, raw_json) VALUES(?, ?, ?, ?, ?, ?)').run(
    unitId,
    'page_1',
    'row_1',
    'run_1',
    'main',
    '["0001","模拟教师甲","3500"]'
  )
  // 多版本复核 + 撤销旧绑定 + 新有效绑定，验证历史链完整备份与回灌。
  db.prepare(
    'INSERT INTO archive_revisions(unit_id, page_id, row_id, revision, run_id, reviewed_json, reviewer, reviewed_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'page_1', 'row_1', 1, 'run_1', '["0001","模拟教师甲","3500"]', 'reviewer_a', '2026-12-10T01:00:00Z')
  db.prepare(
    'INSERT INTO archive_bindings(unit_id, binding_id, page_id, row_id, revision, person_id, confirmed_by, confirmed_at, revoked_at, reason) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'bind_1', 'page_1', 'row_1', 1, 'p_001', 'reviewer_a', '2026-12-10T01:05:00Z', '2026-12-11T01:00:00Z', '金额更正')
  db.prepare(
    'INSERT INTO archive_revisions(unit_id, page_id, row_id, revision, run_id, reviewed_json, reviewer, reviewed_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'page_1', 'row_1', 2, 'run_1', '["0001","模拟教师甲","3600"]', 'reviewer_b', '2026-12-11T01:05:00Z')
  db.prepare(
    'INSERT INTO archive_bindings(unit_id, binding_id, page_id, row_id, revision, person_id, confirmed_by, confirmed_at, revoked_at, reason) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'bind_2', 'page_1', 'row_1', 2, 'p_001', 'reviewer_b', '2026-12-11T01:10:00Z', null, null)

  // 新增 6 张表完整数据链：身份撤销与重绑、资格/聘任分开记录+中台事件预留、任务幂等、设备位置、不可变审计与派生对照索引。
  const idHash = 'a'.repeat(64)
  db.prepare(
    'INSERT INTO archive_identities(unit_id, identity_id, person_id, source, identity_hash, identity_mask, valid_from, valid_to, confirmed_by, confirmed_at, revoked_at, revoke_reason) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'id_1', 'p_001', 'payroll_id_card', idHash, '321***********1234', 202401, null, 'reviewer_a', '2026-12-10T01:00:00Z', '2026-12-11T01:00:00Z', '核对更正')
  db.prepare(
    'INSERT INTO archive_identities(unit_id, identity_id, person_id, source, identity_hash, identity_mask, valid_from, valid_to, confirmed_by, confirmed_at, revoked_at, revoke_reason) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'id_2', 'p_001', 'payroll_id_card', idHash, '321***********1234', 202401, null, 'reviewer_b', '2026-12-11T01:05:00Z', null, null)
  db.prepare(
    'INSERT INTO archive_events(unit_id, event_id, person_id, event_kind, approval_date, benefit_month, pay_month, backpay_end_month, amount_cents, raw_amount_text, basis_ref, binding_id, recorded_by, recorded_at, revoked_at, revoke_reason, hub_event_uid, hub_event_version, hub_ack_status) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'evt_qual', 'p_001', 'qualification', '2026-06-15', null, null, null, null, '', '职称证书-2026', null, 'hr_a', '2026-12-10T02:00:00Z', null, null, null, null, null)
  db.prepare(
    'INSERT INTO archive_events(unit_id, event_id, person_id, event_kind, approval_date, benefit_month, pay_month, backpay_end_month, amount_cents, raw_amount_text, basis_ref, binding_id, recorded_by, recorded_at, revoked_at, revoke_reason, hub_event_uid, hub_event_version, hub_ack_status) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'evt_appt', 'p_001', 'appointment', '2026-09-01', 202610, 202611, 202611, 360000, '3600.00', '聘任文号-2026', 'bind_2', 'finance_a', '2026-12-11T02:00:00Z', null, null, 'hub_evt_001', 1, 'handled')
  db.prepare(
    'INSERT INTO archive_jobs(unit_id, job_id, job_kind, status, target_ref, engine_version, payload_json, error_message, attempts, idempotency_key, last_seq, created_by) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'job_1', 'ocr', 'succeeded', 'page_1', 'm5-v1', '{"page":"page_1"}', null, 1, 'idem-job-1', 12, 'reviewer_a')
  db.prepare(
    'INSERT INTO archive_file_locations(unit_id, file_id, device_id, availability, ext, note) VALUES(?, ?, ?, ?, ?, ?)'
  ).run(unitId, f1.fileId, 'archive-pc-1', 'available', 'jpg', '已核验')
  db.prepare(
    'INSERT INTO archive_activity(unit_id, activity_id, action, actor, target_type, target_id, basis_ref, detail_json) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 'act_1', 'confirm_binding', 'reviewer_b', 'binding', 'bind_2', '聘任文号-2026', '{"revision":2}')
  db.prepare(
    'INSERT INTO archive_match_index(unit_id, period, person_id, category, batch_code, event_id, history_source, match_status, diff_summary_json) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(unitId, 202611, 'p_001', '在职', '001', 'evt_appt', 'local', 'matched', '{"deltaCents":0}')

  return { f1, f2 }
}

describe('受控原件存储、完整性校验与孤件盘点', () => {
  it('拒绝网络路径、云同步目录、越界路径以及与工资业务目录重叠', () => {
    const dataRoot = join(root, 'gzbzdata')
    mkdirSync(dataRoot, { recursive: true })
    expect(() => validateArchiveStorageRoot('\\\\server\\share\\archive')).toThrow('网络共享路径')
    expect(() => validateArchiveStorageRoot(join(root, 'OneDrive', 'archive'))).toThrow('云同步')
    expect(() => validateArchiveStorageRoot(`${root}\\..\\escape`)).toThrow('相对上级跳转')
    expect(() => validateArchiveStorageRoot(join(dataRoot, 'archive'), [dataRoot])).toThrow('重叠')
    expect(() => validateArchiveStorageRoot(join(root, 'archive'), [dataRoot])).not.toThrow()
  })

  it('仅接受合法 JPEG/PNG 原件，按单位+哈希去重，外键失败时撤销刚落盘文件', () => {
    const originalsRoot = join(root, 'originals')
    const db = initPayrollAndArchiveDb(join(root, 'salary.sqlite'))
    try {
      db.prepare('INSERT INTO archive_units(unit_id, unit_key) VALUES(?, ?)').run('u1', 'SCHOOL_1')
      db.prepare('INSERT INTO archive_units(unit_id, unit_key) VALUES(?, ?)').run('u2', 'SCHOOL_2')

      expect(() => storeArchiveOriginal(originalsRoot, 'u1', Buffer.alloc(0))).toThrow('为空')
      expect(() => storeArchiveOriginal(originalsRoot, 'u1', Buffer.from('not-an-image'))).toThrow('JPEG 或 PNG')
      expect(() =>
        storeArchiveOriginal(originalsRoot, 'u1', Buffer.alloc(ARCHIVE_MAX_ORIGINAL_BYTES + 1, 0xff))
      ).toThrow('超过上限')

      const first = storeAndRegisterArchiveOriginal(db, originalsRoot, 'u1', SAMPLE_JPG)
      const second = storeAndRegisterArchiveOriginal(db, originalsRoot, 'u1', SAMPLE_JPG)
      expect(first.deduplicated).toBe(false)
      expect(first.alreadyRegistered).toBe(false)
      expect(second.deduplicated).toBe(true)
      expect(second.alreadyRegistered).toBe(true)
      expect(second.fileId).toBe(first.fileId)

      // 不同单位保存同字节原件各自独立隔离
      const otherUnit = storeAndRegisterArchiveOriginal(db, originalsRoot, 'u2', SAMPLE_JPG)
      expect(otherUnit.deduplicated).toBe(false)
      expect(otherUnit.relativePath).not.toBe(first.relativePath)

      // 单位不存在触发外键失败，撤销刚写入的新文件
      expect(() => storeAndRegisterArchiveOriginal(db, originalsRoot, 'missing_unit', SAMPLE_PNG)).toThrow()
      const audit = auditArchiveOriginals(db, originalsRoot)
      expect(audit.healthy).toBe(true)
      expect(audit.verifiedCount).toBe(2)

      // 正常读取并实时校验哈希
      const readBack = readArchiveOriginal(originalsRoot, 'u1', first.sha256, first.byteLength)
      expect(readBack.bytes.equals(SAMPLE_JPG)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('精确盘点中断残留 staging、孤件、缺件与损坏文件，且绝不自动删除磁盘文件', () => {
    const originalsRoot = join(root, 'originals')
    const db = initPayrollAndArchiveDb(join(root, 'salary.sqlite'))
    try {
      db.prepare('INSERT INTO archive_units(unit_id, unit_key) VALUES(?, ?)').run('u1', 'SCHOOL_1')
      const f1 = storeAndRegisterArchiveOriginal(db, originalsRoot, 'u1', SAMPLE_JPG)
      const f2 = storeAndRegisterArchiveOriginal(db, originalsRoot, 'u1', SAMPLE_PNG)

      // 写入允许忽略的预览缓存、异常中断残留 staging、以及未登记孤件
      mkdirSync(join(originalsRoot, ARCHIVE_CACHE_DIR_NAME), { recursive: true })
      writeFileSync(join(originalsRoot, ARCHIVE_CACHE_DIR_NAME, 'preview.png'), SAMPLE_PNG)
      mkdirSync(join(originalsRoot, ARCHIVE_STAGING_DIR_NAME), { recursive: true })
      const stagingFile = join(originalsRoot, ARCHIVE_STAGING_DIR_NAME, 'interrupted.tmp')
      writeFileSync(stagingFile, 'partial')
      const orphanFile = join(originalsRoot, 'u1', 'orphan.jpg')
      writeFileSync(orphanFile, SAMPLE_JPG_V2)

      // 篡改 f1，删除 f2
      chmodSync(f1.absolutePath, 0o666)
      writeFileSync(f1.absolutePath, Buffer.concat([SAMPLE_JPG.subarray(0, SAMPLE_JPG.length - 1), Buffer.from('X')]))
      chmodSync(f2.absolutePath, 0o666)
      rmSync(f2.absolutePath)

      const report = auditArchiveOriginals(db, originalsRoot)
      expect(report.healthy).toBe(false)
      expect(report.missing).toHaveLength(1)
      expect(report.missing[0].fileId).toBe(f2.fileId)
      expect(report.corrupted).toHaveLength(1)
      expect(report.corrupted[0].fileId).toBe(f1.fileId)
      expect(report.orphans.map((o) => o.relativePath)).toContain('u1/orphan.jpg')
      expect(report.stagingLeftovers).toContain(`${ARCHIVE_STAGING_DIR_NAME}/interrupted.tmp`)
      // 绝不静默删文件
      expect(existsSync(orphanFile)).toBe(true)
      expect(existsSync(stagingFile)).toBe(true)
    } finally {
      db.close()
    }
  })
})

describe('独立离线档案备份、空目录恢复演练与双向恢复闭环', () => {
  it('生成离线包不含工资表与绝对路径，并在空目录换机恢复时不回滚目标工资数据', async () => {
    const srcOriginals = join(root, 'src-originals')
    const srcDbPath = join(root, 'src-salary.sqlite')
    const srcDb = initPayrollAndArchiveDb(srcDbPath, 'src-payroll-old')
    try {
      seedUnitAndHistory(srcDb, srcOriginals)
    } finally {
      srcDb.close()
    }

    const backupFile = join(root, 'offline', 'school-a.ljarchive')
    const created = await createArchiveOfflineBackup({
      sourceDbPath: srcDbPath,
      originalsRoot: srcOriginals,
      outputFilePath: backupFile,
      instanceId: 'main'
    })
    expect(created.manifest.originals).toHaveLength(2)
    expect(created.manifest.units).toHaveLength(1)
    expect(JSON.stringify(created.manifest)).not.toContain(root)

    // 解包核查：不含任何工资表，只含清单、索引库和 2 张原件
    const zip = await JSZip.loadAsync(readFileSync(backupFile))
    const entryNames = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
    expect(entryNames).toHaveLength(4)
    expect(entryNames).toContain('manifest.json')
    expect(entryNames).toContain('archive-index.sqlite')

    // 换机空目录恢复：目标库已有更新的工资表数据，恢复档案不得覆盖工资表
    const dstOriginals = join(root, 'dst-originals')
    const dstDbPath = join(root, 'dst-salary.sqlite')
    const dstInit = initPayrollAndArchiveDb(dstDbPath, 'dst-payroll-latest')
    dstInit.close()

    const restored = await restoreArchiveOfflineBackup({
      backupFilePath: backupFile,
      targetDbPath: dstDbPath,
      targetOriginalsRoot: dstOriginals,
      mode: 'fresh-directory',
      expectedInstanceId: 'main',
      expectedUnitKeys: ['SCHOOL_A'],
      expectedSchoolUids: ['hub_school_a']
    })
    expect(restored.restoredOriginals).toBe(2)

    const verifyDb = new Sqlite(dstDbPath)
    try {
      // 目标库工资数据完好无损
      expect(verifyDb.prepare('SELECT label, amount FROM payroll_salary_check WHERE id = 1').get()).toEqual({
        label: 'dst-payroll-latest',
        amount: 10000
      })
      // 多版复核与已撤销绑定完整还原
      expect(verifyDb.prepare('SELECT count(*) n FROM archive_revisions').get()).toEqual({ n: 2 })
      expect(verifyDb.prepare('SELECT reason FROM archive_bindings WHERE revoked_at IS NOT NULL').get()).toEqual({
        reason: '金额更正'
      })
      // 恢复后不可变保护触发器已重新装回（含新增 6 表的撤销与审计约束）
      expect(() => verifyDb.exec("DELETE FROM archive_rows WHERE row_id = 'row_1'")).toThrow('immutable')
      expect(() => verifyDb.exec("DELETE FROM archive_activity WHERE activity_id = 'act_1'")).toThrow('immutable')
      expect(() => verifyDb.exec("UPDATE archive_activity SET action = 'hacked' WHERE activity_id = 'act_1'")).toThrow('immutable')
      expect(() => verifyDb.exec("DELETE FROM archive_identities WHERE identity_id = 'id_2'")).toThrow('immutable')
      expect(() => verifyDb.exec("UPDATE archive_identities SET identity_mask = 'x' WHERE identity_id = 'id_2'")).toThrow('revoke only')
      expect(() => verifyDb.exec("DELETE FROM archive_events WHERE event_id = 'evt_appt'")).toThrow('immutable')
      expect(() => verifyDb.exec("UPDATE archive_events SET amount_cents = 1 WHERE event_id = 'evt_appt'")).toThrow('revoke or hub ack only')
      // 允许更新中台事件回执状态，禁止对无 hub_event_uid 的本地事件改写 hub_ack_status
      expect(() => verifyDb.exec("UPDATE archive_events SET hub_ack_status = 'needs_review' WHERE event_id = 'evt_appt'")).not.toThrow()
      expect(() => verifyDb.exec("UPDATE archive_events SET hub_ack_status = 'handled' WHERE event_id = 'evt_qual'")).toThrow('revoke or hub ack only')
      // 资格与聘任均完整保留，派生对照索引与审计记录齐全
      expect(verifyDb.prepare('SELECT count(*) n FROM archive_events').get()).toEqual({ n: 2 })
      expect(verifyDb.prepare('SELECT count(*) n FROM archive_identities').get()).toEqual({ n: 2 })
      expect(verifyDb.prepare('SELECT match_status FROM archive_match_index WHERE period = 202611').get()).toEqual({ match_status: 'matched' })
      // 幂等键防重与中台事件防重约束生效
      expect(() =>
        verifyDb.exec("INSERT INTO archive_jobs(unit_id,job_id,job_kind,status,idempotency_key,created_by) VALUES('u_school_a','job_dup','ocr','pending','idem-job-1','tester')")
      ).toThrow()
      expect(() =>
        verifyDb.exec("INSERT INTO archive_events(unit_id,event_id,person_id,event_kind,recorded_by,hub_event_uid,hub_event_version) VALUES('u_school_a','evt_dup','p_001','appointment','tester','hub_evt_001',1)")
      ).toThrow()
      expect(auditArchiveOriginals(verifyDb, dstOriginals).healthy).toBe(true)
    } finally {
      verifyDb.close()
    }
  })

  it('拒绝跨校、跨实例恢复，并拦截缺件、篡改原件与清单外条目', async () => {
    const srcOriginals = join(root, 'src-originals')
    const srcDbPath = join(root, 'src.sqlite')
    const srcDb = initPayrollAndArchiveDb(srcDbPath)
    try {
      seedUnitAndHistory(srcDb, srcOriginals, 'u_a', 'SCHOOL_A', 'hub_a')
    } finally {
      srcDb.close()
    }

    const backupFile = join(root, 'school-a.ljarchive')
    await createArchiveOfflineBackup({
      sourceDbPath: srcDbPath,
      originalsRoot: srcOriginals,
      outputFilePath: backupFile,
      instanceId: 'main'
    })

    // 1) 跨实例与跨校校验拦截
    const dstDbPath = join(root, 'dst-b.sqlite')
    const dstB = initPayrollAndArchiveDb(dstDbPath)
    dstB.close()
    await expect(
      restoreArchiveOfflineBackup({
        backupFilePath: backupFile,
        targetDbPath: dstDbPath,
        targetOriginalsRoot: join(root, 'dst-b-orig'),
        mode: 'fresh-directory',
        expectedInstanceId: 'copy2'
      })
    ).rejects.toThrow('实例不匹配')

    await expect(
      restoreArchiveOfflineBackup({
        backupFilePath: backupFile,
        targetDbPath: dstDbPath,
        targetOriginalsRoot: join(root, 'dst-b-orig-2'),
        mode: 'fresh-directory',
        expectedUnitKeys: ['SCHOOL_B']
      })
    ).rejects.toThrow('跨校')

    // 2) 目标库已有 B 校档案时，replace-archive-only 拒绝 A 校覆盖
    const dstBWithData = new Sqlite(dstDbPath)
    dstBWithData.prepare("INSERT INTO archive_units(unit_id, unit_key, school_uid) VALUES('u_b','SCHOOL_B','hub_b')").run()
    dstBWithData.close()
    await expect(
      restoreArchiveOfflineBackup({
        backupFilePath: backupFile,
        targetDbPath: dstDbPath,
        targetOriginalsRoot: join(root, 'dst-b-orig-3'),
        mode: 'replace-archive-only'
      })
    ).rejects.toThrow('跨校覆盖')

    // 3) 篡改原件或夹带未知条目均被拒绝
    const tamperedZip = await JSZip.loadAsync(readFileSync(backupFile))
    tamperedZip.file('evil-extra.txt', 'injected')
    const extraPkg = join(root, 'extra.ljarchive')
    writeFileSync(extraPkg, await tamperedZip.generateAsync({ type: 'nodebuffer' }))
    await expect(inspectArchiveOfflineBackup(extraPkg)).rejects.toThrow('未登记条目')

    const corruptZip = await JSZip.loadAsync(readFileSync(backupFile))
    const firstOrig = Object.keys(corruptZip.files).find((k) => k.startsWith('originals/') && !corruptZip.files[k].dir)!
    corruptZip.file(firstOrig, Buffer.from('corrupted-bytes'))
    const corruptPkg = join(root, 'corrupt.ljarchive')
    writeFileSync(corruptPkg, await corruptZip.generateAsync({ type: 'nodebuffer' }))
    await expect(inspectArchiveOfflineBackup(corruptPkg)).rejects.toThrow('校验失败')
  })

  it('双向恢复演练：工资旧包因档案演进被拦停后，可安全回退工资并独立回灌最新档案', async () => {
    const originalsRoot = join(root, 'originals')
    const currentDbPath = join(root, 'current.sqlite')
    const oldPayrollBackupDbPath = join(root, 'old-payroll-snapshot.sqlite')
    const snapshotDir = join(root, 'backups')

    // 阶段 T1：工资=10000，档案有 2 个原件（v1）
    const db = initPayrollAndArchiveDb(currentDbPath, 'payroll-t1')
    try {
      seedUnitAndHistory(db, originalsRoot, 'u_a', 'SCHOOL_A', 'hub_a')
      await db.backup(oldPayrollBackupDbPath)

      // 阶段 T2：工资被误改为 99999，同时档案新采集了第 3 张原件（v2）
      db.exec("UPDATE payroll_salary_check SET label='payroll-wrong', amount=99999 WHERE id=1")
      const f3 = storeAndRegisterArchiveOriginal(db, originalsRoot, 'u_a', SAMPLE_JPG_V2)
      db.prepare('INSERT INTO archive_pages(unit_id, page_id, file_id, batch_id, page_no) VALUES(?, ?, ?, ?, ?)').run(
        'u_a',
        'page_3',
        f3.fileId,
        'batch_2026',
        3
      )
    } finally {
      db.close()
    }

    // 1) 直接拿旧工资快照覆盖当前库 → 被 guardArchiveRestore 拦截
    expect(() => guardArchiveRestore(currentDbPath, oldPayrollBackupDbPath, snapshotDir)).toThrow('不一致')

    // 2) 先导出最新离线档案包（含 T2 新增的第 3 张原件）
    const latestArchivePkg = join(root, 'latest-archive.ljarchive')
    await createArchiveOfflineBackup({
      sourceDbPath: currentDbPath,
      originalsRoot,
      outputFilePath: latestArchivePkg,
      instanceId: 'main'
    })

    // 3) 模拟单独把工资库回退到 T1（工资回到 payroll-t1 / 10000，此时库内档案退回 2 页），然后独立回灌最新离线档案包
    const rolledBackPayrollDb = join(root, 'rolled-back-payroll.sqlite')
    writeFileSync(rolledBackPayrollDb, readFileSync(oldPayrollBackupDbPath))

    const replay = await restoreArchiveOfflineBackup({
      backupFilePath: latestArchivePkg,
      targetDbPath: rolledBackPayrollDb,
      targetOriginalsRoot: originalsRoot,
      mode: 'replace-archive-only',
      expectedInstanceId: 'main',
      expectedUnitKeys: ['SCHOOL_A'],
      preRestoreSnapshotDir: snapshotDir
    })
    expect(replay.deduplicatedOriginals).toBe(3)
    expect(replay.restoredOriginals).toBe(0)
    expect(replay.preRestoreSnapshotPath && existsSync(replay.preRestoreSnapshotPath)).toBe(true)

    // 终验：工资保持 T1 旧状态，档案完整保留 T2 最新 3 页且原件健康
    const finalDb = new Sqlite(rolledBackPayrollDb, { readonly: true })
    try {
      expect(finalDb.prepare('SELECT label, amount FROM payroll_salary_check WHERE id = 1').get()).toEqual({
        label: 'payroll-t1',
        amount: 10000
      })
      expect(finalDb.prepare('SELECT count(*) n FROM archive_pages').get()).toEqual({ n: 3 })
      expect(auditArchiveOriginals(finalDb, originalsRoot).healthy).toBe(true)
    } finally {
      finalDb.close()
    }
  })
})

it('自动备份含原件与索引，重复轮询和查看原图不新增备份，业务修改自动创建新版本', async()=>{
  const dbPath=join(root,'source-auto.sqlite'), originalsRoot=join(root,'originals'),backupRoot=join(root,'backups')
  const db=initPayrollAndArchiveDb(dbPath)
  try{
    db.exec('CREATE TABLE app_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)')
    seedUnitAndHistory(db,originalsRoot)
    const opts={sourceDbPath:dbPath,originalsRoot,backupRoot,instanceId:'main',forbiddenRoots:[]}
    expect((await runAutomaticArchiveBackup(db,opts)).status).toBe('saved')
    const dir=join(backupRoot,'工资档案自动备份')
    const file=readdirSync(dir)[0]
    expect(file).toBeTruthy()
    await expect(inspectArchiveOfflineBackup(join(dir,file))).resolves.toBeTruthy()
    expect((await runAutomaticArchiveBackup(db,opts)).status).toBe('unchanged')
    db.prepare("INSERT INTO archive_activity(unit_id,activity_id,action,actor,target_type,target_id) VALUES('u_school_a','view1','view_original','tester','file','x')").run()
    expect((await runAutomaticArchiveBackup(db,opts)).status).toBe('unchanged')
    db.prepare("INSERT INTO archive_activity(unit_id,activity_id,action,actor,target_type,target_id) VALUES('u_school_a','change1','update_page_year','tester','page','page_1')").run()
    expect((await runAutomaticArchiveBackup(db,opts)).status).toBe('saved')
    expect(readdirSync(dir)).toHaveLength(2)
  }finally{db.close()}
})
