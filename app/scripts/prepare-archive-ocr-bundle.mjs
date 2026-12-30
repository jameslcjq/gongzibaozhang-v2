import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'

const APP_ROOT = resolve(import.meta.dirname, '..')
const SPEC_PATH = join(APP_ROOT, 'scripts', 'archive-ocr', 'archive-ocr-worker.spec')
const LAB_DIR = join(APP_ROOT, 'scripts', 'archive-lab')
const TARGET_DIR = join(APP_ROOT, 'installer', 'resources', 'archive-ocr')
const EXPECTED_CORE_SHA = '041cda8e4f2c40179aa47b48038473a0aca2d8a76a82afad7c5092ceb72fe083'

const DEFAULT_PYTHON_CANDIDATES = [
  'E:/payroll-ocr-env/Scripts/python.exe',
  'E:/工资档案采集/.venv/Scripts/python.exe'
]
const pythonExe =
  process.env.PAYROLL_ARCHIVE_OCR_PYTHON ||
  DEFAULT_PYTHON_CANDIDATES.find((candidate) => existsSync(candidate)) ||
  DEFAULT_PYTHON_CANDIDATES[0]
if (!existsSync(pythonExe)) {
  console.error(`未找到用于构建离线 OCR 运行时的 Python 环境：${pythonExe}`)
  console.error('可通过环境变量 PAYROLL_ARCHIVE_OCR_PYTHON 指定包含 pyinstaller / rapidocr_onnxruntime 的虚拟环境。')
  process.exit(1)
}

const coreSource = join(LAB_DIR, 'core.py')
const gridAdapterSource = join(LAB_DIR, 'grid_adapter.py')
const coreSha = createHash('sha256').update(readFileSync(coreSource)).digest('hex')
if (coreSha !== EXPECTED_CORE_SHA) {
  console.error(`core.py SHA-256 校验失败：期望 ${EXPECTED_CORE_SHA}，实际 ${coreSha}`)
  process.exit(1)
}

const tmpBase = join(APP_ROOT, '.tmp')
mkdirSync(tmpBase, { recursive: true })
const workRoot = mkdtempSync(join(tmpBase, 'ocr-build-'))
const buildDir = join(workRoot, 'build')
const distDir = join(workRoot, 'dist')

try {
  console.log('[prepare-archive-ocr] 正在通过 PyInstaller 构建独立离线 OCR 运行时...')
  const pyi = spawnSync(
    pythonExe,
    ['-m', 'PyInstaller', '--noconfirm', '--clean', '--workpath', buildDir, '--distpath', distDir, SPEC_PATH],
    { cwd: join(APP_ROOT, 'scripts', 'archive-ocr'), stdio: 'inherit', windowsHide: true }
  )
  if (pyi.status !== 0) {
    throw new Error(`PyInstaller 构建失败，退出码 ${pyi.status}`)
  }

  const builtDir = join(distDir, 'archive-ocr')
  const builtExe = join(builtDir, 'archive-ocr-worker.exe')
  if (!existsSync(builtExe)) {
    throw new Error(`未生成预期可执行文件：${builtExe}`)
  }

  // 将受 SHA-256 保护的 core.py 与 grid_adapter.py 原样放入可执行文件同目录
  copyFileSync(coreSource, join(builtDir, 'core.py'))
  copyFileSync(gridAdapterSource, join(builtDir, 'grid_adapter.py'))

  // 用合成表格图片对独立打包后的 archive-ocr-worker.exe 做真实离线冒烟验证（sample.py 直接向 stdout 输出 PNG 字节）
  console.log('[prepare-archive-ocr] 正在用合成表格图片验证 archive-ocr-worker.exe...')
  const gen = spawnSync(pythonExe, [join(LAB_DIR, 'sample.py')], {
    windowsHide: true,
    maxBuffer: 12 * 1024 * 1024
  })
  if (gen.status !== 0 || !gen.stdout || gen.stdout.length === 0) {
    throw new Error('生成合成测试图片失败')
  }

  const imgBytes = gen.stdout
  const imgSha = createHash('sha256').update(imgBytes).digest('hex')
  const jobId = randomUUID()
  const run = spawnSync(builtExe, [jobId], {
    input: imgBytes,
    windowsHide: true,
    timeout: 90_000,
    maxBuffer: 2 * 1024 * 1024
  })
  if (run.status !== 0) {
    throw new Error(`archive-ocr-worker.exe 冒烟失败，退出码 ${run.status}`)
  }
  const parsed = JSON.parse(run.stdout.toString('utf8'))
  if (parsed.v !== 1 || parsed.job !== jobId || parsed.sha !== imgSha || parsed.engine !== EXPECTED_CORE_SHA) {
    throw new Error('archive-ocr-worker.exe 返回协议校验失败')
  }
  if (!Array.isArray(parsed.rows) || parsed.rows.length !== 4 || parsed.headings?.length !== 24) {
    throw new Error(`archive-ocr-worker.exe 识别结果异常：rows=${parsed.rows?.length}, cols=${parsed.headings?.length}`)
  }

  // Verify the very same packaged binary can handle several framed jobs without
  // changing OCR results. A legacy executable never receives an enable marker.
  const rotated = spawnSync(pythonExe, [join(LAB_DIR, 'sample.py'), '--rotate'], {
    windowsHide: true, maxBuffer: 12 * 1024 * 1024
  })
  if (rotated.status !== 0 || !rotated.stdout?.length) throw new Error('生成旋转测试图片失败')
  const rotatedJob = randomUUID()
  const rotatedRun = spawnSync(builtExe, [rotatedJob, '--turn=2'], {
    input: rotated.stdout, windowsHide: true, timeout: 90_000, maxBuffer: 2 * 1024 * 1024
  })
  if (rotatedRun.status !== 0) throw new Error('旋转单次 OCR 校验失败')
  const rotatedParsed = JSON.parse(rotatedRun.stdout.toString('utf8'))
  if (rotatedParsed.v !== 1 || rotatedParsed.job !== rotatedJob || rotatedParsed.turn !== 2 ||
      rotatedParsed.engine !== EXPECTED_CORE_SHA || rotatedParsed.sha !== createHash('sha256').update(rotated.stdout).digest('hex')) {
    throw new Error('旋转单次 OCR 协议校验失败')
  }
  const requests = [
    { requestId: randomUUID(), job: randomUUID(), turn: null, image: imgBytes.toString('base64') },
    { requestId: randomUUID(), job: randomUUID(), turn: 2, image: rotated.stdout.toString('base64') },
    { requestId: randomUUID(), job: randomUUID(), turn: null, image: imgBytes.toString('base64') }
  ]
  const persistent = spawnSync(builtExe, ['--serve'], {
    input: requests.map(item => JSON.stringify(item)).join('\n') + '\n',
    windowsHide: true, timeout: 270_000, maxBuffer: 7 * 1024 * 1024
  })
  if (persistent.status !== 0) throw new Error('常驻 OCR 运行时执行失败')
  const frames = persistent.stdout.toString('utf8').trim().split('\n').map(line => JSON.parse(line))
  if (frames.length !== requests.length + 1 ||
      frames[0].mode !== 'persistent' || frames[0].engine !== EXPECTED_CORE_SHA || frames[0].v !== 1) {
    throw new Error('常驻 OCR 协议握手失败')
  }
  const normalize = ({ job, requestId, ...value }) => value
  for (let i = 0; i < requests.length; i++) {
    const frame = frames[i + 1]
    if (frame.requestId !== requests[i].requestId || frame.job !== requests[i].job ||
        JSON.stringify(normalize(frame)) !== JSON.stringify(normalize(i === 1 ? rotatedParsed : parsed))) {
      throw new Error('常驻 OCR 与单次 OCR 结果不一致，拒绝启用')
    }
  }
  const sourceFiles = {
    'scripts/archive-lab/core.py': join(LAB_DIR, 'core.py'),
    'scripts/archive-lab/grid_adapter.py': join(LAB_DIR, 'grid_adapter.py'),
    'scripts/archive-ocr/worker_entry.py': join(APP_ROOT, 'scripts', 'archive-ocr', 'worker_entry.py'),
    'scripts/archive-ocr/document_meta.py': join(APP_ROOT, 'scripts', 'archive-ocr', 'document_meta.py'),
    'scripts/archive-ocr/perspective_fallback.py': join(APP_ROOT, 'scripts', 'archive-ocr', 'perspective_fallback.py'),
    'scripts/archive-ocr/archive-ocr-worker.spec': SPEC_PATH
  }
  const sourceSha256 = Object.fromEntries(
    Object.entries(sourceFiles).map(([rel, full]) => [
      rel,
      createHash('sha256').update(readFileSync(full)).digest('hex')
    ])
  )
  writeFileSync(join(builtDir, 'persistent-v1.json'), JSON.stringify({
    protocol: 'jsonl-v1', engineSha256: EXPECTED_CORE_SHA,
    executableSha256: createHash('sha256').update(readFileSync(builtExe)).digest('hex'),
    gridAdapterSha256: createHash('sha256').update(readFileSync(join(builtDir, 'grid_adapter.py'))).digest('hex'),
    sourceSha256
  }, null, 2))
  console.log('[prepare-archive-ocr] 常驻协议三次合成图片结果与单次模式一致。')

  // 同盘符原子移入目标内置目录（保留 README.txt 便于仓库结构稳定）
  mkdirSync(TARGET_DIR, { recursive: true })
  for (const existing of readdirSync(TARGET_DIR)) {
    if (existing === 'README.txt') continue
    rmSync(join(TARGET_DIR, existing), { recursive: true, force: true })
  }
  const builtEntries = readdirSync(builtDir)
  for (const entry of builtEntries) {
    const src = join(builtDir, entry)
    const dest = join(TARGET_DIR, entry)
    try {
      renameSync(src, dest)
    } catch (error) {
      if (error?.code === 'EPERM' || error?.code === 'EXDEV') {
        cpSync(src, dest, { recursive: true, force: true })
      } else {
        throw error
      }
    }
  }

  const exeSizeMb = (statSync(join(TARGET_DIR, 'archive-ocr-worker.exe')).size / (1024 * 1024)).toFixed(2)
  console.log(
    `[prepare-archive-ocr] 完成！已输出 ${builtEntries.length} 项至 ${TARGET_DIR}（exe ${exeSizeMb} MiB，冒烟识别 24 列 4 行通过）`
  )
} finally {
  try {
    rmSync(workRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  } catch {
    // Windows 杀软扫描临时目录可能短暂占用句柄，忽略清理失败
  }
}
