import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { compileStyle, parse } from '@vue/compiler-sfc'
import electronPath from 'electron'
import pdfParse from 'pdf-parse'
import { expect, it } from 'vitest'

// R-GZ-20261017-01: 状态提示只在屏幕显示，不进入凭证或报表的打印内容。
it('keeps status visible on screen but excludes it from report and voucher PDFs', async () => {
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
      const fs = require('node:fs');
      const path = require('node:path');
      app.setPath('userData', path.join(__dirname, 'profile'));
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
        await win.loadFile(path.join(__dirname, 'fixture.html'));
        const visible = await win.webContents.executeJavaScript("getComputedStyle(document.querySelector('.guidance-bar')).display !== 'none'");
        fs.writeFileSync(path.join(__dirname, 'screen.json'), JSON.stringify({ visible }));
        fs.writeFileSync(path.join(__dirname, 'report.pdf'), await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }));
        await win.webContents.executeJavaScript("document.querySelector('.print-page').className = 'voucher-page'; document.querySelector('.print-area').className = 'voucher-content'");
        fs.writeFileSync(path.join(__dirname, 'voucher.pdf'), await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }));
        win.destroy(); app.quit();
      }).catch(error => { console.error(error); app.exit(1); });
    `)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electronPath, [join(dir, 'harness.cjs')], { env, windowsHide: true, encoding: 'utf8', timeout: 45_000 })
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'screen.json'), 'utf8')).visible).toBe(true)
    for (const name of ['report', 'voucher']) {
      const pdf = await pdfParse(readFileSync(join(dir, `${name}.pdf`)))
      expect(pdf.text, name).toContain('REPORT_TITLE_KEEP')
      expect(pdf.text, name).toContain('REPORT_AMOUNT_12345')
      expect(pdf.text, name).not.toContain('STATUS_SHOULD_NOT_PRINT')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)
