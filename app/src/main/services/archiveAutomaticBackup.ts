import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { ARCHIVE_BACKUP_EXTENSION, createArchiveOfflineBackup } from './archiveBackup'

const SETTING_KEY = 'local.archive-auto-backup-version'
type Options = { sourceDbPath: string; originalsRoot: string; backupRoot: string; instanceId: string; forbiddenRoots: readonly string[] }

/** 只备份业务变动，不因查看原图、探测状态或自动轮询无限生成备份。 */
export async function runAutomaticArchiveBackup(db: Database, options: Options):
  Promise<{status: 'empty' | 'unchanged' | 'saved'; savedAt?: string}> {
  const count = (db.prepare('SELECT count(*) AS n FROM archive_pages').get() as {n:number}).n
  if (!count) return { status: 'empty' }
  const activity = db.prepare("SELECT unit_id,activity_id FROM archive_activity WHERE action <> 'view_original' ORDER BY rowid").all()
  const jobs = db.prepare("SELECT unit_id,target_ref,payload_json,status FROM archive_jobs WHERE job_kind IN ('hub_sync','ocr','batch_import') ORDER BY unit_id,target_ref,job_id").all()
  const version = createHash('sha256').update(JSON.stringify([count,activity,jobs])).digest('hex')
  const dir = join(options.backupRoot, '工资档案自动备份')
  mkdirSync(dir, { recursive: true })
  const previous = db.prepare('SELECT value FROM app_settings WHERE key=?').get(SETTING_KEY) as {value:string}|undefined
  let saved = {} as {version?:string; name?:string; savedAt?:string}
  try { if (previous) saved=JSON.parse(previous.value) } catch { /* regenerate */ }
  if (saved.version === version && saved.name && /^auto-archive-[0-9TZ-]+\.ljarchive$/i.test(saved.name) && existsSync(join(dir,saved.name))) {
    return { status: 'unchanged', savedAt: saved.savedAt }
  }
  const savedAt = new Date().toISOString()
  const name = 'auto-archive-' + savedAt.replace(/[:.]/g,'-') + '.' + ARCHIVE_BACKUP_EXTENSION
  // 使用一致的 SQLite 快照，不长时间独占业务操作。原件以哈希不可变保存。
  const staging=mkdtempSync(join(dir,'.snapshot-'))
  try{
    const snapshot=join(staging,'archive-source.sqlite')
    await db.backup(snapshot)
    await createArchiveOfflineBackup({ sourceDbPath: snapshot, originalsRoot: options.originalsRoot,
      outputFilePath: join(dir,name), instanceId: options.instanceId, forbiddenRoots: options.forbiddenRoots })
  }finally{rmSync(staging,{recursive:true,force:true})}
  db.prepare("INSERT INTO app_settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP")
    .run(SETTING_KEY, JSON.stringify({version,name,savedAt}))
  // 只回收程序自己新建的自动备份，保留最近三代；手工及历史备份不受影响。
  const auto = readdirSync(dir,{withFileTypes:true}).filter(e=>e.isFile() && /^auto-archive-[0-9TZ-]+\.ljarchive$/i.test(e.name))
    .map(e=>({name:e.name,time:statSync(join(dir,e.name)).mtimeMs})).sort((a,b)=>b.time-a.time)
  for (const old of auto.slice(3)) { try { unlinkSync(join(dir,old.name)) } catch { /* 保留旧备份 */ } }
  return {status:'saved',savedAt}
}
