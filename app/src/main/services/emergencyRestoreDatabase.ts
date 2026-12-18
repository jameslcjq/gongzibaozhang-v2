import { createRequire } from 'node:module'
import type { Database } from 'better-sqlite3'

/** 仅打开临时解压的候选数据库；不初始化、不迁移、不触碰当前库。 */
export function inspectEmergencyRestoreDatabase(filePath: string): { unitImportCode: string; unitFullName: string } {
  const require = createRequire(import.meta.url)
  const Sqlite = require('better-sqlite3') as new (path: string, options: { readonly: boolean; fileMustExist: boolean }) => Database
  const database = new Sqlite(filePath, { readonly: true, fileMustExist: true })
  try {
    const checks = database.pragma('integrity_check') as Array<{ integrity_check: string }>
    if (checks.length !== 1 || checks[0].integrity_check !== 'ok') throw new Error('备份数据库完整性检查失败')
    const row = database.prepare("SELECT value FROM app_settings WHERE key = 'unit'").get() as { value: string } | undefined
    const unit: unknown = JSON.parse(row?.value ?? 'null')
    if (!unit || typeof unit !== 'object' ||
      !('unitImportCode' in unit) || typeof unit.unitImportCode !== 'string' || !unit.unitImportCode.trim() ||
      !('unitFullName' in unit) || typeof unit.unitFullName !== 'string' || !unit.unitFullName.trim()) {
      throw new Error('备份缺少明确单位名称或代码，不能应急恢复')
    }
    return { unitImportCode: unit.unitImportCode, unitFullName: unit.unitFullName }
  } finally {
    database.close()
  }
}
