import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import {
  validateDevelopmentRoot, assertPathInsideDevelopmentRoot, buildDevelopmentSummary,
  developmentChannelBlocked, inspectDevelopmentPaths, resolveDevelopmentRuntimeMode
} from '../../src/main/config/developmentIsolationPolicy'
import { validateDevelopmentDatabaseContents, assertNoPathAliases, isIsolatedDevelopment, assertDevelopmentExternalAction } from '../../src/main/config/developmentIsolation'
import { buildPayrollInstanceSummary } from '../../src/shared/payrollInstance'

const home = 'C:\\Users\\synthetic\\AppData\\Local'
const root = home + '\\gzbz-test'
const repo = 'E:\\synthetic-repository'

// R-GZ-DEV-20261018: unpackaged testing previously shared production roots and live services.
describe('R-GZ-DEV-20261018 isolated development policy', () => {
  it('keeps packaged production layout and ignores development environment overrides', () => {
    const base = buildPayrollInstanceSummary({ id: 'main', isDevelopment: false, env: { PAYROLL_DEV_DATA_ROOT: root } })
    expect(base.businessRoot).toBe('D:\\laojiu\\gzbz')
    expect(base.dataRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata')
    expect(isIsolatedDevelopment()).toBe(false)
    expect(() => assertDevelopmentExternalAction('sync')).not.toThrow()
  })
  it('maps every business path, legacy fallback and userData into the explicit independent root', () => {
    const base = buildPayrollInstanceSummary({ id: 'main', isDevelopment: false })
    const dev = buildDevelopmentSummary(base, validateDevelopmentRoot(root, home, repo))
    for (const key of ['dataRoot', 'installRoot', 'businessImportRoot', 'importFolder', 'salaryOutputRoot', 'dataOutputRoot', 'archiveOriginalsRoot', 'archiveImportFolder', 'legacyArchiveImportFolder', 'legacySalaryOutputRoot', 'tempRoot', 'userDataRoot'] as const) {
      expect(() => assertPathInsideDevelopmentRoot(root, dev[key]!)).not.toThrow()
      expect(dev[key]).not.toContain('D:\\laojiu')
    }
    expect(dev.displayName).toContain('DEVELOPMENT')
    expect(dev.displayName).toContain(dev.dataRoot)
    expect(dev.portalPartitionPrefix).not.toBe(base.portalPartitionPrefix)
    expect(dev.userDataRoot).not.toBe(base.userDataRoot)
  })
  it.each(['', 'D:\\laojiu\\gzbz', 'D:\\laojiu', 'D:\\laojiu\\gzbz2\\dev', 'C:\\', 'relative', '\\\\server\\share', '\\\\?\\C:\\dev', home + '\\..\\dev', home + '\\dev.'])('fails closed for unsafe root %s', candidate => {
    expect(() => validateDevelopmentRoot(candidate, home, repo)).toThrow()
  })
  it('rejects root overlap with source, cloud sync directories and the entire user-data parent', () => {
    expect(() => validateDevelopmentRoot(root, home, root + '\\repository')).toThrow()
    expect(() => validateDevelopmentRoot(home, home, repo)).toThrow()
    expect(() => validateDevelopmentRoot(home + '\\OneDrive\\dev', home, repo)).toThrow()
  })
  it.each(['D:\\laojiu\\gzbz\\工资数据\\2026-01\\salary.xls', root + '-other\\file', root + '\\..\\outside', root + '\\report.xls:secret', 'C:relative', '\\absolute', '\\\\server\\file'])('rejects unsafe business file %s', candidate => {
    expect(() => assertPathInsideDevelopmentRoot(root, candidate)).toThrow()
  })
  it('accepts case-insensitive contained Windows paths', () => {
    expect(() => assertPathInsideDevelopmentRoot(root, root.toUpperCase() + '\\gzbzdata\\report.xlsx')).not.toThrow()
  })
  it('finds forbidden paths inside nested serialized audit snapshots', () => {
    const payload = { before_values: JSON.stringify({ archive: [{ originalPath: 'D:\\laojiu\\gzbz\\工资数据\\salary.xls' }] }) }
    expect(() => inspectDevelopmentPaths(payload, p => assertPathInsideDevelopmentRoot(root, p))).toThrow()
    expect(() => inspectDevelopmentPaths({ archive: root + '\\工资数据\\salary.xls' }, p => assertPathInsideDevelopmentRoot(root, p))).not.toThrow()
  })
  it.each(['sync:run', 'sync:get-status', 'sync:create-initial-package', 'integration:exec-in-all-frames', 'external-site-cred:get', 'history-salary:sync-missing', 'history-salary:resync-period', 'payroll-archive:hub:connect-license', 'payroll-archive:hub:publish-page', 'payroll-archive:hub:recall-batch', 'backup:restore-full', 'worksheet:save-fields'])('blocks live side effect entry %s', channel => {
    expect(developmentChannelBlocked(channel)).toBe(true)
  })
  it.each(['license:status', 'auth:login', 'temporary-payroll:preview', 'monthly-payroll:list', 'worksheet:list-records', 'payroll-archive:hub:status'])('does not replace ordinary local authorization for %s', channel => {
    expect(developmentChannelBlocked(channel)).toBe(false)
  })
})

describe('R-GZ-DEV-20261018 copied database validation', () => {
  function fixture() {
    const db = new Database(':memory:')
    db.exec("CREATE TABLE sync_nodes(node_id TEXT); CREATE TABLE sync_local_state(key TEXT,value TEXT); CREATE TABLE sync_runtime_flags(key TEXT,value TEXT); INSERT INTO sync_runtime_flags VALUES('suppress_capture','1'); CREATE TABLE app_settings(key TEXT,value TEXT); CREATE TABLE payroll(path TEXT, snapshot TEXT)")
    return db
  }
  it('accepts only remapped synthetic paths without changing any rows', () => {
    const db = fixture()
    try {
      db.prepare('INSERT INTO payroll VALUES(?,?)').run(root + '\\工资数据\\salary.xls', JSON.stringify({ source: root + '\\数据导入\\input.xls' }))
      expect(() => validateDevelopmentDatabaseContents(db, root)).not.toThrow()
      expect(db.prepare('SELECT COUNT(*) AS n FROM payroll').get()).toEqual({ n: 1 })
    } finally { db.close() }
  })
  it('rejects retained production node identity before any business writes', () => {
    const db = fixture()
    try {
      db.exec("INSERT INTO sync_nodes VALUES('synthetic-production-node')")
      expect(() => validateDevelopmentDatabaseContents(db, root)).toThrow('同步身份')
      expect(db.prepare('SELECT COUNT(*) AS n FROM sync_nodes').get()).toEqual({ n: 1 })
    } finally { db.close() }
  })
  it('rejects enabled capture and external credential settings', () => {
    const db = fixture()
    try {
      db.exec("DELETE FROM sync_runtime_flags")
      expect(() => validateDevelopmentDatabaseContents(db, root)).toThrow('同步采集')
      db.exec("INSERT INTO sync_runtime_flags VALUES('suppress_capture','1'); INSERT INTO app_settings VALUES('external-site-cred.synthetic','placeholder')")
      expect(() => validateDevelopmentDatabaseContents(db, root)).toThrow('外部连接')
    } finally { db.close() }
  })
  it('rejects JSON rollback paths without disclosing payroll values', () => {
    const db = fixture()
    try {
      db.prepare('INSERT INTO payroll VALUES(?,?)').run(root + '\\data.xls', JSON.stringify({ confidential: 'synthetic-private-name', originalPath: 'D:\\laojiu\\gzbz\\source.xls' }))
      expect(() => validateDevelopmentDatabaseContents(db, root)).toThrow('表：payroll')
      try { validateDevelopmentDatabaseContents(db, root) } catch (error) {
        expect(String(error)).not.toContain('synthetic-private-name')
        expect(String(error)).not.toContain('source.xls')
      }
    } finally { db.close() }
  })
})

describe('R-GZ-DEV-20261018 runtime boundary', () => {
  it('requires a known packaged state in Electron main only', () => {
    expect(resolveDevelopmentRuntimeMode(undefined, undefined)).toBe(false)
    expect(resolveDevelopmentRuntimeMode('worker', undefined)).toBe(false)
    expect(resolveDevelopmentRuntimeMode('browser', true)).toBe(false)
    expect(resolveDevelopmentRuntimeMode('browser', false)).toBe(true)
    expect(() => resolveDevelopmentRuntimeMode('browser', undefined)).toThrow()
    expect(() => resolveDevelopmentRuntimeMode('browser', 'false')).toThrow()
  })
  it('rejects relative traversal, object-key paths and nested encoded snapshots', () => {
    for (const value of ['..\\\\outside.xls', { 'D:\\\\outside.xls': true }, JSON.stringify(JSON.stringify({ path: 'D:\\\\outside.xls' }))]) {
      expect(() => inspectDevelopmentPaths(value, p => assertPathInsideDevelopmentRoot(root, p))).toThrow()
    }
  })
})

describe('R-GZ-DEV-20261018 filesystem aliases', () => {
  it('rejects dangling junctions and hardlinks before any write probe', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gzbz-isolation-test-'))
    try {
      const safe = join(directory, 'safe')
      mkdirSync(safe)
      expect(() => assertNoPathAliases(safe)).not.toThrow()
      const dangling = join(safe, '.write-probe')
      symlinkSync(join(directory, 'absent'), dangling, 'junction')
      expect(() => assertNoPathAliases(dangling)).toThrow('路径别名')
      const file = join(directory, 'synthetic.txt')
      writeFileSync(file, 'synthetic')
      const alias = join(safe, 'alias.txt')
      linkSync(file, alias)
      expect(() => assertNoPathAliases(alias)).toThrow('路径别名')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('rejects copied sync receiver state', () => {
    const db = new Database(':memory:')
    try {
      db.exec("CREATE TABLE app_settings(key TEXT,value TEXT); CREATE TABLE sync_nodes(node_id TEXT); CREATE TABLE sync_runtime_flags(key TEXT,value TEXT); INSERT INTO sync_runtime_flags VALUES('suppress_capture','1'); CREATE TABLE sync_local_state(key TEXT,value TEXT); INSERT INTO sync_local_state VALUES('incomplete','synthetic')")
      expect(() => validateDevelopmentDatabaseContents(db, root)).toThrow('同步接收状态')
    } finally { db.close() }
  })
})

it('R-GZ-DEV-20261018 rejects empty or unprepared SQLite copies', () => {
  const db = new Database(':memory:')
  try { expect(() => validateDevelopmentDatabaseContents(db, root)).toThrow('缺少已准备') }
  finally { db.close() }
})
