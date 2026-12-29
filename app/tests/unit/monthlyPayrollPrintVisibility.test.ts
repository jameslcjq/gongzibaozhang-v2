import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { inflateSync } from 'node:zlib'
import { compileStyle, parse } from '@vue/compiler-sfc'
import electronPath from 'electron'
import { buildSync } from 'esbuild'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib'
import { expect, it } from 'vitest'

function inflateStream(stream: PDFRawStream): string {
  const bytes = stream.getContents()
  const filter = stream.dict.get(PDFName.of('Filter'))
  const isFlate =
    (filter instanceof PDFName && filter === PDFName.of('FlateDecode')) ||
    (filter instanceof PDFArray && filter.asArray().some((f) => f === PDFName.of('FlateDecode')))
  return (isFlate ? inflateSync(bytes) : Buffer.from(bytes)).toString('latin1')
}

function parseToUnicodeCMap(cmapText: string): Map<string, string> {
  const map = new Map<string, string>()
  const decodeUtf16BeHex = (hex: string): string => {
    let out = ''
    for (let i = 0; i + 4 <= hex.length; i += 4) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16))
    }
    return out
  }
  for (const match of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const line of match[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(line[1].toUpperCase(), decodeUtf16BeHex(line[2]))
    }
  }
  for (const match of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const line of match[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const start = parseInt(line[1], 16)
      const end = parseInt(line[2], 16)
      const width = line[1].length
      let target = parseInt(line[3], 16)
      for (let code = start; code <= end; code += 1, target += 1) {
        map.set(code.toString(16).toUpperCase().padStart(width, '0'), String.fromCharCode(target))
      }
    }
  }
  return map
}

function extractPdfPagesText(doc: PDFDocument): string[] {
  const pages = doc.getPages()
  return pages.map((page) => {
    const fontMaps = new Map<string, Map<string, string>>()
    const resources = page.node.Resources()
    const fonts = resources?.lookupMaybe(PDFName.of('Font'), PDFDict)
    if (fonts) {
      for (const [fontName, fontObj] of fonts.entries()) {
        const fontDict = doc.context.lookupMaybe(fontObj, PDFDict)
        const toUnicode = fontDict?.lookupMaybe(PDFName.of('ToUnicode'), PDFRawStream)
        if (toUnicode) {
          fontMaps.set(fontName.decodeText(), parseToUnicodeCMap(inflateStream(toUnicode)))
        }
      }
    }
    const contents = page.node.get(PDFName.of('Contents'))
    const streamRefs: PDFRawStream[] = []
    if (contents instanceof PDFRef) {
      const s = doc.context.lookup(contents)
      if (s instanceof PDFRawStream) streamRefs.push(s)
      else if (s instanceof PDFArray) {
        for (const item of s.asArray()) {
          const inner = doc.context.lookup(item)
          if (inner instanceof PDFRawStream) streamRefs.push(inner)
        }
      }
    } else if (contents instanceof PDFRawStream) {
      streamRefs.push(contents)
    } else if (contents instanceof PDFArray) {
      for (const item of contents.asArray()) {
        const inner = doc.context.lookup(item)
        if (inner instanceof PDFRawStream) streamRefs.push(inner)
      }
    }

    let currentFont = ''
    let text = ''
    for (const stream of streamRefs) {
      const content = inflateStream(stream)
      const tokens = content.match(/\/[^\s/\[\]()<>]+\s+[\d.]+\s+Tf|\[[\s\S]*?\]\s*TJ|<[0-9A-Fa-f]+>\s*Tj|\((?:\\.|[^\\)])*\)\s*Tj/g) ?? []
      for (const token of tokens) {
        const tf = /^\/([^\s]+)\s+[\d.]+\s+Tf$/.exec(token)
        if (tf) {
          currentFont = tf[1]
          continue
        }
        const cmap = fontMaps.get(currentFont)
        const decodeHex = (hex: string) => {
          const upper = hex.toUpperCase()
          if (!cmap || cmap.size === 0) return Buffer.from(upper, 'hex').toString('latin1')
          const keyLen = cmap.keys().next().value?.length ?? 4
          let out = ''
          for (let i = 0; i + keyLen <= upper.length; i += keyLen) {
            out += cmap.get(upper.slice(i, i + keyLen)) ?? ''
          }
          return out
        }
        if (token.endsWith('TJ')) {
          for (const part of token.matchAll(/<([0-9A-Fa-f]+)>|\((?:\\.|[^\\)])*\)/g)) {
            if (part[1]) text += decodeHex(part[1])
            else text += part[0].slice(1, -1)
          }
        } else if (token.startsWith('<')) {
          const hex = token.slice(1, token.indexOf('>'))
          text += decodeHex(hex)
        } else if (token.startsWith('(')) {
          text += token.slice(1, token.lastIndexOf(')'))
        }
      }
    }
    return text
  })
}

// R-GZ-20261017-01 & 第五批（10）:
// 1) 状态提示只在屏幕显示，不进入凭证或报表的打印内容；
// 2) 使用 pdf-lib 解码同一份 Electron 生成的 PDF（无 pdf-parse bad XRef entry 兼容问题），
//    并核验报表与凭证均严格为 1 页（无白纸尾页）且逐页渲染非空。
it('keeps status visible on screen, excludes it from report and voucher PDFs, and prevents trailing blank voucher page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gongzi-print-visibility-'))
  try {
    const source = readFileSync(resolve('src/renderer/src/components/MonthlyPayrollPage.vue'), 'utf8')
    const { descriptor } = parse(source)
    const styles = descriptor.styles.map(style => {
      const result = compileStyle({ source: style.content, filename: 'MonthlyPayrollPage.vue', id: 'data-v-print-test', scoped: style.scoped })
      expect(result.errors).toEqual([])
      return result.code
    }).join('\n')
    const guidance = descriptor.template!.content.match(/<section class="guidance-bar">[\s\S]*?<\/section>/)?.[0]
    expect(guidance).toBeTruthy()
    const html = `<style>${styles}</style><section class="monthly-page">
      ${guidance!.replace(/{{[\s\S]*?}}/g, 'STATUS_SHOULD_NOT_PRINT')}
      <section class="report-view"><div class="print-page"><div class="print-area">REPORT_TITLE_KEEP<br>REPORT_AMOUNT_12345</div></div></section>
    </section><script>document.querySelectorAll('*').forEach(el => el.setAttribute('data-v-print-test', ''))</script>`
    writeFileSync(join(dir, 'fixture.html'), html)
    writeFileSync(join(dir, 'harness.cjs'), `
      const { app, BrowserWindow } = require('electron');
      app.disableHardwareAcceleration();
      const fs = require('node:fs');
      const path = require('node:path');
      app.setPath('userData', path.join(__dirname, 'profile'));
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
        await win.loadFile(path.join(__dirname, 'fixture.html'));
        const visible = await win.webContents.executeJavaScript("getComputedStyle(document.querySelector('.guidance-bar')).display !== 'none'");
        fs.writeFileSync(path.join(__dirname, 'screen.json'), JSON.stringify({ visible }));
        const reportPdf = await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true });
        fs.writeFileSync(path.join(__dirname, 'report.pdf'), reportPdf);
        const reportPng = (await win.webContents.capturePage()).toPNG();
        fs.writeFileSync(path.join(__dirname, 'report.png'), reportPng);
        await win.webContents.executeJavaScript("document.querySelector('.print-page').className = 'voucher-page'; document.querySelector('.print-area').className = 'voucher-content'");
        const voucherPdf = await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true });
        fs.writeFileSync(path.join(__dirname, 'voucher.pdf'), voucherPdf);
        const voucherPng = (await win.webContents.capturePage()).toPNG();
        fs.writeFileSync(path.join(__dirname, 'voucher.png'), voucherPng);
        win.destroy(); app.quit();
      }).catch(error => { console.error(error); app.exit(1); });
    `)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 45_000 })
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'screen.json'), 'utf8')).visible).toBe(true)

    for (const name of ['report', 'voucher'] as const) {
      const pdfBytes = readFileSync(join(dir, `${name}.pdf`))
      const doc = await PDFDocument.load(pdfBytes)
      // 报表与单张凭证均严格输出 1 页，杜绝凭证白纸尾页
      expect(doc.getPageCount(), `${name} 页数应为 1`).toBe(1)
      const pageTexts = extractPdfPagesText(doc)
      expect(pageTexts).toHaveLength(1)
      expect(pageTexts[0], `${name} 文本应包含标题`).toContain('REPORT_TITLE_KEEP')
      expect(pageTexts[0], `${name} 文本应包含金额`).toContain('REPORT_AMOUNT_12345')
      expect(pageTexts[0], `${name} 文本不应包含状态条`).not.toContain('STATUS_SHOULD_NOT_PRINT')
      // 逐页渲染截图非空
      expect(readFileSync(join(dir, `${name}.png`)).length, `${name} 渲染图像应非空`).toBeGreaterThan(500)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

function extractPdfPageTextPositionsMm(doc: PDFDocument): Array<Array<{ text: string; xMm: number; yMm: number }>> {
  const ptToMm = 25.4 / 72
  type Mat = [number, number, number, number, number, number]
  const mul = (m1: Mat, m2: Mat): Mat => [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ]
  return doc.getPages().map((page) => {
    const pageHeightPt = page.getHeight()
    const fontMaps = new Map<string, Map<string, string>>()
    const resources = page.node.Resources()
    const fonts = resources?.lookupMaybe(PDFName.of('Font'), PDFDict)
    if (fonts) {
      for (const [fontName, fontObj] of fonts.entries()) {
        const fontDict = doc.context.lookupMaybe(fontObj, PDFDict)
        const toUnicode = fontDict?.lookupMaybe(PDFName.of('ToUnicode'), PDFRawStream)
        if (toUnicode) fontMaps.set(fontName.decodeText(), parseToUnicodeCMap(inflateStream(toUnicode)))
      }
    }
    const contents = page.node.get(PDFName.of('Contents'))
    const streamRefs: PDFRawStream[] = []
    if (contents instanceof PDFRef) {
      const s = doc.context.lookup(contents)
      if (s instanceof PDFRawStream) streamRefs.push(s)
      else if (s instanceof PDFArray) {
        for (const item of s.asArray()) {
          const inner = doc.context.lookup(item)
          if (inner instanceof PDFRawStream) streamRefs.push(inner)
        }
      }
    } else if (contents instanceof PDFRawStream) streamRefs.push(contents)
    else if (contents instanceof PDFArray) {
      for (const item of contents.asArray()) {
        const inner = doc.context.lookup(item)
        if (inner instanceof PDFRawStream) streamRefs.push(inner)
      }
    }

    const items: Array<{ text: string; xMm: number; yMm: number }> = []
    let ctm: Mat = [1, 0, 0, 1, 0, 0]
    const stack: Mat[] = []
    let tm: Mat = [1, 0, 0, 1, 0, 0]
    let currentFont = ''
    let runText = ''
    let runStart: { xMm: number; yMm: number } | null = null
    const flushRun = () => {
      if (runText.trim() && runStart) {
        items.push({ text: runText, xMm: runStart.xMm, yMm: runStart.yMm })
      }
      runText = ''
      runStart = null
    }
    for (const stream of streamRefs) {
      const content = inflateStream(stream)
      const tokens = content.match(
        /\bq\b|\bQ\b|\bBT\b|\bET\b|[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+(?:cm|Tm)|[+-]?\d*\.?\d+\s+[+-]?\d*\.?\d+\s+Td|\/[^\s/\[\]()<>]+\s+[\d.]+\s+Tf|\[[\s\S]*?\]\s*TJ|<[0-9A-Fa-f]+>\s*Tj|\((?:\\.|[^\\)])*\)\s*Tj/g
      ) ?? []
      for (const token of tokens) {
        if (token === 'q') { stack.push([...ctm]); continue }
        if (token === 'Q') { ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0]; continue }
        if (token === 'BT') { flushRun(); tm = [1, 0, 0, 1, 0, 0]; continue }
        if (token === 'ET') { flushRun(); continue }
        if (token.endsWith('cm')) {
          const nums = token.split(/\s+/).slice(0, 6).map(Number) as Mat
          ctm = mul(ctm, nums)
          continue
        }
        if (token.endsWith('Tm')) {
          flushRun()
          tm = token.split(/\s+/).slice(0, 6).map(Number) as Mat
          continue
        }
        if (token.endsWith('Td')) {
          const [tx, ty] = token.split(/\s+/).slice(0, 2).map(Number)
          if (Math.abs(ty) > 1) flushRun()
          tm = mul(tm, [1, 0, 0, 1, tx, ty])
          continue
        }
        const tf = /^\/([^\s]+)\s+[\d.]+\s+Tf$/.exec(token)
        if (tf) { currentFont = tf[1]; continue }
        const cmap = fontMaps.get(currentFont)
        const decodeHex = (hex: string) => {
          const upper = hex.toUpperCase()
          if (!cmap || cmap.size === 0) return Buffer.from(upper, 'hex').toString('latin1')
          const keyLen = cmap.keys().next().value?.length ?? 4
          let out = ''
          for (let i = 0; i + keyLen <= upper.length; i += keyLen) {
            out += cmap.get(upper.slice(i, i + keyLen)) ?? ''
          }
          return out
        }
        let chunk = ''
        if (token.endsWith('TJ')) {
          for (const part of token.matchAll(/<([0-9A-Fa-f]+)>|\((?:\\.|[^\\)])*\)/g)) {
            chunk += part[1] ? decodeHex(part[1]) : part[0].slice(1, -1)
          }
        } else if (token.startsWith('<')) {
          chunk = decodeHex(token.slice(1, token.indexOf('>')))
        } else if (token.startsWith('(')) {
          chunk = token.slice(1, token.lastIndexOf(')'))
        }
        if (chunk) {
          if (!runStart) {
            const combined = mul(ctm, tm)
            runStart = {
              xMm: combined[4] * ptToMm,
              yMm: (pageHeightPt - combined[5]) * ptToMm
            }
          }
          runText += chunk
        }
      }
      flushRun()
    }
    return items
  })
}

it('发版复核P1: 报销凭证在推荐偏移(+10mm,+10mm,1.1x)与多行/多位数附件下保持1:1纸面坐标且不裁切金额与末行', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gongzi-voucher-clip-'))
  try {
    const source = readFileSync(resolve('src/renderer/src/components/MonthlyPayrollPage.vue'), 'utf8')
    const { descriptor } = parse(source)
    const styles = descriptor.styles.map(style => {
      const result = compileStyle({ source: style.content, filename: 'MonthlyPayrollPage.vue', id: 'data-v-voucher-test', scoped: style.scoped })
      expect(result.errors).toEqual([])
      return result.code
    }).join('\n')

    const salaryLines = [
      '在职基本工资 123456.78', '绩效工资 45678.90', '岗位津贴 12345.00', '生活补贴 9876.50',
      '农村补贴 2345.00', '补发工资 3456.78', '退休房补 4567.00', '遗属补助 1234.00',
      '扣养老 5678.90', '扣医保 2345.67', '扣公积金 6789.00', '合计实发 190000.00'
    ]
    const insuranceLines = [
      '单位养老保险 1000', '个人养老保险 1000', '单位职业年金 1000', '个人职业年金 1000',
      '单位医疗保险 1000', '个人医疗保险 1000', '单位大额医疗 1000', '个人大额医疗 1000',
      '单位工伤保险 1000', '单位失业保险 1000', '单位住房公积金 1000', '补缴养老保险 1000',
      '个税1000', '合计13000'
    ]

    // 与 MonthlyPayrollPage.vue 中 computeVoucherUsageLayout / voucherTotalPagesStyle 一致
    const computeUsageStyle = (lines: string[], offsetX: number, offsetY: number, fontScale: number) => {
      const baseFontPt = 10.5 * fontScale
      const availWidthMm = Math.max(12, 229 - 180.34 - offsetX)
      const availHeightMm = Math.max(12, 130.5 - 70.35 - offsetY)
      const ptToMm = 25.4 / 72
      const maxEm = Math.max(...lines.map((line) => [...line].reduce((s, ch) => s + (ch.charCodeAt(0) > 127 ? 1 : 0.56), 0)), 1)
      const idealPt = Math.min(baseFontPt, availHeightMm / (lines.length * 1.04 * ptToMm), availWidthMm / (maxEm * ptToMm))
      const fontSizePt = Math.max(6.2, Math.floor(idealPt * 10) / 10)
      const lineHeight = fontSizePt < baseFontPt ? 1.03 : 1.08
      return `font-size:${fontSizePt}pt;line-height:${lineHeight};width:${availWidthMm.toFixed(2)}mm;height:auto;`
    }
    const computePagesStyle = (pages: number, offsetX: number, fontScale: number) => {
      const baseFontPt = 10.5 * fontScale
      const availWidthMm = Math.max(4, 229.5 - 215.34 - offsetX)
      const ptToMm = 25.4 / 72
      const fitPt = availWidthMm / (Math.max(1, String(pages).length) * 0.56 * ptToMm)
      const fontSizePt = Math.max(6.5, Math.min(baseFontPt, Math.floor(fitPt * 10) / 10))
      return `font-size:${fontSizePt}pt;width:auto;`
    }

    const html = `<style>${styles}</style>
      <section class="monthly-page"><section class="report-view"><div class="voucher-stack">
        <article class="voucher-page salary-voucher" style="--voucher-offset-x:10mm;--voucher-offset-y:10mm;--voucher-font-scale:1.1">
          <span class="voucher-item unit-name" data-field="单位名称">测试学校</span>
          <span class="voucher-item voucher-year">2026</span>
          <span class="voucher-item amount-number reimburse-number">190,000.00</span>
          <span class="voucher-item amount-number order-number" data-field="支票金额（小写）">190,000.00</span>
          <span class="voucher-item voucher-total-pages" data-field="附件张数" style="${computePagesStyle(128, 10, 1.1)}">128</span>
          <span class="voucher-item voucher-usage-print" style="${computeUsageStyle(salaryLines, 10, 10, 1.1)}">${salaryLines.join('\n')}</span>
        </article>
        <article class="voucher-page" style="--voucher-offset-x:10mm;--voucher-offset-y:10mm;--voucher-font-scale:1.1">
          <span class="voucher-item unit-name" data-field="单位名称">测试学校</span>
          <span class="voucher-item voucher-year">2026</span>
          <span class="voucher-item amount-number reimburse-number">13,000.00</span>
          <span class="voucher-item voucher-total-pages" data-field="附件张数" style="${computePagesStyle(17, 10, 1.1)}">17</span>
          <span class="voucher-item voucher-usage-print" style="${computeUsageStyle(insuranceLines, 10, 10, 1.1)}">${insuranceLines.join('\n')}</span>
        </article>
        <article class="voucher-page" style="--voucher-offset-x:20mm;--voucher-offset-y:10mm;--voucher-font-scale:1.1">
          <span class="voucher-item unit-name" data-field="单位名称">测试学校</span>
          <span class="voucher-item voucher-year">2026</span>
          <span class="voucher-item amount-number reimburse-number">13,000.00</span>
          <span class="voucher-item voucher-total-pages" data-field="附件张数" style="${computePagesStyle(17, 20, 1.1)}">17</span>
          <span class="voucher-item voucher-usage-print" style="${computeUsageStyle(insuranceLines, 20, 10, 1.1)}">${insuranceLines.join('\n')}</span>
        </article>
      </div></section></section>
      <script>document.querySelectorAll('*').forEach(el => el.setAttribute('data-v-voucher-test', ''))</script>`
    // 使用生产检查函数在 Chromium 中测量文字。保留第 3 页越界样张作坐标对照，
    // 直接生成 PDF 仅用于测试，实际打印入口必须拒绝这页。
    buildSync({
      entryPoints: [resolve('src/renderer/src/monthly-payroll/voucherPrintBounds.ts')],
      bundle: true, globalName: 'bounds', outfile: join(dir, 'bounds.js')
    })
    writeFileSync(join(dir, 'check.js'), `
      (async () => {
        await document.fonts.ready
        const stack = document.querySelector('.voucher-stack')
        const [salary, insurance] = stack.querySelectorAll('.voucher-page')
        const check = pages => {
          try { bounds.assertVoucherPrintBounds(stack, 3, pages); return 'OK' }
          catch (error) { return error.message }
        }
        const results = { selected: check([1, 2]), all: check() }
        salary.style.setProperty('--voucher-offset-x', '12mm')
        results.threeDigits = check([1])
        insurance.style.setProperty('--voucher-offset-x', '12mm')
        results.twoDigits = check([2])
        insurance.querySelector('.voucher-total-pages').textContent = '7'
        insurance.style.setProperty('--voucher-offset-x', '15mm')
        results.oneDigit = check([2])
        salary.style.setProperty('--voucher-offset-x', '10mm')
        const order = salary.querySelector('.order-number')
        for (const y of [10, 20, 25]) {
          salary.style.setProperty('--voucher-offset-y', y + 'mm')
          results['bottom' + y] = check([1])
        }
        salary.style.setProperty('--voucher-offset-y', '10mm')
        order.textContent = ''
        order.style.left = '250mm'
        results.empty = check([1])
        const unit = salary.querySelector('.unit-name')
        unit.textContent = '超长单位名称'.repeat(20)
        results.longText = check([1])
        return results
      })()
    `)
    writeFileSync(join(dir, 'fixture.html'), html)
    writeFileSync(join(dir, 'harness.cjs'), `
      const { app, BrowserWindow } = require('electron');
      app.disableHardwareAcceleration();
      const fs = require('node:fs');
      const path = require('node:path');
      app.setPath('userData', path.join(__dirname, 'profile'));
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
        await win.loadFile(path.join(__dirname, 'fixture.html'));
        const metrics = await win.webContents.executeJavaScript(\`
          Array.from(document.querySelectorAll('.voucher-page')).map(page => {
            const pr = page.getBoundingClientRect();
            const ur = page.querySelector('.voucher-usage-print').getBoundingClientRect();
            const tr = page.querySelector('.voucher-total-pages').getBoundingClientRect();
            return {
              fitsRight: ur.right <= pr.right + 1,
              fitsBottom: ur.bottom <= pr.bottom + 1,
              pagesFitsRight: tr.right <= pr.right + 1
            };
          })
        \`);
        fs.writeFileSync(path.join(__dirname, 'metrics.json'), JSON.stringify(metrics));
        fs.writeFileSync(path.join(__dirname, 'vouchers.pdf'), await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }));
        const guard = fs.readFileSync(path.join(__dirname, 'bounds.js'), 'utf8');
        const check = fs.readFileSync(path.join(__dirname, 'check.js'), 'utf8');
        const results = await win.webContents.executeJavaScript(guard + ';' + check);
        fs.writeFileSync(path.join(__dirname, 'bounds.json'), JSON.stringify(results));
        win.destroy(); app.quit();
      }).catch(error => { console.error(error); app.exit(1); });
    `)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 45_000 })
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)

    const metrics = JSON.parse(readFileSync(join(dir, 'metrics.json'), 'utf8')) as Array<{ fitsRight: boolean; fitsBottom: boolean; pagesFitsRight: boolean }>
    const bounds = JSON.parse(readFileSync(join(dir, 'bounds.json'), 'utf8'))
    expect(bounds.selected).toBe('OK')
    expect(bounds.all).toMatch(/第 3 页.*附件张数.*右边界.*横向偏移/)
    for (const key of ['threeDigits', 'twoDigits', 'oneDigit']) {
      expect(bounds[key], key).toMatch(/附件张数.*右边界.*已停止打印.*横向偏移/)
    }
    expect(bounds.bottom10).toBe('OK')
    for (const key of ['bottom20', 'bottom25']) {
      expect(bounds[key], key).toMatch(/支票金额.*下边界.*已停止打印.*纵向偏移/)
    }
    expect(bounds.empty).toBe('OK')
    expect(bounds.longText).toContain('单位名称')
    expect(metrics).toHaveLength(3)
    expect(metrics[0].fitsRight && metrics[0].fitsBottom && metrics[0].pagesFitsRight).toBe(true)
    expect(metrics[1].fitsRight && metrics[1].fitsBottom && metrics[1].pagesFitsRight).toBe(true)

    const doc = await PDFDocument.load(readFileSync(join(dir, 'vouchers.pdf')))
    // 三张凭证严格输出 3 页，无白纸尾页
    expect(doc.getPageCount()).toBe(3)
    const texts = extractPdfPagesText(doc)
    // 第 1 页（12 行工资 + 3 位附件数 128）：首行、末行、长金额与多位数附件完整可读
    expect(texts[0]).toContain('123456.78')
    expect(texts[0]).toContain('190000.00')
    expect(texts[0]).toContain('128')
    // 第 2 页（14 行保险 + 附件数 17）：末两行个税1000与合计13000完整
    expect(texts[1]).toContain('1000')
    expect(texts[1]).toContain('13000')
    expect(texts[1]).toContain('17')

    // 校验实际 PDF 纸面坐标无整页缩放：
    // 第 2 页 (+10mm,+10mm): 年份 2026 左约 132.8mm，首笔 13,000.00 左约 154.65mm，附件数 17 左约 225.34mm
    // 第 3 页 (+20mm,+10mm): X 偏移增加 10mm，实际 PDF 坐标精确右移 10mm 且 Y 不漂移
    const positions = extractPdfPageTextPositionsMm(doc)
    const findPos = (pageIdx: number, needle: string) => positions[pageIdx].find((p) => p.text.includes(needle))
    const p2Year = findPos(1, '2026')
    const p2Amt = findPos(1, '13,000.00')
    const p2Pages = findPos(1, '17')
    const p3Amt = findPos(2, '13,000.00')
    expect(p2Year, '第2页应定位到年份2026').toBeDefined()
    expect(p2Amt, '第2页应定位到金额13,000.00').toBeDefined()
    expect(p2Pages, '第2页应定位到附件数17').toBeDefined()
    expect(p3Amt, '第3页应定位到金额13,000.00').toBeDefined()
    expect(Math.abs(p2Year!.xMm - 132.8)).toBeLessThan(1.5)
    expect(Math.abs(p2Amt!.xMm - 154.65)).toBeLessThan(1.5)
    expect(Math.abs(p2Pages!.xMm - 225.34)).toBeLessThan(1.5)
    expect(Math.abs((p3Amt!.xMm - p2Amt!.xMm) - 10)).toBeLessThan(0.8)
    expect(Math.abs(p3Amt!.yMm - p2Amt!.yMm)).toBeLessThan(0.8)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)
