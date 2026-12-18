import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureArchiveSchema } from '../../src/main/db/archiveSchema'
import { guardArchiveRestore } from '../../src/main/services/archiveRestoreGuard'

const Sqlite = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
let root: string, current: string, candidate: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'archive-restore-test-'))
  current = join(root, 'current.sqlite')
  candidate = join(root, 'candidate.sqlite')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function seed(file: string, unit = '', old = false) {
  const db = new Sqlite(file)
  try {
    db.exec('CREATE TABLE payroll_test(n INTEGER); INSERT INTO payroll_test VALUES(123)')
    if (!old) ensureArchiveSchema(db)
    if (unit) db.prepare("INSERT INTO archive_units VALUES('u',?,NULL)").run(unit)
  } finally { db.close() }
}
const snapshots = () => readdirSync(root).filter(name=>name.endsWith('.archive-index'))

describe('工资恢复与本机档案保护', () => {
  it('没有档案时允许旧包缺表', () => {
    seed(current)
    seed(candidate,'',true)
    expect(guardArchiveRestore(current,candidate,root)).toBe('safe')
    expect(snapshots()).toEqual([])
  })
  it('旧包没有档案时拒绝覆盖并留下可读索引，索引不含工资表', () => {
    seed(current,'school')
    seed(candidate,'',true)
    expect(()=>guardArchiveRestore(current,candidate,root)).toThrow('不一致')
    expect(snapshots()).toHaveLength(1)
    const db = new Sqlite(join(root,snapshots()[0]),{readonly:true})
    try {
      expect(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get()).toEqual({n:15})
      expect(db.prepare('SELECT unit_key FROM archive_units').get()).toEqual({unit_key:'school'})
      expect(db.pragma('integrity_check',{simple:true})).toBe('ok')
    } finally { db.close() }
  })
  it('同样行数不同单位，普通及应急均拒绝并且快照不重名', () => {
    seed(current,'one')
    seed(candidate,'two')
    for(const emergency of [false,true]) expect(()=>guardArchiveRestore(current,candidate,root,emergency)).toThrow('不一致')
    expect(snapshots()).toHaveLength(2)
  })
  it('确认历史、撤销记录和复核原值可独立快照，工资差异不影响比对', async () => {
    seed(current,'school')
    const db = new Sqlite(current)
    try {
      db.exec(`INSERT INTO archive_people VALUES('u','p','0001',NULL);
        INSERT INTO archive_positions VALUES('u','pos','p','模拟','0001',202601,NULL);
        INSERT INTO archive_files VALUES('u','f',lower(hex(zeroblob(32))),100);
        INSERT INTO archive_pages VALUES('u','page','f','batch',1);
        INSERT INTO archive_runs VALUES('u','page','run','m5','24',0);
        INSERT INTO archive_rows VALUES('u','page','row','run','main','["test"]');
        INSERT INTO archive_revisions VALUES('u','page','row',1,'run','["a"]','tester','t1');
        INSERT INTO archive_bindings VALUES('u','b','page','row',1,'p','tester','t1','t2','复核');
        INSERT INTO archive_revisions VALUES('u','page','row',2,'run','["b"]','tester','t2');
        INSERT INTO archive_bindings VALUES('u','c','page','row',2,'p','tester','t2',NULL,NULL);`)
      await db.backup(candidate)
      db.exec('UPDATE payroll_test SET n=987')
      expect(guardArchiveRestore(current,candidate,root)).toBe('safe')
      const snapshot = new Sqlite(join(root,snapshots()[0]),{readonly:true})
      try {
        expect(snapshot.prepare('SELECT count(*) n FROM archive_revisions').get()).toEqual({n:2})
        expect(snapshot.prepare('SELECT reason FROM archive_bindings WHERE revoked_at IS NOT NULL').get()).toEqual({reason:'复核'})
        expect(snapshot.pragma('foreign_key_check')).toEqual([])
      } finally { snapshot.close() }
    } finally { db.close() }
  })
  it('已提交但尚未合并到主文件的 WAL 也会引发冲突', () => {
    seed(current,'school')
    seed(candidate,'school')
    const db = new Sqlite(current)
    try {
      db.pragma('journal_mode=WAL')
      db.pragma('wal_autocheckpoint=0')
      db.exec("INSERT INTO archive_people VALUES('u','p','0001',NULL)")
      expect(()=>guardArchiveRestore(current,candidate,root)).toThrow('不一致')
    } finally { db.close() }
  })
  it('拒绝候选残表，不把结构冲突当作应急损坏', () => {
    seed(current,'school')
    seed(candidate,'',true)
    const db = new Sqlite(candidate)
    db.exec('CREATE TABLE archive_people(bad TEXT)')
    db.close()
    expect(()=>guardArchiveRestore(current,candidate,root,true)).toThrow('不完整')
  })
  it('普通恢复不能跳过坏库，只有应急路径可请求额外确认', () => {
    writeFileSync(current,'broken'.repeat(500))
    seed(candidate)
    expect(()=>guardArchiveRestore(current,candidate,root)).toThrow()
    expect(guardArchiveRestore(current,candidate,root,true)).toBe('unreadable')
  })
  it('拒绝带独立事务文件的候选库，避免比对的内容与实际复制的主文件不一致', () => {
    seed(current,'school')
    seed(candidate,'school')
    writeFileSync(candidate+'-wal','synthetic')
    expect(()=>guardArchiveRestore(current,candidate,root)).toThrow('独立事务文件')
  })
  it('相同单位相同行数的复核值差异不能被同一主键掩盖', () => {
    for(const file of [current,candidate]){
      seed(file,'school')
      const db = new Sqlite(file)
      try {
        db.exec(`INSERT INTO archive_files VALUES('u','f',lower(hex(zeroblob(32))),100);
          INSERT INTO archive_pages VALUES('u','page','f','batch',1);
          INSERT INTO archive_runs VALUES('u','page','run','m5','24',0);
          INSERT INTO archive_rows VALUES('u','page','row','run','main','[]');`)
        db.prepare("INSERT INTO archive_revisions VALUES('u','page','row',1,'run',?,'tester','t1')")
          .run(file===current?'["new"]':'["old"]')
      } finally { db.close() }
    }
    expect(()=>guardArchiveRestore(current,candidate,root)).toThrow('不一致')
  })
  it('快照写入失败不能继续恢复', () => {
    seed(current,'school')
    seed(candidate,'school')
    expect(()=>guardArchiveRestore(current,candidate,current)).toThrow()
  })
  it('DDL 空白或列顺序差异（如历史 ALTER 迁移）只要列定义与数据一致仍可正常比对并快照', () => {
    seed(current,'school')
    // 构造一个 archive_units 经等价 DDL（不同空白/列序）创建的候选库
    const db = new Sqlite(candidate)
    try {
      db.exec('CREATE TABLE payroll_test(n INTEGER); INSERT INTO payroll_test VALUES(123)')
      db.exec('CREATE TABLE archive_units (school_uid TEXT UNIQUE, unit_key TEXT NOT NULL UNIQUE, unit_id TEXT PRIMARY KEY NOT NULL)')
      ensureArchiveSchema(db)
      db.prepare("INSERT INTO archive_units(unit_id,unit_key,school_uid) VALUES('u','school',NULL)").run()
    } finally { db.close() }
    expect(guardArchiveRestore(current,candidate,root)).toBe('safe')
    expect(snapshots()).toHaveLength(1)
  })
  it('拒绝列类型或非空约束不兼容的同名表，也拒绝视图冒充档案表', () => {
    seed(current,'school')
    const db = new Sqlite(candidate)
    try {
      db.exec('CREATE TABLE archive_units(unit_id TEXT PRIMARY KEY NOT NULL, unit_key TEXT UNIQUE, school_uid TEXT UNIQUE)')
      ensureArchiveSchema(db)
    } finally { db.close() }
    expect(()=>guardArchiveRestore(current,candidate,root)).toThrow('不完整')

    const viewCandidate = join(root, 'view-candidate.sqlite')
    const vdb = new Sqlite(viewCandidate)
    try {
      ensureArchiveSchema(vdb)
      vdb.exec('CREATE VIEW archive_extra_view AS SELECT 1 AS n')
    } finally { vdb.close() }
    expect(()=>guardArchiveRestore(current,viewCandidate,root)).toThrow('不完整')
  })
})

it('真实全量包恢复：档案变化时保护当前库，档案相同可单独回退工资测试值', async () => {
  const dataRoot = join(root, 'data')
  mkdirSync(dataRoot)
  current = join(dataRoot, 'salary-system.sqlite')
  seed(current,'school')
  let db = new Sqlite(current)
  const paths = {
    dataRoot, dataOutputRoot:join(root,'output'), businessImportRoot:join(root,'import'),
    importFolder:join(root,'import'), salaryOutputRoot:join(root,'salary'),
    payrollInstance:{id:'test',displayName:'测试'}, ensureBusinessFolders:()=>undefined
  }
  vi.doMock('electron',()=>({
    app:{getName:()=>'test', getVersion:()=>'test', getPath:()=>root},
    dialog:{showMessageBox:async()=>({response:0})}
  }))
  vi.doMock('../../src/main/config/paths',()=>paths)
  vi.doMock('../../src/main/services/licenseService',()=>({getCachedLicenseStatus:async()=>({valid:true})}))
  vi.doMock('../../src/main/db/connection',()=>({
    getDatabase:async()=>db, getDatabasePath:()=>current, closeDatabase:async()=>db.close()
  }))
  try {
    const {createFullBackupAtPath,restoreFullBackup,getBackupFolder} = await import('../../src/main/services/backup')
    const file = join(root, 'original.ljgzbackup')
    await createFullBackupAtPath(file)
    db.exec("UPDATE payroll_test SET n=999; UPDATE archive_units SET unit_key='changed'")
    await expect(restoreFullBackup(undefined,file)).rejects.toThrow('档案不一致')
    expect(db.prepare('SELECT n FROM payroll_test').get()).toEqual({n:999})
    expect(db.prepare('SELECT unit_key FROM archive_units').get()).toEqual({unit_key:'changed'})
    expect(existsSync(join(root,'last-business-restore.json'))).toBe(false)
    const indexes = () => readdirSync(getBackupFolder()).filter(n=>n.endsWith('.archive-index'))
    expect(indexes()).toHaveLength(1)
    db.exec("UPDATE archive_units SET unit_key='school'")
    await restoreFullBackup(undefined,file)
    db = new Sqlite(current,{readonly:true,fileMustExist:true})
    expect(db.prepare('SELECT n FROM payroll_test').get()).toEqual({n:123})
    expect(db.prepare('SELECT unit_key FROM archive_units').get()).toEqual({unit_key:'school'})
    expect(indexes()).toHaveLength(2)
  } finally {
    if(db.open) db.close()
    vi.doUnmock('electron')
    vi.doUnmock('../../src/main/config/paths')
    vi.doUnmock('../../src/main/services/licenseService')
    vi.doUnmock('../../src/main/db/connection')
    vi.resetModules()
  }
}, 60000)
