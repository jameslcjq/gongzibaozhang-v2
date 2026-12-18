/** 只控制纸面排版；不改变报表数据或业务金额。单位均为毫米，scalePercent 为最终比例。 */
export type ReportPrintPaginationLayout = {
  pageWidthMm: number
  pageHeightMm: number
  /** A4 裁剪版为130，纸张仍为297；完整A4等于纸高。 */
  contentHeightMm: number
  designWidthMm: number
  topMarginMm: number
  bottomMarginMm: number
  scalePercent: number
  offsetXmm: number
  offsetYmm: number
  maxBodyRowsPerPage?: number
  rowsPerPage?: number
  fontSizePt?: number
  rowHeightMm?: number
  marginLeftMm?: number
  marginRightMm?: number
  heightMode?: 'natural' | 'stretch'
  repeatHeader?: boolean
  footerPosition?: 'flow' | 'bottom'
  showPageNumbers?: boolean
}

export type ReportPrintPaginationResult = { html: string; pageCount: number }

/** Electron会把页面直接抛出的错误改为通用提示；受控信封保留具体排版失败原因。 */
export async function executeReportPrintPagination(
  execute: (script: string) => Promise<unknown>
): Promise<ReportPrintPaginationResult> {
  const result = await execute(`(async () => {
    try { return { value: await ${REPORT_PRINT_PAGINATION_SCRIPT} }; }
    catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  })()`)
  if (!result || typeof result !== 'object') throw new Error('打印分页结果无效')
  if ('error' in result && typeof result.error === 'string') throw new Error(result.error)
  const value = 'value' in result ? result.value : undefined
  if (!value || typeof value !== 'object' || !('html' in value) || typeof value.html !== 'string' ||
      !('pageCount' in value) || !Number.isInteger(value.pageCount) || Number(value.pageCount) < 1) {
    throw new Error('打印分页结果无效')
  }
  return { html: value.html, pageCount: Number(value.pageCount) }
}

function validateLayout(layout: ReportPrintPaginationLayout): void {
  const positive = ['pageWidthMm', 'pageHeightMm', 'contentHeightMm', 'designWidthMm', 'scalePercent'] as const
  for (const key of positive) {
    if (!Number.isFinite(layout[key]) || layout[key] <= 0) throw new Error('打印纸张或比例无效')
  }
  for (const key of ['topMarginMm', 'bottomMarginMm', 'offsetXmm', 'offsetYmm'] as const) {
    if (!Number.isFinite(layout[key])) throw new Error('打印边距或偏移无效')
  }
  if (layout.contentHeightMm > layout.pageHeightMm || layout.topMarginMm < 0 || layout.bottomMarginMm < 0) {
    throw new Error('打印内容区域超出纸张')
  }
  if (layout.maxBodyRowsPerPage !== undefined && (!Number.isInteger(layout.maxBodyRowsPerPage) || layout.maxBodyRowsPerPage < 1)) {
    throw new Error('打印每页行数无效')
  }
  for (const key of ['marginLeftMm', 'marginRightMm', 'fontSizePt', 'rowHeightMm'] as const) {
    if (layout[key] !== undefined && (!Number.isFinite(layout[key]) || layout[key]! < 0)) throw new Error('打印排版尺寸无效')
  }
}

export function reportPrintPaginationAttributes(layout: ReportPrintPaginationLayout): string {
  validateLayout(layout)
  return `data-print-layout="${encodeURIComponent(JSON.stringify(layout))}" data-print-design-width-mm="${layout.designWidthMm}"`
}

export function reportPrintPaginationStyle(layout: ReportPrintPaginationLayout): string {
  validateLayout(layout)
  const scale = layout.scalePercent / 100
  const width = layout.designWidthMm * scale
  return [
    `--print-scale:${scale}`, `--print-design-width:${layout.designWidthMm}mm`,
    `--print-physical-width:${width}mm`, `--print-page-width:${layout.pageWidthMm}mm`,
    `--print-page-height:${layout.pageHeightMm}mm`, `--print-content-height:${layout.contentHeightMm}mm`,
    `--print-offset-x:${layout.offsetXmm}mm`, `--print-offset-y:${layout.offsetYmm}mm`,
    `--print-left:${(layout.marginLeftMm ?? 0) + (layout.pageWidthMm - (layout.marginLeftMm ?? 0) - (layout.marginRightMm ?? 0) - width) / 2 + layout.offsetXmm}mm`,
    `--print-top:${layout.topMarginMm + layout.offsetYmm}mm`
  ].join(';')
}

/** 实际分页DOM与屏幕预览相同；参考裁切线只在屏幕出现。 */
export const REPORT_PRINT_PAGINATION_CSS = `
  @page { margin: 0; }
  @page report-portrait { size: A4 portrait; margin: 0; }
  @page report-landscape { size: A4 landscape; margin: 0; }
  .sheet[data-print-layout] { width: var(--print-physical-width); margin: 0; }
  .print-profile-content { width: var(--print-design-width); zoom: var(--print-scale); }
  .sheet[data-print-layout] .grid td { overflow: visible; }
  .print-profile-pages { margin: 0; padding: 0; }
  .print-profile-page {
    position: relative; width: var(--print-page-width); height: var(--print-page-height);
    margin: 0; padding: 0; box-sizing: border-box;
    break-after: page; page-break-after: always; overflow: visible; background: #fff;
  }
  .print-profile-page:last-child { break-after: auto; page-break-after: auto; }
  .print-page-number { position: absolute; left: 0; width: 100%; text-align: center; font: 9pt sans-serif; color: #000; }
  .print-footer-spacer td { border: none !important; padding: 0 !important; font-size: 0 !important; }
  .print-profile-page > .sheet {
    position: absolute; left: var(--print-left); top: var(--print-top);
    break-after: auto; page-break-after: auto;
  }
  @media screen {
    body.print-profile-ready { min-width: max-content; padding: 20px; background: #eef1f5; }
    .print-profile-pages { display: flex; flex-direction: column; align-items: center; gap: 20px; }
    .print-profile-page { flex: 0 0 auto; box-shadow: 0 2px 12px rgba(15,23,42,.18); }
    .print-profile-page[data-crop="true"]::after {
      content: '210×130 裁剪位置（参考线不打印）'; position: absolute; pointer-events: none;
      top: var(--print-content-height); left: 0; width: 100%; border-top: 1px dashed #94a3b8;
      padding-top: 3px; font: 11px sans-serif; color: #64748b; text-align: right;
    }
  }
  @media print {
    body.print-profile-ready { margin: 0; padding: 0; background: #fff; }
    .print-profile-pages { display: block; }
    .print-profile-page { box-shadow: none; }
    .print-profile-page::after { display: none !important; }
  }
`

/**
 * R-PRINT-20261017-01：此脚本由主进程通过executeJavaScript执行；报表HTML不启用JavaScript。
 * 不读取外部路径、网络或业务数据，仅测量当前文档。字体加载结束后重复表头并按合并块分页。
 */
export const REPORT_PRINT_PAGINATION_SCRIPT = String.raw`(async () => {
  await document.fonts.ready;
  if (document.body.dataset.printPaginationComplete === 'true') {
    return { html: '<!DOCTYPE html>\n' + document.documentElement.outerHTML, pageCount: Number(document.body.dataset.previewPages || 0) };
  }
  const sources = Array.from(document.querySelectorAll('body > section.sheet[data-print-layout]'));
  if (!sources.length) throw new Error('没有可测量分页的报表内容');
  const pxPerMm = 96 / 25.4;
  const tolerance = 0.75;
  const pagesRoot = document.createElement('main');
  pagesRoot.className = 'print-profile-pages';
  document.body.appendChild(pagesRoot);

  const fail = (name, message) => { throw new Error('报表「' + name + '」' + message + '，请调整字体、缩放或纸张后重试'); };
  const rowGroups = (rows) => {
    const groups = [];
    for (let start = 0; start < rows.length;) {
      let end = start;
      for (let index = start; index <= end; index += 1) {
        for (const cell of Array.from(rows[index].cells)) {
          const span = cell.rowSpan === 0 ? rows.length - index : cell.rowSpan;
          end = Math.max(end, Math.min(rows.length - 1, index + span - 1));
        }
      }
      groups.push(rows.slice(start, end + 1));
      start = end + 1;
    }
    return groups;
  };

  for (const source of sources) {
    const name = source.dataset.sheetName || '未命名报表';
    const layout = JSON.parse(decodeURIComponent(source.dataset.printLayout));
    const width = layout.designWidthMm * layout.scalePercent / 100;
    const leftMargin = layout.marginLeftMm || 0, rightMargin = layout.marginRightMm || 0;
    const left = leftMargin + (layout.pageWidthMm - leftMargin - rightMargin - width) / 2 + layout.offsetXmm;
    const top = layout.topMarginMm + layout.offsetYmm;
    const bottomMargin = Math.max(layout.bottomMarginMm, layout.showPageNumbers ? 8 : 0);
    const maxHeight = (layout.contentHeightMm - bottomMargin - top) * pxPerMm;
    if (left < leftMargin - 0.1 || left + width > layout.pageWidthMm - rightMargin + 0.1) fail(name, '放大或偏移后超出纸张左右边距');
    if (top < 0 || maxHeight <= 0) fail(name, '偏移后没有可用的打印高度');
    const sourceTable = source.querySelector('table.grid');
    if (!sourceTable || !sourceTable.tBodies[0]) fail(name, '缺少完整的报表表格');
    const scale = layout.scalePercent / 100;
    if (layout.fontSizePt) {
      for (const cell of sourceTable.querySelectorAll('td, th')) {
        if (!cell.closest('.r-title')) cell.style.setProperty('font-size', (layout.fontSizePt / scale) + 'pt', 'important');
      }
    }
    if (layout.rowHeightMm) {
      for (const row of sourceTable.tBodies[0].rows) {
        if (!row.dataset.printFooter) row.style.height = (layout.rowHeightMm / scale) + 'mm';
      }
    }
    const groups = rowGroups(Array.from(sourceTable.tBodies[0].rows));
    if (layout.footerPosition === 'bottom') {
      if (groups.some(group => group.some(row => row.dataset.printFooter === 'true') && group.some(row => row.dataset.printFooter !== 'true'))) {
        fail(name, '合计签字区与明细有跨行合并，不能单独定位到底部，请选择紧随明细');
      }
      const index = groups.findIndex(group => group.every(row => row.dataset.printFooter === 'true'));
      if (index >= 0) groups.splice(index, groups.length - index, groups.slice(index).flat());
    }
    const created = [];
    const createPage = () => {
      const page = document.createElement('article');
      page.className = 'print-profile-page';
      page.style.cssText = source.style.cssText;
      if (layout.pageWidthMm === 210 && layout.pageHeightMm === 297) page.style.page = 'report-portrait';
      if (layout.pageWidthMm === 297 && layout.pageHeightMm === 210) page.style.page = 'report-landscape';
      page.dataset.crop = String(layout.contentHeightMm < layout.pageHeightMm);
      page.dataset.sheetName = name;
      page.dataset.printPageIndex = String(pagesRoot.children.length + 1);
      const sheet = source.cloneNode(true);
      if (created.length && layout.repeatHeader === false) sheet.querySelector('thead')?.remove();
      const tbody = sheet.querySelector('table.grid').tBodies[0];
      tbody.replaceChildren();
      page.appendChild(sheet);
      pagesRoot.appendChild(page);
      const result = { page, sheet, tbody };
      created.push(result);
      if (sheet.getBoundingClientRect().height > maxHeight + tolerance) fail(name, '表头超出一页可打印高度');
      return result;
    };
    let current = createPage();
    for (const group of groups) {
      const countRows = rows => layout.rowsPerPage ? Array.from(rows).filter(row => row.dataset.printFooter !== 'true').length : rows.length;
      const groupCount = countRows(group);
      if (layout.maxBodyRowsPerPage && groupCount > layout.maxBodyRowsPerPage) fail(name, '单个合并区域超过每页允许的行数');
      if (layout.maxBodyRowsPerPage && countRows(current.tbody.rows) && countRows(current.tbody.rows) + groupCount > layout.maxBodyRowsPerPage) current = createPage();
      let clones = group.map((row) => row.cloneNode(true));
      const before = current.tbody.rows.length;
      current.tbody.append(...clones);
      if (current.sheet.getBoundingClientRect().height > maxHeight + tolerance && before > 0) {
        for (const row of clones) row.remove();
        current = createPage();
        current.tbody.append(...clones);
      }
      if (current.sheet.getBoundingClientRect().height > maxHeight + tolerance) fail(name, '单行或不可拆分的合并区域超出一页可打印高度');
    }
    // 仅单页舒展，并限制明细行高不超过30mm；字体不拉伸，多页保持自然分页。
    if (layout.heightMode === 'stretch' && created.length === 1) {
      const { sheet, tbody } = created[0];
      const rows = Array.from(tbody.rows).filter(row => !row.dataset.printFooter);
      const spare = Math.max(0, maxHeight - sheet.getBoundingClientRect().height - 1);
      for (const row of rows) {
        const height = row.getBoundingClientRect().height;
        row.style.height = (Math.max(height, Math.min(30 * pxPerMm, height + spare / rows.length)) / scale) + 'px';
      }
      if (sheet.getBoundingClientRect().height > maxHeight + tolerance) fail(name, '舒展后超出一页可打印高度');
    }
    if (layout.footerPosition === 'bottom') {
      const { sheet, tbody } = created[created.length - 1];
      const footer = Array.from(tbody.rows).find(row => row.dataset.printFooter === 'true');
      const spare = maxHeight - sheet.getBoundingClientRect().height - 1;
      if (footer && spare > 0) {
        const spacer = document.createElement('tr'); spacer.className = 'print-footer-spacer';
        const cell = spacer.insertCell(); cell.colSpan = Array.from(sourceTable.rows[0].cells).reduce((sum, c) => sum + c.colSpan, 0);
        cell.style.height = (spare / scale) + 'px'; tbody.insertBefore(spacer, footer);
      }
    }
    for (const [index, { page, sheet }] of created.entries()) {
      if (sheet.getBoundingClientRect().height > maxHeight + tolerance) fail(name, '内容超出可打印高度');
      if (layout.showPageNumbers) {
        const number = document.createElement('div'); number.className = 'print-page-number';
        number.style.top = (layout.contentHeightMm - bottomMargin + 2) + 'mm';
        number.textContent = '第 ' + (index + 1) + ' 页 / 共 ' + created.length + ' 页'; page.appendChild(number);
      }
      const bounds = page.getBoundingClientRect();
      for (const cell of Array.from(sheet.querySelectorAll('td, th'))) {
        if (!cell.textContent.trim()) continue;
        const cellBounds = cell.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(cell);
        for (const rect of Array.from(range.getClientRects())) {
          if (!rect.width || !rect.height) continue;
          if (rect.left < bounds.left - tolerance || rect.right > bounds.right + tolerance ||
              rect.top < bounds.top - tolerance || rect.bottom > bounds.top + layout.contentHeightMm * pxPerMm + tolerance) {
            fail(name, '文字超出纸张或裁剪区域');
          }
          if (rect.left < cellBounds.left - tolerance || rect.right > cellBounds.right + tolerance) {
            fail(name, '部分文字超出单元格宽度');
          }
        }
      }
    }
  }
  for (const source of sources) source.remove();
  document.body.classList.add('print-profile-ready');
  document.body.dataset.previewPages = String(pagesRoot.children.length);
  document.body.dataset.printPaginationComplete = 'true';
  return { html: '<!DOCTYPE html>\n' + document.documentElement.outerHTML, pageCount: pagesRoot.children.length };
})()`
