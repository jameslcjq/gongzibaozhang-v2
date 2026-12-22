import { backup, DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import JSZip from 'jszip'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import attachment from '../fixtures/backup-attachment.json'
import { withBusinessOperation, withExclusiveBusinessOperation } from '../../src/main/services/businessOperationGate'

const state = vi.hoisted(() => ({ root: '', db: undefined as DatabaseSync | undefined, reader: undefined as DatabaseSync | undefined, failSnapshot: false, afterSnapshot: undefined as (() => Promise<void>) | undefined, failRead: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: (...args: Parameters<typeof actual.readFile>) => {
    if (state.failRead) throw new Error('模拟文件读取失败')
    return actual.readFile(...args)
  } }
})
vi.mock('electron', () => ({ app: { isPackaged: true, getName: () => 'test', getVersion: () => 'test' }, dialog: {} }))
vi.mock('../../src/main/config/paths', () => ({
  get dataRoot() { return join(state.root, 'data') },
  get businessImportRoot() { return join(state.root, 'import') },
  get importFolder() { return join(state.root, 'import') },
  get salaryOutputRoot() { return join(state.root, 'salary') },
  get dataOutputRoot() { return join(state.root, 'output') },
  payrollInstance: { id: 'instance-1', displayName: '测试' }, ensureBusinessFolders: () => {}
}))
vi.mock('../../src/main/services/licenseService', () => ({}))
vi.mock('../../src/main/services/emergencyRestoreDatabase', () => ({}))
vi.mock('../../src/main/db/connection', () => ({
  getDatabasePath: () => join(state.root, 'data', 'salary-system.sqlite'),
  getDatabase: async () => ({
    backup: async (destination: string) => {
      if (state.failSnapshot) throw new Error('模拟快照失败')
      const result = await backup(state.db!, destination)
      await state.afterSnapshot?.()
      return result
    }
  }),
  exec: async (_db: unknown, sql: string) => { state.db!.exec(sql) },
  closeDatabase: async () => {}
}))
import { createBackup, createFullBackupAtPath } from '../../src/main/services/backup'

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'payroll-wal-regression-'))
  state.failSnapshot = false
  state.afterSnapshot = undefined
  state.failRead = false
  mkdirSync(join(state.root, 'data'))
  const source = join(state.root, 'data', 'salary-system.sqlite')
  state.db = new DatabaseSync(source)
  state.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0; CREATE TABLE sample(amount INTEGER); INSERT INTO sample VALUES(100); PRAGMA wal_checkpoint(TRUNCATE)')
  state.reader = new DatabaseSync(source)
  state.reader.exec('BEGIN')
  state.reader.prepare('SELECT * FROM sample').all()
  state.db.exec('INSERT INTO sample VALUES(200)')
  expect(state.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()).toMatchObject({ busy: 1 })
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

it('R-GZ-20261024-01: 快照与附件收集之间拒绝其他业务删除，包内引用保持完整', async () => {
  const source = join(state.root, 'data', attachment.relativePath)
  writeFileSync(source, attachment.content)
  state.db!.exec('CREATE TABLE attachments(path TEXT)')
  state.db!.prepare('INSERT INTO attachments VALUES (?)').run(attachment.relativePath)
  const reached = deferred()
  const resume = deferred()
  state.afterSnapshot = async () => { reached.resolve(); await resume.promise }
  const pending = createFullBackupAtPath(join(state.root, 'consistent.ljgzbackup'))
  await reached.promise
  try {
    await expect(withBusinessOperation(async () => {
      state.db!.exec('DELETE FROM attachments')
      renameSync(source, join(state.root, 'deleted.txt'))
    })).rejects.toThrow('请等待完成后重试')
  } finally { resume.resolve(); await pending }
  const zip = await JSZip.loadAsync(readFileSync((await pending).filePath))
  const extracted = join(state.root, 'attachment-snapshot.sqlite')
  writeFileSync(extracted, await zip.file('data/salary-system.sqlite')!.async('nodebuffer'))
  const snapshot = new DatabaseSync(extracted)
  try {
    expect(snapshot.prepare('SELECT path FROM attachments').all()).toEqual([{ path: attachment.relativePath }])
  } finally { snapshot.close() }
  expect(await zip.file(`data/${attachment.relativePath}`)!.async('string')).toBe(attachment.content)
})

it('R-GZ-20261024-01: 已有业务未结束时备份明确拒绝，业务结束后可重试', async () => {
  const reached = deferred()
  const resume = deferred()
  const pending = withBusinessOperation(async () => { reached.resolve(); await resume.promise })
  await reached.promise
  try {
    await expect(createFullBackupAtPath(join(state.root, 'busy.ljgzbackup'))).rejects.toThrow('其他业务操作尚未结束')
    expect(readdirSync(state.root)).not.toContain('busy.ljgzbackup')
  } finally { resume.resolve(); await pending }
  await expect(createFullBackupAtPath(join(state.root, 'retry.ljgzbackup'))).resolves.toMatchObject({ databaseIncluded: true })
})

it('R-GZ-20261024-01: 同一业务独占身份内可嵌套创建恢复前备份', async () => {
  await expect(withExclusiveBusinessOperation('恢复', () =>
    createFullBackupAtPath(join(state.root, 'nested.ljgzbackup'))
  )).resolves.toMatchObject({ databaseIncluded: true })
})

it.each(['snapshot', 'read', 'write'] as const)('R-GZ-20261024-01: %s 失败后释放独占且允许重试', async (failure) => {
  state.failSnapshot = failure === 'snapshot'
  state.failRead = failure === 'read'
  const destination = join(state.root, 'failed-stage.ljgzbackup')
  if (failure === 'write') mkdirSync(destination)
  await expect(createFullBackupAtPath(destination)).rejects.toThrow()
  state.failSnapshot = false
  state.failRead = false
  await expect(withBusinessOperation(async () => 'released')).resolves.toBe('released')
  await expect(createFullBackupAtPath(join(state.root, 'recovered.ljgzbackup'))).resolves.toMatchObject({ databaseIncluded: true })
})
afterEach(() => {
  state.reader?.close()
  state.db?.close()
  rmSync(state.root, { recursive: true, force: true })
})
function expectCompleteSnapshot(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    expect(db.prepare('SELECT amount FROM sample ORDER BY amount').all()).toEqual([{ amount: 100 }, { amount: 200 }])
    expect(db.prepare('PRAGMA integrity_check').get()).toMatchObject({ integrity_check: 'ok' })
  } finally { db.close() }
}

it('R-GZ-20261020-BACKUP-WAL: 读连接阻止 checkpoint 时，普通备份仍包含 WAL 中已提交数据', async () => {
  expectCompleteSnapshot((await createBackup()).filePath)
})
it('R-GZ-20261020-BACKUP-WAL: 全量包中数据库是完整快照，清单与快照字节一致', async () => {
  const result = await createFullBackupAtPath(join(state.root, 'full.ljgzbackup'))
  const zip = await JSZip.loadAsync(readFileSync(result.filePath))
  const bytes = await zip.file('data/salary-system.sqlite')!.async('nodebuffer')
  const path = join(state.root, 'extracted.sqlite')
  writeFileSync(path, bytes)
  expectCompleteSnapshot(path)
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
  const entries = manifest.files.filter((entry: { zipPath: string }) => entry.zipPath === 'data/salary-system.sqlite')
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
  expect(zip.file('data/salary-system.sqlite-wal')).toBeNull()
})
it('R-GZ-20261020-BACKUP-WAL: 快照失败不能返回成功或发布半份备份', async () => {
  state.failSnapshot = true
  await expect(createBackup()).rejects.toThrow('模拟快照失败')
  await expect(createFullBackupAtPath(join(state.root, 'failed.ljgzbackup'))).rejects.toThrow('模拟快照失败')
  expect(readdirSync(state.root)).not.toContain('failed.ljgzbackup')
  expect(state.db!.prepare('SELECT COUNT(*) AS n FROM sample').get()).toMatchObject({ n: 2 })
})

it('流式备份保留工资数据和数据输出，排除授权及旧备份，清理暂存目录', async () => {
  const data = Buffer.alloc(3 * 1024 * 1024, 9)
  for (const dir of ['salary','output','data/license']) mkdirSync(join(state.root, dir), {recursive:true})
  writeFileSync(join(state.root,'salary','synthetic.bin'), data)
  writeFileSync(join(state.root,'output','synthetic.bin'), data)
  writeFileSync(join(state.root,'data','license','excluded'), 'synthetic')
  writeFileSync(join(state.root,'output','old.ljgzbackup'), 'synthetic')
  const path = join(state.root, 'output', 'new.ljgzbackup')
  const result = await createFullBackupAtPath(path)
  const zip = await JSZip.loadAsync(readFileSync(result.filePath))
  for (const prefix of ['salary-output','data-output']) {
    const bytes = await zip.file(prefix + '/synthetic.bin')!.async('nodebuffer')
    expect(bytes.equals(data)).toBe(true)
  }
  expect(zip.file('data/license/excluded')).toBeNull()
  expect(zip.file('data-output/old.ljgzbackup')).toBeNull()
  expect(readdirSync(join(state.root,'output')).filter(name => name.startsWith('.payroll-backup-'))).toEqual([])
  const prior = readFileSync(path)
  state.failSnapshot = true
  await expect(createFullBackupAtPath(path)).rejects.toThrow()
  expect(readFileSync(path).equals(prior)).toBe(true)
})
