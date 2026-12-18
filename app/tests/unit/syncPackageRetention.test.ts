import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, utimes, readFile, rm, symlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import JSZip from 'jszip'
import { cleanupExpiredSyncPackages, SYNC_PACKAGE_RETENTION_MS } from '../../src/main/services/sync/syncPackageRetention'
const state = vi.hoisted(() => ({ denied: '' }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, unlink: async (path: Parameters<typeof fs.unlink>[0]) => {
    if (path === state.denied) throw new Error('fictional delete denial')
    return fs.unlink(path)
  } }
})
let root: string
const now = Math.floor(Date.now() / 1000) * 1000
async function file(name: string, age: number, bytes: string | Buffer = 'damaged-package') {
  const path = join(root, name)
  await writeFile(path, bytes)
  await utimes(path, new Date(now - age), new Date(now - age))
  return path
}
beforeEach(async () => { state.denied = ''; root = await mkdtemp(join(tmpdir(), 'sync-retention-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
describe('R-GZ-20261018-SYNC-RETENTION', () => {
  it('deletes expired pending and rejected packages regardless of status, but not young or unrelated files', async () => {
    await mkdir(join(root, '已拒收')); await mkdir(join(root, '待清理'))
    const paths = await Promise.all(['数据包-20261001-000001.zip', '已拒收/数据包-20261001-000002(1).zip', '待清理/工资交换包-inc-test-1-2-old.ljgzpkg'].map(name => file(name, SYNC_PACKAGE_RETENTION_MS + 1)))
    const young = await file('数据包-20261001-000003.zip', SYNC_PACKAGE_RETENTION_MS)
    const unrelated = await file('backup.zip', SYNC_PACKAGE_RETENTION_MS * 2)
    const result = await cleanupExpiredSyncPackages(root, now)
    expect(result.deleted).toBe(3)
    expect(paths.map(existsSync)).toEqual([false, false, false])
    expect(existsSync(young)).toBe(true); expect(existsSync(unrelated)).toBe(true)
  })
  it('keeps expired initial packages including renamed quarantine copies', async () => {
    const zip = new JSZip(); zip.file('initial.json', '{}'); zip.file('baseline.pkg', 'payload')
    await mkdir(join(root, '已拒收'))
    const path = await file('已拒收/数据包-20261001-000004(2).zip', SYNC_PACKAGE_RETENTION_MS * 5, await zip.generateAsync({ type: 'nodebuffer' }))
    expect((await cleanupExpiredSyncPackages(root, now)).deleted).toBe(0)
    expect((await readFile(path)).length).toBeGreaterThan(0)
  })
  it('does not follow a directory link into another directory', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'sync-retention-outside-'))
    try {
      const path = join(outside, '数据包-20261001-000005.zip')
      await writeFile(path, 'old'); await utimes(path, new Date(0), new Date(0))
      await symlink(outside, join(root, '已拒收'), 'junction')
      await cleanupExpiredSyncPackages(root, now)
      expect(existsSync(path)).toBe(true)
    } finally { await rm(outside, { recursive: true, force: true }) }
  })
})

it('R-GZ-20261018-SYNC-RETENTION reports deletion failure without counting success', async () => {
  const path = await file('数据包-20261001-000006.zip', SYNC_PACKAGE_RETENTION_MS * 2)
  state.denied = path
  const result = await cleanupExpiredSyncPackages(root, now)
  expect(result.deleted).toBe(0)
  expect(result.warnings.join(' ')).toContain('fictional delete denial')
  expect(existsSync(path)).toBe(true)
})
