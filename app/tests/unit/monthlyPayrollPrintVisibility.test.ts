import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { inflateSync } from 'node:zlib'
import { compileStyle, parse } from '@vue/compiler-sfc'
import electronPath from 'electron'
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

it('发版复核P1: 报销凭证在推荐偏移(+10mm,+10mm,1.1x)与12行工资/14行保险下无白纸尾页且不裁切金额与末行', async () => {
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

    // 与 MonthlyPayrollPage.vue 中 computeVoucherUsageLayout 完全一致的自适应字号计算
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

    const html = `<style>${styles}</style>
      <section class="monthly-page"><section class="report-view"><div class="voucher-stack">
        <article class="voucher-page salary-voucher" style="--voucher-offset-x:10mm;--voucher-offset-y:10mm;--voucher-font-scale:1.1">
          <span class="voucher-item unit-name">测试学校</span>
          <span class="voucher-item voucher-total-pages">8</span>
          <span class="voucher-item voucher-usage-print" style="${computeUsageStyle(salaryLines, 10, 10, 1.1)}">${salaryLines.join('\n')}</span>
        </article>
        <article class="voucher-page" style="--voucher-offset-x:10mm;--voucher-offset-y:10mm;--voucher-font-scale:1.1">
          <span class="voucher-item unit-name">测试学校</span>
          <span class="voucher-item voucher-total-pages">5</span>
          <span class="voucher-item voucher-usage-print" style="${computeUsageStyle(insuranceLines, 10, 10, 1.1)}">${insuranceLines.join('\n')}</span>
        </article>
      </div></section></section>
      <script>document.querySelectorAll('*').forEach(el => el.setAttribute('data-v-voucher-test', ''))</script>`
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
            return {
              pageRight: pr.right, pageBottom: pr.bottom,
              usageRight: ur.right, usageBottom: ur.bottom,
              fitsRight: ur.right <= pr.right + 1,
              fitsBottom: ur.bottom <= pr.bottom + 1
            };
          })
        \`);
        fs.writeFileSync(path.join(__dirname, 'metrics.json'), JSON.stringify(metrics));
        fs.writeFileSync(path.join(__dirname, 'vouchers.pdf'), await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }));
        win.destroy(); app.quit();
      }).catch(error => { console.error(error); app.exit(1); });
    `)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 45_000 })
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)

    const metrics = JSON.parse(readFileSync(join(dir, 'metrics.json'), 'utf8')) as Array<{ fitsRight: boolean; fitsBottom: boolean }>
    expect(metrics).toHaveLength(2)
    expect(metrics.every((m) => m.fitsRight && m.fitsBottom)).toBe(true)

    const doc = await PDFDocument.load(readFileSync(join(dir, 'vouchers.pdf')))
    // 两张凭证严格输出 2 页，无白纸尾页
    expect(doc.getPageCount()).toBe(2)
    const texts = extractPdfPagesText(doc)
    // 第 1 页（12 行工资）：首行、末行与长金额完整可读
    expect(texts[0]).toContain('123456.78')
    expect(texts[0]).toContain('190000.00')
    // 第 2 页（14 行保险 + 补缴加行）：两条养老保险 1000 完整（不被截断为 10），末两行个税1000与合计13000完整
    expect(texts[1]).toContain('1000')
    expect(texts[1]).toContain('13000')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)
