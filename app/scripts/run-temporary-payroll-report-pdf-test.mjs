import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { build } from 'esbuild'

// 真正的 Electron/PDF 输出检查；存储测试另由 temporaryPayrollOutputService.test.ts 覆盖。
// 只使用虚构数据和新的临时目录，不初始化实际应用数据库或用户配置。
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const directory = await mkdtemp(join(tmpdir(), 'gzbz-temporary-payroll-pdf-check-'))
const entry = join(appRoot, 'scripts/temporary-payroll-report-pdf-harness.ts')
const outfile = join(directory, 'harness.cjs')
const adapterExports = {
  '../../db/connection': 'pdfTestGetDatabase as getDatabase, pdfTestGet as get, pdfTestRun as run, pdfTestRunWithLastId as runWithLastId',
  '../../config/paths': 'pdfTestUniqueOutputPath as getUniqueDataOutputPath',
  './temporaryPayrollLedgerService': 'pdfTestGetLedger as getTemporaryPayrollLedger, pdfTestResolvePeriod as resolveTemporaryPayrollLedgerPeriod'
}

try {
  await build({
    entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
    plugins: [{
      name: 'isolated-temporary-payroll-pdf-fixture',
      setup(plugin) {
        plugin.onResolve({ filter: /./ }, (args) => {
          if (args.importer.replace(/\\/g, '/').endsWith('/temporaryPayrollOutputService.ts') && Object.hasOwn(adapterExports, args.path)) {
            return { path: args.path, namespace: 'temporary-payroll-pdf-fixture' }
          }
        })
        plugin.onLoad({ filter: /./, namespace: 'temporary-payroll-pdf-fixture' }, (args) => ({
          contents: `export { ${adapterExports[args.path]} } from ${JSON.stringify(entry)}`,
          loader: 'ts', resolveDir: appRoot
        }))
      }
    }]
  })
  const env = { ...process.env, GZBZ_TEMPORARY_PAYROLL_PDF_CHECK_ROOT: directory }
  delete env.ELECTRON_RUN_AS_NODE
  // Linux root CI 才显式使用该开关；生产打印窗口的沙箱设置不受影响。
  const flags = env.GZBZ_REPORT_PDF_NO_SANDBOX === '1' ? ['--no-sandbox'] : []
  const result = spawnSync(electronPath, [...flags, outfile], {
    cwd: appRoot, env, encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 4 * 1024 * 1024
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
  if (process.exitCode === 0) {
    const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
    const extractor = process.env.GZBZ_PDFTOTEXT_PATH || 'pdftotext'
    for (const artifact of manifest.artifacts.flatMap((item) => item.previewPdfPath ? [item, { ...item, pdfPath: item.previewPdfPath }] : [item])) {
      const extracted = spawnSync(extractor, ['-raw', artifact.pdfPath, '-'], {
        encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024
      })
      if (extracted.error?.code === 'ENOENT' && !process.env.GZBZ_PDFTOTEXT_PATH && process.env.GZBZ_REPORT_PDF_REQUIRE_TEXT !== '1') {
        process.stdout.write('未找到 pdftotext：已检查真实 PDF 页数与纸张；请打开 PDF 核对文字与排版。\n')
        break
      }
      if (extracted.error) throw extracted.error
      assert.equal(extracted.status, 0, extracted.stderr)
      const text = extracted.stdout.replace(/\s/g, '')
      for (const expected of [manifest.salaryLastRowMarker, String(manifest.expectedGrossPay), String(manifest.expectedNetPay),
        '1234777.89', '1234597.89', '0012345678901234', '虚构工资资金', '虚构社保资金', '虚构公积金资金']) {
        assert(text.includes(expected), `实际 PDF 缺少 ${expected}`)
      }
      for (const label of ['单位承担合计', '公积金单位', '养老单位']) {
        assert.equal(text.includes(label), artifact.includeEmployer, `实际 PDF 的 ${label} 显隐不符`)
      }
      if (artifact.includeEmployer) assert(text.includes('319.00') && text.includes('75.00'))
      process.stdout.write(`实际 PDF 文字检查通过：${artifact.includeEmployer ? '完整' : '个人'}版本，末行、金额、账号、资金归属与单位列均一致。\n`)
    }
  }
} finally {
  await rm(outfile, { force: true })
  // 保留虚构样本 PDF、HTML 和 manifest 供目视检查；临时 Chromium profile 不入项目。
  process.stdout.write(`临时工资 PDF 检查目录：${directory}\n`)
}
