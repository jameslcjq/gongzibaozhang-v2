const { parentPort, workerData } = require('node:worker_threads')
const { createRequire } = require('node:module')
const { createHash } = require('node:crypto')
const { createReadStream, createWriteStream } = require('node:fs')
const { readdir, lstat } = require('node:fs/promises')
const { join } = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const JSZip = createRequire(workerData.requireFrom)('jszip')
const { manifest, roots, snapshot, output, limits, backupExtensions } = workerData

async function run() {
  const zip = new JSZip()
  const files = manifest.files
  let total = 0
  async function add(root, relativePath, path) {
    if (/^[a-zA-Z]:/.test(relativePath) || relativePath.includes('\\') ||
        relativePath.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('无效的备份附件路径')
    const before = await lstat(path)
    if (!before.isFile()) throw new Error('备份附件已更换')
    total += before.size
    // JSZip emits classic ZIP. Never publish wrapped offsets or counts.
    if (before.size > limits.maxEntryBytes || total >= Math.min(limits.maxTotalBytes, 0xffffffff) ||
        files.length + 2 >= Math.min(65535, limits.maxEntries)) throw new Error('备份超出当前 ZIP 格式容量')
    const entry = { root, relativePath, zipPath: root + '/' + relativePath, sizeBytes: before.size, sha256: '' }
    files.push(entry)
    async function* chunks() {
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of createReadStream(path)) {
        size += chunk.length
        if (size > before.size) throw new Error('备份过程中附件大小发生变化')
        hash.update(chunk)
        yield chunk
      }
      const after = await lstat(path)
      if (!after.isFile() || size !== before.size || before.ino !== after.ino ||
          before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('备份过程中附件已更换')
      entry.sha256 = hash.digest('hex')
    }
    zip.file(entry.zipPath, Readable.from(chunks(), { objectMode: false }), {
      binary: true, date: before.mtime, createFolders: false
    })
  }
  async function walk(spec, dir, prefix = '') {
    const children = await readdir(dir, { withFileTypes: true }).catch(error => {
      if (!prefix && error.code === 'ENOENT') return []
      throw error
    })
    for (const child of children) {
      const lower = child.name.toLowerCase()
      if (!prefix && spec.excludeRootNames?.has(lower)) continue
      const source = join(dir, child.name)
      if (child.isDirectory()) await walk(spec, source, prefix + child.name + '/')
      else if (child.isFile() && !spec.excludeFileNames?.has(lower) &&
               !backupExtensions.some(ext => lower.endsWith(ext))) {
        await add(spec.key, prefix + child.name, source)
      }
    }
  }
  await add('data', 'salary-system.sqlite', snapshot)
  for (const root of roots) await walk(root, root.path)
  const count = key => files.filter(entry => entry.root === key).length
  manifest.contains = { database: true, dataFiles: count('data'), importFiles: count('import'),
    exchangeFiles: count('exchange'), salaryOutputFiles: count('salary-output'), dataOutputFiles: count('data-output') }
  // Streams are consumed in insertion order, including the final manifest.
  async function* manifestBytes() {
    if (files.some(entry => !entry.sha256)) throw new Error('附件摘要尚未生成')
    const data = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
    if (data.length > 16 * 1024 * 1024) throw new Error('全量备份包清单过大')
    yield data
  }
  zip.file('manifest.json', Readable.from(manifestBytes(), { objectMode: false }), { binary: true })
  await pipeline(zip.generateNodeStream({ type: 'nodebuffer', compression: 'STORE', streamFiles: true }),
    createWriteStream(output, { flags: 'wx', flush: true }))
  if ((await lstat(output)).size >= Math.min(limits.maxArchiveBytes, 0xffffffff)) throw new Error('备份超出当前 ZIP 格式容量')
}
run().then(() => parentPort.postMessage({ ok: true }), error => parentPort.postMessage({ error: error.message }))
