import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// 路径要在 vi.mock 工厂里用，只能走 vi.hoisted。hoisted 块在 import 之前执行，
// 拿不到 node:path，所以只做字符串拼接（正斜杠在 Windows 上同样能被 resolve 处理），
// 目录留到 beforeEach 再建。
const roots = vi.hoisted(() => {
  const base = (process.env.TEMP || process.env.TMPDIR || '/tmp').replace(/\\/g, '/')
  const root = `${base}/full-backup-restore-${Date.now()}-${Math.random().toString(16).slice(2)}`
  return {
    root,
    dataRoot: `${root}/gzbzdata`,
    businessImportRoot: `${root}/数据导入`,
    importFolder: `${root}/数据导入`,
    salaryOutputRoot: `${root}/工资数据`,
    dataOutputRoot: `${root}/数据输出`
  }
})

// 本文件以文本模拟数据库，真实 SQLite 与 WAL 由 archiveRestoreGuard.test.ts 覆盖。
const archiveGuard = vi.hoisted(() => vi.fn(() => 'safe'))
vi.mock('../../src/main/services/archiveRestoreGuard', () => ({ guardArchiveRestore: archiveGuard }))
const faults = vi.hoisted(() => ({ writes: 0, failAt: [] as number[], databaseBroken: false, licenseValid: true, confirmation: 0 }))
vi.mock('../../src/main/services/emergencyRestoreDatabase', () => ({
  inspectEmergencyRestoreDatabase: () => ({ unitFullName: '虚构学校', unitImportCode: 'TEST' })
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, createWriteStream: (...args: Parameters<typeof actual.createWriteStream>) => {
    faults.writes += 1
    if (faults.failAt.includes(faults.writes)) throw new Error('模拟写盘失败')
    return actual.createWriteStream(...args)
  } }
})

vi.mock('electron', () => ({
  app: {
    getName: () => '老九工资系统',
    getVersion: () => '2.6.5',
    getPath: () => roots.root,
    relaunch: vi.fn(),
    quit: vi.fn(),
    exit: () => undefined
  },
  dialog: {
    showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async (options: {title: string}) => ({ response: options.title === '无法核对工资档案' ? 1 : faults.confirmation })
  }
}))

vi.mock('../../src/main/config/paths', () => ({
  dataRoot: roots.dataRoot,
  dataOutputRoot: roots.dataOutputRoot,
  businessImportRoot: roots.businessImportRoot,
  importFolder: roots.importFolder,
  salaryOutputRoot: roots.salaryOutputRoot,
  ensureBusinessFolders: () => undefined,
  payrollInstance: { id: 'instance-1', displayName: '实例一' }
}))

vi.mock('../../src/main/db/connection', () => ({
  closeDatabase: async () => undefined,
  exec: async () => undefined,
  getDatabase: async () => {
    if (faults.databaseBroken) throw new Error('当前库损坏')
    return { backup: async (destination: string) => writeFileSync(destination, readFileSync(join(roots.dataRoot, 'salary-system.sqlite'))) }
  },
  getDatabasePath: () => join(roots.dataRoot, 'salary-system.sqlite')
}))

vi.mock('../../src/main/services/licenseService', () => ({
  getCachedLicenseStatus: async () => ({ valid: true, message: '' }),
  getEmergencyRestoreLicenseStatus: async () => ({ valid: faults.licenseValid, customer_code: 'TEST' })
}))

import {
  describeBackupBytes,
  getBackupFolder,
  restoreEmergencyFullBackup,
  scheduleFullBackupRestore,
  runScheduledRestoreAtStartup,
  restoreFullBackup
} from '../../src/main/services/backup'
import { readRestoreMaintenanceRequired } from '../../src/main/services/restoreMarker'
import { app } from 'electron'

const DB_CONTENT = 'sqlite-main-database'

function write(filePath: string, content: string): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

/**
 * createFullBackup 走保存对话框，测试里直接调内部打包路径不方便；这里改用
 * restoreFullBackup(fileName) 那条分支，备份包预先放进 backups 目录。
 */
async function buildPackage(entries: Array<{ root: string; relativePath: string; content: string }>, options: { fileName: string; omitContainsCounts?: boolean }): Promise<string> {
  const { createHash } = await import('node:crypto')
  const zip = new JSZip()
  const files = entries.map((entry) => {
    const zipPath = `${entry.root}/${entry.relativePath}`
    zip.file(zipPath, Buffer.from(entry.content, 'utf8'))
    return {
      root: entry.root,
      relativePath: entry.relativePath,
      zipPath,
      sizeBytes: Buffer.byteLength(entry.content),
      sha256: createHash('sha256').update(Buffer.from(entry.content, 'utf8')).digest('hex')
    }
  })

  const contains: Record<string, unknown> = {
    database: files.some((file) => file.root === 'data' && file.relativePath === 'salary-system.sqlite'),
    dataFiles: files.filter((file) => file.root === 'data').length,
    importFiles: files.filter((file) => file.root === 'import').length,
    exchangeFiles: files.filter((file) => file.root === 'exchange').length
  }
  // 迁移前生成的老备份包没有这两个计数字段，用它模拟真实的历史包。
  if (!options.omitContainsCounts) {
    contains.salaryOutputFiles = files.filter((file) => file.root === 'salary-output').length
    contains.dataOutputFiles = files.filter((file) => file.root === 'data-output').length
  }

  const manifest = {
    format: 'laojiu.salary-system.full-backup',
    version: 1,
    appName: '老九工资系统',
    appVersion: '2.6.5',
    createdAt: new Date().toISOString(),
    sourceInstance: {
      id: 'instance-1',
      displayName: '实例一',
      dataRoot: roots.dataRoot,
      businessImportRoot: roots.businessImportRoot,
      importFolder: roots.importFolder,
      exchangeRoot: join(roots.dataRoot, '交换包'),
      salaryOutputRoot: roots.salaryOutputRoot,
      dataOutputRoot: roots.dataOutputRoot
    },
    contains,
    excluded: [],
    files
  }
  zip.file('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`)

  const packagePath = join(getBackupFolder(), options.fileName)
  writeFileSync(packagePath, await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }))
  return packagePath
}

describe('全量备份恢复', () => {
  it('清单大小和哈希取自实际写入压缩包的字节', () => {
    const original = Buffer.from('实际已读取的内容')
    const entry = describeBackupBytes('data', 'salary-system.sqlite', original)
    expect(entry.sizeBytes).toBe(original.length)
    expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  beforeEach(() => {
    archiveGuard.mockReset().mockReturnValue('safe')
    faults.writes = 0
    faults.failAt = []
    faults.databaseBroken = false
    faults.licenseValid = true
    faults.confirmation = 0
    rmSync(roots.root, { recursive: true, force: true })
    for (const dir of [roots.dataRoot, roots.businessImportRoot, roots.salaryOutputRoot, roots.dataOutputRoot]) {
      mkdirSync(dir, { recursive: true })
    }
    write(join(roots.dataRoot, 'salary-system.sqlite'), DB_CONTENT)
  })

  afterAll(() => rmSync(roots.root, { recursive: true, force: true }))

  it('档案冲突时全量和应急恢复均在清理文件和写维护标记前停止', async () => {
    const source = await buildPackage([{root:'data', relativePath:'salary-system.sqlite', content:'旧库'}], {fileName:'冲突.ljgzbackup'})
    const output = join(roots.dataOutputRoot,'保留.xlsx')
    write(output,'保留')
    archiveGuard.mockImplementation(()=>{ throw new Error('档案不一致') })
    await expect(restoreFullBackup('冲突.ljgzbackup')).rejects.toThrow('档案不一致')
    await expect(restoreEmergencyFullBackup(source)).rejects.toThrow('档案不一致')
    expect(archiveGuard).toHaveBeenCalledTimes(2)
    expect(readFileSync(join(roots.dataRoot,'salary-system.sqlite'),'utf8')).toBe(DB_CONTENT)
    expect(readFileSync(output,'utf8')).toBe('保留')
    expect(readRestoreMaintenanceRequired()).toBeNull()
  })

  it('损坏库无法核对时第二次确认可取消，保留当前库', async () => {
    const source = await buildPackage([{root:'data', relativePath:'salary-system.sqlite', content:'旧库'}], {fileName:'损坏.ljgzbackup'})
    archiveGuard.mockReturnValue('unreadable')
    await expect(restoreEmergencyFullBackup(source)).rejects.toThrow('已取消应急恢复')
    expect(readFileSync(join(roots.dataRoot,'salary-system.sqlite'),'utf8')).toBe(DB_CONTENT)
    expect(readRestoreMaintenanceRequired()).toBeNull()
  })
  it('R-GZ-20261013-35 窗口恢复只安排重启，不在业务进程覆盖文件', async () => {
    await buildPackage([{ root: 'data', relativePath: 'salary-system.sqlite', content: '候选库' }], { fileName: '重启恢复.ljgzbackup' })
    vi.mocked(app.relaunch).mockClear()
    await scheduleFullBackupRestore('重启恢复.ljgzbackup')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
    expect(app.relaunch).toHaveBeenCalledWith({ args: expect.arrayContaining([expect.stringContaining('--gongzi-restore-file=')]) })
    expect(app.quit).toHaveBeenCalled()
  })

  it('R-GZ-20261013-35 启动恢复完成后清除恢复参数，避免重复恢复循环', async () => {
    const source = await buildPackage([{ root: 'data', relativePath: 'salary-system.sqlite', content: '候选库' }], { fileName: '启动恢复.ljgzbackup' })
    const argv = process.argv
    process.argv = [...argv, '--gongzi-restore-file=' + source]
    vi.mocked(app.relaunch).mockClear()
    try {
      expect(await runScheduledRestoreAtStartup()).toBe(true)
      expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe('候选库')
      expect(app.relaunch).toHaveBeenCalledWith({ args: argv.slice(1) })
    } finally { process.argv = argv }
  })

  it('R-GZ-20261013-37 确认窗口取消保持原件，坏包在确认前拒绝', async () => {
    const source = await buildPackage([
      { root: 'data', relativePath: 'salary-system.sqlite', content: '候选库' }
    ], { fileName: '取消应急.ljgzbackup' })
    faults.confirmation = 1
    await expect(restoreEmergencyFullBackup(source)).rejects.toThrow('取消')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
    const zip = await JSZip.loadAsync(readFileSync(source))
    zip.file('data/salary-system.sqlite', '篡改')
    writeFileSync(source, await zip.generateAsync({ type: 'nodebuffer' }))
    await expect(restoreEmergencyFullBackup(source)).rejects.toThrow('校验失败')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
  })

  it('R-GZ-20261013-37 当前库打不开时保留损坏库及WAL原件并完成应急恢复', async () => {
    const source = await buildPackage([
      { root: 'data', relativePath: 'salary-system.sqlite', content: '候选库' }
    ], { fileName: '应急.ljgzbackup' })
    write(join(roots.dataRoot, 'salary-system.sqlite'), '损坏原件')
    write(join(roots.dataRoot, 'salary-system.sqlite-wal'), 'WAL原件')
    faults.databaseBroken = true
    await restoreEmergencyFullBackup(source)
    const original = readdirSync(getBackupFolder()).find(name => name.startsWith('应急恢复前原件-'))!
    expect(readFileSync(join(getBackupFolder(), original, 'data', 'salary-system.sqlite'), 'utf8')).toBe('损坏原件')
    expect(readFileSync(join(getBackupFolder(), original, 'data', 'salary-system.sqlite-wal'), 'utf8')).toBe('WAL原件')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe('候选库')
    expect(readRestoreMaintenanceRequired()).toBeNull()
  })

  it('R-GZ-20261013-37 授权不符时不覆盖任何当前文件', async () => {
    const source = await buildPackage([
      { root: 'data', relativePath: 'salary-system.sqlite', content: '候选库' }
    ], { fileName: '拒绝应急.ljgzbackup' })
    faults.licenseValid = false
    await expect(restoreEmergencyFullBackup(source)).rejects.toThrow('授权')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
  })

  it('R-GZ-20261013-37 写盘失败后还原原件并保持维护状态', async () => {
    const source = await buildPackage([
      { root: 'data', relativePath: 'salary-system.sqlite', content: '候选库' }
    ], { fileName: '失败应急.ljgzbackup' })
    faults.databaseBroken = true
    faults.failAt = [2] // 首次写临时候选库，第二次才是业务覆盖
    await expect(restoreEmergencyFullBackup(source)).rejects.toThrow('已还原原件')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
    expect(readRestoreMaintenanceRequired()).not.toBeNull()
  })

  it('R-GZ-20261013-35 第二个文件写入失败后还原数据库及原有输出', async () => {
    await buildPackage([
      { root: 'data', relativePath: 'salary-system.sqlite', content: '备份中的旧库' },
      { root: 'data-output', relativePath: '目标.xlsx', content: '目标文件' }
    ], { fileName: '中途失败.ljgzbackup' })
    write(join(roots.dataOutputRoot, '当前.xlsx'), '恢复前文件')
    faults.failAt = [3] // 临时候选库、业务库、第二个业务文件
    await expect(restoreFullBackup('中途失败.ljgzbackup')).rejects.toThrow('已使用恢复前安全备份自动还原')
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
    expect(readFileSync(join(roots.dataOutputRoot, '当前.xlsx'), 'utf8')).toBe('恢复前文件')
    expect(readRestoreMaintenanceRequired()).toBeNull()
  })

  it('R-GZ-20261013-35 原恢复与回滚均失败时保留可定位的维护记录', async () => {
    await buildPackage([
      { root: 'data', relativePath: 'salary-system.sqlite', content: '备份中的旧库' },
      { root: 'data-output', relativePath: '目标.xlsx', content: '目标文件' }
    ], { fileName: '二次失败.ljgzbackup' })
    faults.failAt = [3, 4]
    await expect(restoreFullBackup('二次失败.ljgzbackup')).rejects.toThrow('自动回滚失败')
    const maintenance = readRestoreMaintenanceRequired()
    expect(maintenance?.message).toContain('模拟写盘失败')
    expect(existsSync(maintenance!.safetyBackupPath)).toBe(true)
  })

  it('含工资数据与数据输出的备份包可以恢复（P0 回归：白名单曾漏这两个根）', async () => {
    const packagePath = await buildPackage(
      [
        { root: 'data', relativePath: 'salary-system.sqlite', content: DB_CONTENT },
        { root: 'import', relativePath: '已导入/源表.xlsx', content: 'import-file' },
        { root: 'salary-output', relativePath: '2026-07/工资表.xlsx', content: 'salary-archive' },
        { root: 'data-output', relativePath: '社保个税-202607.xlsx', content: 'data-output-file' }
      ],
      { fileName: '含输出目录.ljgzbackup' }
    )

    // 模拟灾难：数据库损坏、月结归档丢失，只剩备份包。
    // 注意不能把 sqlite 文件删掉——恢复前的自动备份要求数据库文件存在，删了会直接拒绝恢复。
    write(join(roots.dataRoot, 'salary-system.sqlite'), '已损坏')
    rmSync(join(roots.salaryOutputRoot, '2026-07'), { recursive: true, force: true })

    const summary = await restoreFullBackup('含输出目录.ljgzbackup')

    expect(summary?.includedFiles).toBe(4)
    expect(readFileSync(join(roots.dataRoot, 'salary-system.sqlite'), 'utf8')).toBe(DB_CONTENT)
    expect(readFileSync(join(roots.salaryOutputRoot, '2026-07', '工资表.xlsx'), 'utf8')).toBe('salary-archive')
    expect(readFileSync(join(roots.dataOutputRoot, '社保个税-202607.xlsx'), 'utf8')).toBe('data-output-file')
    expect(existsSync(packagePath)).toBe(true)
  })

  it('不含这两个根的老备份包，不会清空工资数据与数据输出', async () => {
    await buildPackage(
      [{ root: 'data', relativePath: 'salary-system.sqlite', content: DB_CONTENT }],
      { fileName: '迁移前老包.ljgzbackup', omitContainsCounts: true }
    )

    // 老包结构上不可能带这两个根；若无条件清空，这两个文件会被删掉且无文件写回。
    write(join(roots.salaryOutputRoot, '2026-06', '工资表.xlsx'), '既有月结归档')
    write(join(roots.dataOutputRoot, '统计报表-202606.xlsx'), '既有数据输出')

    await restoreFullBackup('迁移前老包.ljgzbackup')

    expect(readFileSync(join(roots.salaryOutputRoot, '2026-06', '工资表.xlsx'), 'utf8')).toBe('既有月结归档')
    expect(readFileSync(join(roots.dataOutputRoot, '统计报表-202606.xlsx'), 'utf8')).toBe('既有数据输出')
  })

  it('新版备份明确记录输出目录为空时，会清掉当前目录中的旧文件', async () => {
    await buildPackage(
      [{ root: 'data', relativePath: 'salary-system.sqlite', content: DB_CONTENT }],
      { fileName: '新版空输出目录.ljgzbackup' }
    )
    write(join(roots.salaryOutputRoot, '2026-06', '旧工资表.xlsx'), '不应保留')
    write(join(roots.dataOutputRoot, '旧统计报表.xlsx'), '不应保留')

    await restoreFullBackup('新版空输出目录.ljgzbackup')

    expect(existsSync(join(roots.salaryOutputRoot, '2026-06', '旧工资表.xlsx'))).toBe(false)
    expect(existsSync(join(roots.dataOutputRoot, '旧统计报表.xlsx'))).toBe(false)
  })

  it('文件哈希损坏时在清理当前数据前停止恢复', async () => {
    const packagePath = await buildPackage(
      [
        { root: 'data', relativePath: 'salary-system.sqlite', content: DB_CONTENT },
        { root: 'salary-output', relativePath: '2026-07/工资表.xlsx', content: '原备份内容' }
      ],
      { fileName: '损坏包.ljgzbackup' }
    )
    const zip = await JSZip.loadAsync(readFileSync(packagePath))
    zip.file('salary-output/2026-07/工资表.xlsx', '已被篡改且清单未更新')
    writeFileSync(packagePath, await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }))

    write(join(roots.dataRoot, '当前业务文件.txt'), '必须保留')
    write(join(roots.salaryOutputRoot, '2026-06', '当前工资表.xlsx'), '必须保留')

    await expect(restoreFullBackup('损坏包.ljgzbackup')).rejects.toThrow(/校验失败/)
    expect(readFileSync(join(roots.dataRoot, '当前业务文件.txt'), 'utf8')).toBe('必须保留')
    expect(readFileSync(join(roots.salaryOutputRoot, '2026-06', '当前工资表.xlsx'), 'utf8')).toBe('必须保留')
  })

  it('恢复前会自动留一份当前数据的全量备份', async () => {
    await buildPackage(
      [{ root: 'data', relativePath: 'salary-system.sqlite', content: DB_CONTENT }],
      { fileName: '恢复源.ljgzbackup' }
    )
    write(join(roots.salaryOutputRoot, '2026-06', '工资表.xlsx'), '恢复前应被备份')

    await restoreFullBackup('恢复源.ljgzbackup')

    const preRestore = readdirSync(getBackupFolder()).filter((name) => name.startsWith('恢复前全量备份-'))
    expect(preRestore).toHaveLength(1)

    // 关键点：这份保命备份本身也必须能通过恢复校验，否则等于没有退路。
    const zip = await JSZip.loadAsync(readFileSync(join(getBackupFolder(), preRestore[0])))
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    expect(manifest.files.some((file: { root: string }) => file.root === 'salary-output')).toBe(true)
    await expect(restoreFullBackup(preRestore[0])).resolves.toBeTruthy()
  })

  it('仍然拒绝无效根目录和越界路径', async () => {
    await buildPackage(
      [{ root: 'license', relativePath: 'license.key', content: 'x' }],
      { fileName: '非法根.ljgzbackup' }
    )
    await expect(restoreFullBackup('非法根.ljgzbackup')).rejects.toThrow(/无效文件根目录/)

    await buildPackage(
      [{ root: 'data', relativePath: '../外部文件.txt', content: 'x' }],
      { fileName: '越界路径.ljgzbackup' }
    )
    await expect(restoreFullBackup('越界路径.ljgzbackup')).rejects.toThrow(/越界文件路径/)

    await buildPackage(
      [{ root: 'data', relativePath: 'backups/嵌套.ljgzbackup', content: 'x' }],
      { fileName: '嵌套备份.ljgzbackup' }
    )
    await expect(restoreFullBackup('嵌套备份.ljgzbackup')).rejects.toThrow(/授权、备份库/)
  })
})
