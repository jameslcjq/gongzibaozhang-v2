import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, parse, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(__dirname, '..')
const RELEASE_DIR = process.env.LAOJIU_RELEASE_DIR || join(APP_ROOT, 'release')
const TOOLS_DIR = process.env.LAOJIU_TOOLS_DIR || 'D:\\tools'

const isCopy2 = process.argv.includes('--copy2')
const pkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8'))
const version = process.env.LAOJIU_RELEASE_VERSION || pkg.version
const prefix = isCopy2 ? '老九工资报账系统2安装包-' : '老九工资报账系统安装包-'
const exeName = `${prefix}${version}.exe`
const blockmapName = `${exeName}.blockmap`

const srcExe = join(RELEASE_DIR, exeName)
const srcBlockmap = join(RELEASE_DIR, blockmapName)

if (!existsSync(srcExe)) {
  console.error(`[publish-installer] 未找到刚生成的安装包：${srcExe}`)
  process.exit(1)
}

if (process.platform !== 'win32' || (!process.env.LAOJIU_TOOLS_DIR && !existsSync(parse(TOOLS_DIR).root))) {
  console.log(`[publish-installer] 当前环境无 ${TOOLS_DIR}，跳过归档移动。`)
  process.exit(0)
}

mkdirSync(TOOLS_DIR, { recursive: true })

function stageAndVerifyFile(src, dest) {
  const expectedSize = statSync(src).size
  if (expectedSize <= 0) {
    throw new Error(`源文件为空：${src}`)
  }
  const tmpDest = `${dest}.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    copyFileSync(src, tmpDest)
    if (!existsSync(tmpDest) || statSync(tmpDest).size !== expectedSize) {
      throw new Error(`复制校验失败（字节数不一致）：${dest}`)
    }
    renameSync(tmpDest, dest)
    if (!existsSync(dest) || statSync(dest).size !== expectedSize) {
      throw new Error(`目标文件落位校验失败：${dest}`)
    }
  } catch (error) {
    if (existsSync(tmpDest)) {
      try { unlinkSync(tmpDest) } catch { /* ignore */ }
    }
    throw error
  }
  return expectedSize
}

const destExe = join(TOOLS_DIR, exeName)
const destBlockmap = join(TOOLS_DIR, blockmapName)
const hasBlockmap = existsSync(srcBlockmap)

// 先将新安装包及配套 blockmap 落位并校验，确认完整后再删除源产物与同实例旧包。
stageAndVerifyFile(srcExe, destExe)
if (hasBlockmap) {
  stageAndVerifyFile(srcBlockmap, destBlockmap)
}

// 源产物在目标校验通过后再清理（保持原移动语义）。
try { unlinkSync(srcExe) } catch (err) {
  console.warn(`[publish-installer] 清理源安装包失败 ${srcExe}: ${err?.message ?? err}`)
}
if (hasBlockmap) {
  try { unlinkSync(srcBlockmap) } catch (err) {
    console.warn(`[publish-installer] 清理源 blockmap 失败 ${srcBlockmap}: ${err?.message ?? err}`)
  }
}

// 仅清理目标目录中当前实例的旧安装包及 blockmap（保留刚发布的新版本与其他实例）。
const keepNames = new Set([exeName, blockmapName])
const removed = []
for (const name of readdirSync(TOOLS_DIR)) {
  if (!name.startsWith(prefix)) continue
  if (!name.endsWith('.exe') && !name.endsWith('.exe.blockmap')) continue
  if (keepNames.has(name)) continue
  try {
    unlinkSync(join(TOOLS_DIR, name))
    removed.push(name)
  } catch (err) {
    console.warn(`[publish-installer] 跳过无法删除的旧文件 ${name}: ${err?.message ?? err}`)
  }
}

if (removed.length) {
  console.log(`[publish-installer] 已删除旧版本：${removed.join('、')}`)
}
console.log(`[publish-installer] 已验证并发布到：${destExe}`)
