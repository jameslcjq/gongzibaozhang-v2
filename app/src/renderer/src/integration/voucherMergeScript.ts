import pdfLibBundle from 'pdf-lib/dist/pdf-lib.min.js?raw'

type VoucherMergeScriptOptions = {
  autoStart?: boolean
  /** pending=待登记（合并后自动收尾登记）；registered=已登记（筛选人工做，只合并下载） */
  mode?: 'pending' | 'registered'
  unit?: {
    unitFullName?: string
    unitImportCode?: string
  }
}

export function buildVoucherMergeScript(options: VoucherMergeScriptOptions = {}): string {
  const autoStart = options.autoStart ?? true
  const mode = options.mode === 'registered' ? 'registered' : 'pending'
  const targetUnit = {
    unitFullName: options.unit?.unitFullName || '',
    unitImportCode: options.unit?.unitImportCode || ''
  }

  return `
;(async function installVoucherMerge() {
  const AUTO_START = ${autoStart ? 'true' : 'false'}
  const AUTO_START_MODE = '${mode}'
  const TARGET_UNIT = ${JSON.stringify(targetUnit)}
  const SCRIPT_VERSION = '20260803-voucher-merge-notice-doc-crossframe'

  // 诊断日志：让宿主能在 webview devtools 里看到注入到了哪个 frame
  try {
    console.log(
      '[voucher] script reached frame:',
      location.href,
      '| existing version:',
      window.__salaryVoucherMerge && window.__salaryVoucherMerge.version
    )
  } catch (e) {}

  if (window.__salaryVoucherMerge && window.__salaryVoucherMerge.version === SCRIPT_VERSION) {
    if (window.__salaryVoucherMerge.configure) window.__salaryVoucherMerge.configure(TARGET_UNIT)
    window.__salaryVoucherMerge.injectButton()
    if (AUTO_START) return window.__salaryVoucherMerge.startBatchProcess(AUTO_START_MODE)
    return { ok: true, message: 'installed' }
  }

  // PDFLib 体积约 525KB。只有当前 frame 第一次安装此版本时才解析执行；
  // 后续 frame-load 触发的重复安装会在上面的版本判断直接返回。
  return (async function installVoucherMergeRuntime() {
${pdfLibBundle}

  // 合并下载全部成功后，自动收尾登记（关闭预览 → 回列表全选 → 登记 → 确定）。
  // 只在 0 失败时触发；有失败则停在合并结果，绝不自动登记。
  const AUTO_REGISTER = true

  if (window.__salaryVoucherMergeTimer) {
    clearInterval(window.__salaryVoucherMergeTimer)
    window.__salaryVoucherMergeTimer = null
  }

  const CONFIG = {
    loadDelay: 4500,
    retryMax: 3,
    retryLoadDelay: 6000,
    retryMaxRound2: 6,
    processDelay: 1000,
    leftMargin: '50px',
    pageSize: 10000,
    pageReloadDelay: 2800,
    agencyReloadDelay: 2600,
    agencyRevealTimeout: 8000,
    noticeRowsTimeout: 15000,
    voucherDialogTimeout: 25000
  }

  const runtime = { targetUnit: TARGET_UNIT }
  const traceLog = []
  const traceStartedAt = Date.now()

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  function errorMessage(error) {
    return error && error.message ? String(error.message) : String(error || '未知错误')
  }

  function safeJson(value) {
    try { return JSON.stringify(value) } catch (error) { return String(value) }
  }

  function trace(message, detail) {
    const extra = detail === undefined ? '' : ' ' + safeJson(detail).slice(0, 1000)
    const line = '+' + ((Date.now() - traceStartedAt) / 1000).toFixed(1) + 's ' + message + extra
    traceLog.push(line)
    if (traceLog.length > 300) traceLog.shift()
    try {
      const logger = window.console && (window.console.debug || window.console.log)
      if (logger) logger.call(window.console, '[voucher-merge]', line)
    } catch (error) {}
    try {
      const host = mergeStateHost()
      host.__voucherMergeTrace = traceLog.slice(-160)
    } catch (error) {}
  }

  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, function (char) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char
    })
  }

  function mergeStateHost() {
    try { return window.top || window } catch (error) { return window }
  }

  function normalize(value) {
    return String(value || '').replace(/\\s+/g, '')
  }

  function normalizeCode(value) {
    return String(value || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  }

  function compact(value) {
    return String(value || '').replace(/\\s+/g, ' ').trim()
  }

  function isElementVisible(element) {
    if (!element || !element.ownerDocument) return false
    try {
      const win = element.ownerDocument.defaultView || window
      const style = win.getComputedStyle ? win.getComputedStyle(element) : null
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
      const rect = element.getBoundingClientRect ? element.getBoundingClientRect() : null
      if (rect && (rect.width <= 0 || rect.height <= 0)) return false
      return true
    } catch (error) {
      return true
    }
  }

  function elementInfo(element) {
    if (!element) return null
    return {
      tag: element.tagName || '',
      id: element.id || '',
      className: String(element.className || '').slice(0, 160),
      text: compactText(element).slice(0, 80),
      visible: isElementVisible(element)
    }
  }

  function targetUnitLabel() {
    const unit = runtime.targetUnit || {}
    return [unit.unitImportCode || '', unit.unitFullName || ''].filter(Boolean).join(' ') || '系统设置单位'
  }

  function getAllDocs(win, list) {
    list = list || []
    try {
      if (win.document) list.push(win.document)
      const frames = win.frames
      for (let i = 0; i < frames.length; i++) getAllDocs(frames[i], list)
    } catch (error) {}
    return list
  }

  function docUrl(doc) {
    try { return String(doc.location && doc.location.href || '') } catch (error) { return '' }
  }

  function getMenuId(doc) {
    const url = docUrl(doc)
    try {
      const parsed = new URL(url)
      return parsed.searchParams.get('menuid') || ''
    } catch (error) {}
    const match = url.match(/[?&]menuid=([^&]+)/)
    return match ? decodeURIComponent(match[1]) : ''
  }

  function getViewCode(doc) {
    const url = docUrl(doc)
    try {
      const parsed = new URL(url)
      return parsed.searchParams.get('viewCode') || ''
    } catch (error) {}
    const match = url.match(/[?&]viewCode=([^&]+)/i)
    return match ? decodeURIComponent(match[1]) : ''
  }

  // 待登记/已登记是外层壳 frame 顶栏的两个 span，span 的 id 就是内容帧 URL 上的 viewCode
  // （录制实测：span#zfm621104001=待登记、span#zfm621104002=已登记）。
  // 不写死编码，靠“文字 → span id”反查，换部署也不会失效。
  function tabViewCodeByLabel(label) {
    const docs = getAllDocs(window.top || window)
    for (let i = 0; i < docs.length; i++) {
      let spans = []
      try { spans = Array.from(docs[i].querySelectorAll('span[id]')) } catch (error) { continue }
      for (let j = 0; j < spans.length; j++) {
        if (spans[j].id && compactText(spans[j]) === label) return String(spans[j].id)
      }
    }
    return ''
  }

  function assertNoticeTab(noticeDoc, mode) {
    const current = getViewCode(noticeDoc)
    if (!current) return
    const registeredCode = tabViewCodeByLabel('已登记')
    const pendingCode = tabViewCodeByLabel('待登记')
    trace('检查入账通知书页签', { mode: mode, current: current, pendingCode: pendingCode, registeredCode: registeredCode })
    if (mode === 'registered') {
      if (registeredCode && current !== registeredCode) {
        throw new Error('当前不是“已登记”页签，请先点顶部“已登记”，筛选出要合并的记录后再点“已登记合并”。')
      }
      if (!registeredCode && pendingCode && current === pendingCode) {
        throw new Error('当前是“待登记”页签，请先切到“已登记”再点“已登记合并”。')
      }
    } else if (registeredCode && current === registeredCode) {
      throw new Error('当前是“已登记”页签，这些记录已登记过。要合并已登记凭证请点“已登记合并”。')
    }
  }

  function isNoticeListDoc(doc) {
    const url = docUrl(doc)
    if (/pay-voucher-web\\/record\\/templateslist\\.html/i.test(url)) return true
    const text = compactText(doc.body)
    return text.includes('直接支付入账通知书') && text.includes('凭证') && text.includes('登记')
  }

  function isVoucherDialogDoc(doc) {
    const url = docUrl(doc)
    if (/pay-voucher-web\\/record\\/dialogs\\/checkVoucher/i.test(url)) return true
    const text = compactText(doc.body)
    if (text.includes('查看电子凭证') || text.includes('凭证影像') || text.includes('电子凭证')) return true
    // 新版一体化会把"凭证"结果内嵌在入账通知书登记页左侧列表，
    // 页面不再跳 checkVoucher 弹窗，但会出现"凭证编码/凭证类型"列表和右侧 PDF 预览。
    if (text.includes('凭证编码') && text.includes('凭证类型')) return true
    if (text.includes('凭证共') && text.includes('当前') && text.includes('打印')) return true
    return false
  }

  function noticeDocScore(doc) {
    // 一体化是多层 iframe：菜单帧(businessHome_JS)和外层壳(templateslist?v=25)都可能命中
    // isNoticeListDoc 的文字判断，但真正带单位树/列表/凭证按钮的是 viewCode 内容帧。
    // 这里按“是否真有干活的控件”打分，挑出内容帧，而不是取第一个文字命中的帧。
    let score = 0
    const url = docUrl(doc)
    if (/pay-voucher-web\\/record\\/templateslist\\.html/i.test(url)) score += 4
    if (/[?&]viewCode=/i.test(url)) score += 4
    if (getMenuId(doc)) score += 2
    try { if (doc.querySelector('table.datagrid-btable, table.datagrid-htable')) score += 6 } catch (error) {}
    try { if (doc.querySelector('[id^="agencytree_easyui_tree_"], .panel.layout-expand')) score += 3 } catch (error) {}
    try { if (doc.querySelector('.datagrid-header-check input, #north-btn')) score += 3 } catch (error) {}
    return score
  }

  // 候选帧必须跨整棵树收集，不能只从当前帧往下找。
  // 按钮挂在外层壳帧（待登记/已登记那排页签所在的 templateslist?v=25），
  // 点按钮时代码就跑在壳帧里；而壳帧自己也能通过 isNoticeListDoc 的文字判断。
  // 老写法从当前帧往下找、一命中壳帧就返回，压根轮不到顶层，
  // 于是后面在壳帧上等记录、点凭证全落空——表现就是“得先手工点一下凭证才能合并”。
  function collectNoticeListDocs() {
    const roots = []
    try {
      if (window.top) roots.push(window.top)
    } catch (error) {}
    roots.push(window)

    const seen = []
    const candidates = []
    for (let i = 0; i < roots.length; i++) {
      const docs = getAllDocs(roots[i])
      for (let j = 0; j < docs.length; j++) {
        if (seen.indexOf(docs[j]) >= 0) continue
        seen.push(docs[j])
        if (isNoticeListDoc(docs[j])) candidates.push(docs[j])
      }
    }
    return candidates
  }

  function findNoticeListDoc() {
    const candidates = collectNoticeListDocs()
    let best = null
    let bestScore = -1
    for (let i = 0; i < candidates.length; i++) {
      const doc = candidates[i]
      const rowCount = noticeListRowCount(doc)
      // 真正装着记录的内容帧，必须压过只有文字的外层壳帧。
      const score = noticeDocScore(doc) + (rowCount > 0 ? 10 : 0)
      trace('入账通知书候选帧', {
        url: docUrl(doc),
        menuid: getMenuId(doc),
        viewCode: getViewCode(doc),
        rowCount: rowCount,
        score: score
      })
      if (score > bestScore) {
        bestScore = score
        best = doc
      }
    }
    if (best) {
      trace('选定入账通知书内容帧', {
        url: docUrl(best),
        menuid: getMenuId(best),
        viewCode: getViewCode(best),
        rowCount: noticeListRowCount(best),
        score: bestScore
      })
    } else {
      trace('未找到入账通知书候选帧', { candidates: candidates.length })
    }
    return best
  }

  function rowsInDoc(doc) {
    try {
      const voucherViews = findVoucherGridViews(doc)
      for (let i = 0; i < voucherViews.length; i++) {
        const allRows = Array.from(voucherViews[i].querySelectorAll('tr.datagrid-row'))
        const indexedRows = allRows.filter(function (row) { return exactIndexText(row) })
        const rows = dedupeVoucherRows(indexedRows.length ? indexedRows : allRows.filter(isVoucherRow))
        if (rows.length) {
          trace('从凭证 datagrid 提取凭证行', {
            rows: rows.length,
            rawRows: allRows.length,
            indexedRows: indexedRows.length,
            header: compactText(voucherViews[i].querySelector('.datagrid-header') || voucherViews[i]).slice(0, 120)
          })
          return rows
        }
      }

      const legacyIndexedRows = Array.from(doc.querySelectorAll('tr.datagrid-row')).filter(function (row) {
        return exactIndexText(row)
      })
      const legacyRows = dedupeVoucherRows(
        legacyIndexedRows.length ? legacyIndexedRows : Array.from(doc.querySelectorAll('tr.datagrid-row')).filter(isVoucherRow)
      )
      if (legacyRows.length) {
        trace('凭证行使用兜底提取', {
          rows: legacyRows.length,
          legacyIndexedRows: legacyIndexedRows.length,
          datagridRows: doc.querySelectorAll('tr.datagrid-row').length
        })
        return legacyRows
      }
    } catch (error) {
      return []
    }
    return []
  }

  function findVoucherGridViews(doc) {
    return Array.from(doc.querySelectorAll('.datagrid-view')).filter(function (view) {
      const headerText = compactText(view.querySelector('.datagrid-header') || view)
      return headerText.includes('凭证编码') || headerText.includes('凭证类型') || headerText.includes('凭证编号')
    })
  }

  function exactIndexText(row) {
    const indexCell = row && row.querySelector ? row.querySelector('td[field="index"]') : null
    return indexCell ? compactText(indexCell) : ''
  }

  function dedupeVoucherRows(rows) {
    const byKey = new Map()
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const indexText = exactIndexText(row)
      const rowIndex = row.getAttribute('datagrid-row-index') || row.getAttribute('node-id') || ''
      const key = rowIndex ? 'row-index:' + rowIndex : indexText ? 'index:' + indexText : 'text:' + normalize(rowText(row)).slice(0, 160)
      const existing = byKey.get(key)
      if (!existing || (indexText && !exactIndexText(existing))) byKey.set(key, row)
    }
    return Array.from(byKey.values())
  }

  function visibleCellText(cell) {
    if (!cell || !isElementVisible(cell)) return ''
    return compactText(cell)
  }

  function rowVisibleCells(row) {
    try {
      return Array.from(row.querySelectorAll('td')).filter(function (cell) {
        return isElementVisible(cell) && visibleCellText(cell)
      })
    } catch (error) {
      return []
    }
  }

  function rowText(row) {
    return rowVisibleCells(row).map(visibleCellText).join(' ')
  }

  function isVoucherRow(row) {
    if (!row) return false
    const text = rowText(row)
    if (!text) return false
    if (/^\\d+(\\s|$)/.test(text) && /\\b22\\d{2}\\b/.test(text)) return true
    if (/\\b22\\d{2}\\b/.test(text) && /\\d{12,}/.test(text)) return true
    if (row.querySelector('td[field*="voucher"],td[field*="Voucher"],td[field*="vou"],td[field*="cert"],td[field*="type"]')) return true
    return false
  }

  function getRowIndexText(row, fallback) {
    const preferred =
      row.querySelector('td[field="index"]') ||
      row.querySelector('td[field="rn"]') ||
      row.querySelector('td[field="rownumber"]') ||
      row.querySelector('td[field*="index"]') ||
      row.querySelector('td[field*="seq"]') ||
      row.querySelector('td[field*="no"]')
    const text = preferred ? compactText(preferred) : ''
    if (text) return text
    const firstCell = rowVisibleCells(row)[0]
    const firstText = firstCell ? compactText(firstCell) : ''
    return firstText || String(fallback)
  }

  function clickVoucherRow(row) {
    const preferred =
      row.querySelector('td[field="index"] div') ||
      row.querySelector('td[field="rn"] div') ||
      row.querySelector('td[field="rownumber"] div') ||
      row.querySelector('td[field*="voucher"] div') ||
      row.querySelector('td[field*="cert"] div')
    const cell = preferred || rowVisibleCells(row)[0] || row
    try { row.scrollIntoView({ block: 'center', behavior: 'auto' }) } catch (error) {}
    ;(cell || row).click()
  }

  function findVoucherRowsRecursively(win) {
    try {
      const docs = getAllDocs(win)
      for (let i = 0; i < docs.length; i++) {
        if (!isVoucherDialogDoc(docs[i])) continue
        const rows = rowsInDoc(docs[i])
        if (rows.length > 0) return rows
      }
    } catch (error) {}
    return null
  }

  async function waitForVoucherRows() {
    const deadline = Date.now() + CONFIG.voucherDialogTimeout
    trace('开始等待凭证列表', { timeoutMs: CONFIG.voucherDialogTimeout })
    while (Date.now() < deadline) {
      const rows = findVoucherRowsRecursively(window) || findVoucherRowsRecursively(window.top)
      if (rows && rows.length) {
        trace('已找到凭证列表行', { count: rows.length, sample: rows.slice(0, 3).map(rowText) })
        return rows
      }
      await sleep(500)
    }
    trace('等待凭证列表超时')
    return null
  }

  function collectVoucherSearchDiagnosis() {
    try {
      const docs = getAllDocs(window.top || window)
      return docs.map(function (doc) {
        let datagridRows = 0
        try { datagridRows = doc.querySelectorAll('tr.datagrid-row').length } catch (error) {}
        return {
          url: docUrl(doc),
          title: doc.title || '',
          isNoticeList: isNoticeListDoc(doc),
          isVoucherDialog: isVoucherDialogDoc(doc),
          voucherRows: rowsInDoc(doc).length,
          datagridRows: datagridRows,
          hasVoucherCodeHeader: compactText(doc.body).includes('凭证编码'),
          hasVoucherTypeHeader: compactText(doc.body).includes('凭证类型'),
          hasPdfViewer: Boolean((doc.defaultView || {}).PDFViewerApplication)
        }
      }).sort(function (a, b) {
        return (b.voucherRows - a.voucherRows) || (b.datagridRows - a.datagridRows)
      }).slice(0, 12)
    } catch (error) {
      return [{ error: errorMessage(error) }]
    }
  }

  function voucherRecoveryHintText() {
    return '请保持当前页面不关闭，确认左侧出现“凭证编码/凭证类型”列表；如果列表已经可见，请先手工点第一条凭证，让右侧 PDF 预览出现后，再点击“自动合并”。'
  }

  function voucherRecoveryHintHtml() {
    return '<br><span style="font-size:12px;color:#ffdede">' + escapeHtml(voucherRecoveryHintText()) + '</span>'
  }

  function voucherRegisterRecoveryHintHtml() {
    return '<br><span style="font-size:12px;color:#ffe9cc">请手工完成收尾：关闭预览 → 回列表全选 → 点“登记” → 点“确定”。</span>'
  }

  async function fetchJson(win, url, options) {
    const fetchFn = win && win.fetch ? win.fetch.bind(win) : fetch
    const res = await fetchFn(url, options || { credentials: 'include' })
    const text = await res.text()
    if (!res.ok) throw new Error('HTTP ' + res.status + '：' + text.slice(0, 200))
    if (/^\\s*</.test(text || '')) throw new Error('一体化返回了页面内容，请确认登录未失效')
    return text ? JSON.parse(text) : {}
  }

  function flattenAgencyTree(nodes, out) {
    out = out || []
    if (!Array.isArray(nodes)) return out
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] || {}
      if (node.code && String(node.code) !== '0') {
        out.push({
          id: String(node.id || ''),
          code: String(node.code || ''),
          text: String(node.text || node.name || '')
        })
      }
      flattenAgencyTree(node.children, out)
    }
    return out
  }

  async function readAgencies(doc) {
    const menuid = getMenuId(doc)
    if (!menuid) {
      trace('读取单位树跳过：当前页面没有 menuid', { url: docUrl(doc) })
      return []
    }
    try {
      const win = doc.defaultView || window
      const json = await fetchJson(
        win,
        '/pay-voucher-server/gfmis/bgtex/payvoucher/element/loadAgencyTree?ele_sort=Agency&menuid=' + encodeURIComponent(menuid),
        { method: 'POST', credentials: 'include' }
      )
      const agencies = flattenAgencyTree(json && json.data)
      trace('读取单位树接口成功', {
        menuid: menuid,
        count: agencies.length,
        sample: agencies.slice(0, 5).map(function (item) { return item.code + ' ' + item.text })
      })
      return agencies
    } catch (error) {
      console.warn('[voucher] 读取单位树失败', error)
      trace('读取单位树接口失败', { menuid: menuid, error: errorMessage(error) })
      return []
    }
  }

  function matchAgency(agencies) {
    const unit = runtime.targetUnit || {}
    const expectedCode = normalizeCode(unit.unitImportCode)
    const expectedName = normalize(unit.unitFullName)
    if (!expectedCode && !expectedName) return null

    if (expectedCode) {
      const codeMatches = agencies.filter(function (agency) {
        const code = normalizeCode(agency.code)
        const label = normalizeCode((agency.code || '') + (agency.text || ''))
        return code === expectedCode || code.endsWith(expectedCode) || expectedCode.endsWith(code) || label.indexOf(expectedCode) >= 0
      })
      if (codeMatches.length === 1) return codeMatches[0]
      if (codeMatches.length > 1) {
        throw new Error('预算单位编码匹配到多个一体化单位：' + codeMatches.map(function (item) { return item.text }).join('、'))
      }
    }

    if (expectedName) {
      const nameMatches = agencies.filter(function (agency) {
        const name = normalize(agency.text)
        return name.indexOf(expectedName) >= 0 || expectedName.indexOf(name) >= 0
      })
      if (nameMatches.length === 1) return nameMatches[0]
      if (nameMatches.length > 1) {
        throw new Error('单位名称匹配到多个一体化单位：' + nameMatches.map(function (item) { return item.text }).join('、'))
      }
    }
    return null
  }

  function findAgencyTreeNodes(doc, visibleOnly) {
    return Array.from(doc.querySelectorAll('[id^="agencytree_easyui_tree_"]')).filter(function (node) {
      return node.querySelector && node.querySelector('.tree-title') && (!visibleOnly || isElementVisible(node))
    })
  }

  function agenciesFromTreeNodes(nodes) {
    return nodes.map(function (node) {
      const title = node.querySelector('.tree-title')
      const text = title ? compact(title.innerText || title.textContent || '') : ''
      return text ? { id: '', code: '', text: text } : null
    }).filter(Boolean)
  }

  function findAgencyNode(doc, agency, visibleOnly) {
    const expectedCode = normalizeCode(agency && agency.code)
    const expectedText = normalize(agency && agency.text)
    const nodes = findAgencyTreeNodes(doc, visibleOnly !== false)
    for (let i = 0; i < nodes.length; i++) {
      const title = nodes[i].querySelector('.tree-title')
      const text = title ? String(title.innerText || title.textContent || '') : ''
      const textCode = normalizeCode(text)
      const textName = normalize(text)
      if ((expectedCode && textCode.indexOf(expectedCode) >= 0) || (expectedText && textName.indexOf(expectedText) >= 0)) {
        return nodes[i]
      }
    }
    return null
  }

  function findAgencyExpandButtons(doc) {
    // 单位树折叠时，EasyUI 会留下一个 .panel.layout-expand 窄条，
    // 其中的展开箭头(west 区为 layout-button-right、east 区为 layout-button-left)才是要点的按钮。
    const collapsedPanels = Array.from(doc.querySelectorAll('.panel.layout-expand'))
    const buttons = []
    for (let i = 0; i < collapsedPanels.length; i++) {
      const btn = collapsedPanels[i].querySelector('a.layout-button-right, a.layout-button-left')
      if (btn) buttons.push(btn)
    }
    return buttons
  }

  async function waitForAgencyTreeVisible(doc, timeoutMs) {
    // 单位树是懒加载的：点开折叠区后还要等 loadAgencyTree 接口返回并渲染，
    // 所以这里轮询等待，而不是点一下就立刻判定“没有筛选窗口”。
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (findAgencyTreeNodes(doc, true).length > 0) return true
      await sleep(300)
    }
    return findAgencyTreeNodes(doc, true).length > 0
  }

  async function revealAgencyTreeIfNeeded(doc) {
    const totalBefore = findAgencyTreeNodes(doc, false).length
    const visibleBefore = findAgencyTreeNodes(doc, true).length
    trace('检查单位树可见性', { total: totalBefore, visible: visibleBefore, url: docUrl(doc) })
    if (visibleBefore) return true

    // 折叠时 DOM 里根本没有 agencytree_easyui_tree_* 节点，必须先点开折叠窄条再等渲染。
    const expandButtons = findAgencyExpandButtons(doc)
    trace('单位树当前不可见，优先点击折叠区展开按钮', {
      expandButtons: expandButtons.length,
      sample: expandButtons.slice(0, 5).map(elementInfo)
    })
    for (let i = 0; i < expandButtons.length; i++) {
      try {
        expandButtons[i].click()
        const visibleAfterClick = await waitForAgencyTreeVisible(doc, CONFIG.agencyRevealTimeout)
        trace('已点击折叠区展开按钮并等待单位树渲染', { index: i, visible: visibleAfterClick, element: elementInfo(expandButtons[i]) })
        if (visibleAfterClick) return true
      } catch (error) {
        trace('点击折叠区展开按钮失败', { index: i, error: errorMessage(error) })
      }
    }

    // 兜底：页面结构不同、找不到折叠窄条时，退回扫描所有 layout 按钮的旧策略。
    const toggles = Array.from(doc.querySelectorAll('.layout-button-right, .layout-button-left'))
      .filter(function (btn) { return expandButtons.indexOf(btn) < 0 })
    trace('折叠区展开按钮未生效，回退扫描全部 layout 按钮', {
      toggles: toggles.length,
      sample: toggles.slice(0, 5).map(elementInfo)
    })
    for (let i = 0; i < toggles.length; i++) {
      try {
        toggles[i].click()
        const visibleAfterClick = await waitForAgencyTreeVisible(doc, CONFIG.agencyRevealTimeout)
        trace('已点击 layout 按钮并等待单位树渲染', { index: i, visible: visibleAfterClick, element: elementInfo(toggles[i]) })
        if (visibleAfterClick) return true
      } catch (error) {
        trace('点击 layout 按钮失败', { index: i, error: errorMessage(error) })
      }
    }
    return findAgencyTreeNodes(doc, true).length > 0
  }

  async function selectAgencyIfNeeded(doc) {
    const status = ensureStatus()
    status.innerHTML = '正在检查单位筛选...'
    trace('开始单位筛选检查', {
      targetUnit: targetUnitLabel(),
      menuid: getMenuId(doc),
      url: docUrl(doc)
    })

    await revealAgencyTreeIfNeeded(doc)
    const allTreeNodes = findAgencyTreeNodes(doc, false)
    let visibleTreeNodes = findAgencyTreeNodes(doc, true)
    let agencies = await readAgencies(doc)
    let agencySource = '接口'
    if (!agencies.length) {
      const sourceNodes = visibleTreeNodes.length ? visibleTreeNodes : allTreeNodes
      agencies = agenciesFromTreeNodes(sourceNodes)
      agencySource = visibleTreeNodes.length ? '可见单位树' : '隐藏单位树'
    }
    trace('单位候选统计', {
      treeTotal: allTreeNodes.length,
      treeVisible: visibleTreeNodes.length,
      agencySource: agencySource,
      agencyCount: agencies.length,
      sample: agencies.slice(0, 8).map(function (item) { return (item.code ? item.code + ' ' : '') + item.text })
    })

    if (!allTreeNodes.length && !agencies.length) {
      status.innerHTML = '当前页面没有单位选择控件，按当前页面数据继续。'
      trace('跳过单位筛选：页面没有单位选择控件')
      await sleep(500)
      return { skipped: true, agency: null }
    }

    if (agencies.length <= 1) {
      status.innerHTML = agencies.length === 1
        ? '当前账号仅一个单位，跳过单位筛选。'
        : '未读取到多个单位，按当前列表继续。'
      trace('跳过单位筛选：单位数量不超过 1', { count: agencies.length, agency: agencies[0] || null })
      await sleep(500)
      return { skipped: true, agency: agencies[0] || null }
    }

    if (!visibleTreeNodes.length) {
      // 接口已确认是多单位，单位树却还不可见，多半是懒加载没追上：再展开一次并重新检测。
      status.innerHTML = '正在展开单位筛选区...'
      trace('检测到多个单位但单位树仍不可见，再次尝试展开后重新检测', { count: agencies.length })
      await revealAgencyTreeIfNeeded(doc)
      visibleTreeNodes = findAgencyTreeNodes(doc, true)
    }

    if (!visibleTreeNodes.length) {
      trace('单位筛选失败：检测到多个单位但单位树不可见，拒绝全选合并', {
        targetUnit: targetUnitLabel(),
        count: agencies.length,
        sample: agencies.slice(0, 8).map(function (item) { return (item.code ? item.code + ' ' : '') + item.text })
      })
      throw new Error(
        '当前财政账号包含多个单位（共 ' + agencies.length + ' 个），但左侧单位筛选树不可见，为防止误操作外单位入账通知书已停止执行。请手动展开并勾选本单位（' + targetUnitLabel() + '）后重试。'
      )
    }

    let agency = null
    try {
      agency = matchAgency(agencies)
    } catch (error) {
      trace('单位筛选失败：单位匹配不唯一，拒绝全选合并', {
        targetUnit: targetUnitLabel(),
        error: errorMessage(error),
        sample: agencies.slice(0, 8).map(function (item) { return (item.code ? item.code + ' ' : '') + item.text })
      })
      throw new Error(
        '当前财政账号包含多个单位，且按系统设置单位（' + targetUnitLabel() + '）匹配不唯一：' + errorMessage(error) + '。为防止误操作外单位通知书已停止执行。'
      )
    }
    if (!agency) {
      const sampleText = agencies.slice(0, 8).map(function (item) { return (item.code ? item.code + ' ' : '') + item.text }).join('、')
      trace('单位筛选失败：未匹配到目标单位，拒绝全选合并', {
        targetUnit: targetUnitLabel(),
        sample: agencies.slice(0, 8).map(function (item) { return (item.code ? item.code + ' ' : '') + item.text })
      })
      throw new Error(
        '当前财政账号包含多个单位，但未匹配到系统设置单位（' + targetUnitLabel() + '）。可用单位：' + sampleText + '。为防止误操作外单位通知书已停止执行。'
      )
    }

    status.innerHTML = '正在选择单位：' + escapeHtml(agency.text)
    trace('单位匹配成功', { agency: agency })
    let node = findAgencyNode(doc, agency, true)
    if (!node) {
      trace('可见单位树中暂未找到匹配节点，等待后重试', { agency: agency })
      await sleep(900)
      node = findAgencyNode(doc, agency, true)
    }
    if (!node) {
      const hiddenNode = findAgencyNode(doc, agency, false)
      trace('单位节点查找失败，拒绝全选合并', {
        agency: agency,
        hiddenNode: elementInfo(hiddenNode),
        visibleTreeNodes: visibleTreeNodes.length,
        allTreeNodes: allTreeNodes.length
      })
      throw new Error(
        '当前财政账号包含多个单位，已匹配到本单位（' + agency.text + '）但未找到可点击的单位树节点，为防止误操作外单位通知书已停止执行。'
      )
    }

    // 清理其他已勾选的外单位树节点，确保列表只保留本单位通知书。
    for (let ti = 0; ti < visibleTreeNodes.length; ti++) {
      const otherNode = visibleTreeNodes[ti]
      if (otherNode === node || otherNode.contains(node) || node.contains(otherNode)) continue
      const otherCb = otherNode.querySelector('.tree-checkbox')
      if (otherCb && /tree-checkbox1/.test(String(otherCb.className || ''))) {
        otherCb.click()
      }
    }

    const checkbox = node.querySelector('.tree-checkbox')
    const title = node.querySelector('.tree-title')
    const clickTarget = checkbox || title || node
    trace('准备选择单位节点', {
      node: elementInfo(node),
      clickTarget: elementInfo(clickTarget),
      checkboxClass: checkbox ? String(checkbox.className || '') : ''
    })
    if (checkbox && !/tree-checkbox1/.test(String(checkbox.className || ''))) {
      checkbox.click()
      await sleep(CONFIG.agencyReloadDelay)
      trace('单位节点已点击勾选，等待列表刷新完成', { agency: agency.text })
    } else if (!checkbox) {
      clickTarget.click()
      await sleep(CONFIG.agencyReloadDelay)
      trace('单位节点无复选框，已点击节点并等待列表刷新完成', { agency: agency.text })
    } else {
      trace('单位节点已是选中状态或没有复选框', { agency: agency.text })
    }
    return { skipped: false, agency: agency }
  }

  function setNativeSelectValue(select, value) {
    try {
      const win = select.ownerDocument.defaultView || window
      const proto = win.HTMLSelectElement && win.HTMLSelectElement.prototype
      const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null
      if (descriptor && descriptor.set) descriptor.set.call(select, value)
      else select.value = value
    } catch (error) {
      select.value = value
    }
    const EventCtor = (select.ownerDocument.defaultView && select.ownerDocument.defaultView.Event) || Event
    select.dispatchEvent(new EventCtor('input', { bubbles: true }))
    select.dispatchEvent(new EventCtor('change', { bubbles: true }))
  }

  async function setPageSize(doc) {
    const select = doc.querySelector('select.pagination-page-list')
    if (!select) {
      trace('分页条数控件不存在，跳过切换')
      return false
    }
    const options = Array.from(select.options || []).map(function (option) { return String(option.value || option.text || '') })
    trace('检查分页条数控件', { current: String(select.value), expected: String(CONFIG.pageSize), options: options })
    if (!Array.from(select.options || []).some(function (option) { return String(option.value) === String(CONFIG.pageSize) })) {
      trace('分页条数控件没有目标选项，跳过切换', { expected: CONFIG.pageSize })
      return false
    }
    if (String(select.value) !== String(CONFIG.pageSize)) {
      ensureStatus().innerHTML = '正在切换显示记录条数：' + CONFIG.pageSize
      setNativeSelectValue(select, String(CONFIG.pageSize))
      await sleep(CONFIG.pageReloadDelay)
      trace('分页条数已切换并等待刷新', { value: CONFIG.pageSize })
    } else {
      trace('分页条数已是目标值', { value: CONFIG.pageSize })
    }
    return true
  }

  function findDatagridTable(doc) {
    const tables = Array.from(doc.querySelectorAll('table.datagrid-btable'))
    return tables.length ? tables[0] : null
  }

  function getNoticeDatagrid(doc) {
    const win = doc.defaultView || window
    const jq = win.jQuery || win.$
    const gridTable = findDatagridTable(doc)
    const datagridView = gridTable && gridTable.closest('.datagrid-view')
    const original = datagridView && datagridView.previousElementSibling
    if (jq && original && jq(original).datagrid) return { jq: jq, el: original }
    return null
  }

  function noticeListRowCount(doc) {
    // 注意：不能用 rowsInDoc()（那是按凭证弹窗的 td[field="index"] 过滤的，
    // 入账通知书列表的列字段不同，会数成 0）。优先问 EasyUI datagrid 的数据模型。
    try {
      const grid = getNoticeDatagrid(doc)
      if (grid) {
        const rows = grid.jq(grid.el).datagrid('getRows')
        if (Array.isArray(rows)) return rows.length
      }
    } catch (error) {}
    try {
      const body2 = doc.querySelector('.datagrid-view2 .datagrid-body')
      if (body2) return body2.querySelectorAll('tr.datagrid-row').length
      const anyBody = doc.querySelector('.datagrid-body')
      if (anyBody) return anyBody.querySelectorAll('tr.datagrid-row').length
    } catch (error) {}
    return 0
  }

  function readSelectedNoticeRowSignatures(doc) {
    try {
      const grid = getNoticeDatagrid(doc)
      if (grid) {
        const selections = grid.jq(grid.el).datagrid('getSelections')
        if (Array.isArray(selections) && selections.length > 0) {
          return selections.map(function (row, idx) {
            return String(
              row.id || row.ID || row.voucher_id || row.pay_voucher_id || row.bill_no || row.voucher_no || safeJson(row).slice(0, 180) || idx
            )
          }).sort()
        }
      }
    } catch (error) {}
    try {
      const rows = Array.from(doc.querySelectorAll('tr.datagrid-row-selected, tr.datagrid-row-checked'))
      if (rows.length > 0) {
        return rows.map(function (tr) {
          return normalize(tr.innerText || tr.textContent || '').slice(0, 120)
        }).filter(Boolean).sort()
      }
      const allRows = Array.from(doc.querySelectorAll('table.datagrid-btable tr.datagrid-row'))
      if (allRows.length > 0) {
        return allRows.map(function (tr) {
          return normalize(tr.innerText || tr.textContent || '').slice(0, 120)
        }).filter(Boolean).sort()
      }
    } catch (error) {}
    return []
  }

  function currentSelectionCount(doc) {
    try {
      const grid = getNoticeDatagrid(doc)
      if (grid) {
        const selections = grid.jq(grid.el).datagrid('getSelections')
        if (Array.isArray(selections)) return selections.length
      }
    } catch (error) {}
    try {
      return doc.querySelectorAll('tr.datagrid-row-selected, tr.datagrid-row-checked').length
    } catch (error) {
      return 0
    }
  }

  function selectionDebugInfo(doc) {
    return {
      rowCount: noticeListRowCount(doc),
      selectedClassCount: doc.querySelectorAll('tr.datagrid-row-selected').length,
      checkedClassCount: doc.querySelectorAll('tr.datagrid-row-checked').length,
      headerCheckboxCount: doc.querySelectorAll('.datagrid-header-check input[type="checkbox"], table.datagrid-htable input[type="checkbox"]').length,
      checkedInputCount: doc.querySelectorAll('input[type="checkbox"]:checked').length
    }
  }

  function selectAllRows(doc) {
    try {
      const win = doc.defaultView || window
      const jq = win.jQuery || win.$
      const gridTable = findDatagridTable(doc)
      const datagridView = gridTable && gridTable.closest('.datagrid-view')
      const original = datagridView && datagridView.previousElementSibling
      if (jq && original && jq(original).datagrid) {
        const before = selectionDebugInfo(doc)
        jq(original).datagrid('selectAll')
        const after = selectionDebugInfo(doc)
        try {
          const selections = jq(original).datagrid('getSelections')
          after.datagridSelectionCount = Array.isArray(selections) ? selections.length : null
        } catch (selectionError) {
          after.datagridSelectionCount = null
        }
        trace('全选执行完成：datagrid selectAll', { before: before, after: after })
        const detectedSelectedCount = after.datagridSelectionCount === null
          ? after.selectedClassCount + after.checkedClassCount + after.checkedInputCount
          : after.datagridSelectionCount
        if (!after.rowCount || detectedSelectedCount > 0) {
          return { ok: true, method: 'datagrid', before: before, after: after }
        }
        trace('datagrid selectAll 后未检测到选中行，继续尝试表头复选框', { after: after })
      }
    } catch (error) {
      trace('datagrid selectAll 执行失败，准备尝试表头复选框', { error: errorMessage(error) })
    }

    const checkboxCandidates = Array.from(doc.querySelectorAll('.datagrid-header-check input[type="checkbox"], table.datagrid-htable input[type="checkbox"]'))
    const checkbox = checkboxCandidates.find(function (item) { return isElementVisible(item) }) || checkboxCandidates[0]
    if (checkbox && !checkbox.checked) {
      const before = selectionDebugInfo(doc)
      checkbox.click()
      const after = selectionDebugInfo(doc)
      trace('全选执行完成：表头复选框', { before: before, after: after, checkbox: elementInfo(checkbox) })
      return { ok: true, method: 'header-checkbox', before: before, after: after }
    }
    if (checkbox && checkbox.checked) {
      const current = selectionDebugInfo(doc)
      trace('全选跳过：表头复选框已经选中', { current: current, checkbox: elementInfo(checkbox) })
      return { ok: true, method: 'header-checkbox-already-checked', before: current, after: current }
    }
    const current = selectionDebugInfo(doc)
    trace('全选失败：未找到可用的表头复选框或 datagrid 实例', { current: current })
    return { ok: false, method: 'missing', before: current, after: current }
  }

  function findExactTextElement(doc, label) {
    const nodes = doc.querySelectorAll('a,button,span,div,td,li')
    for (let i = 0; i < nodes.length; i++) {
      if (compactText(nodes[i]) === label) return nodes[i]
    }
    return null
  }

  function clickVoucherButton(doc) {
    let element = doc.getElementById('voucher') || findExactTextElement(doc, '凭证')
    element = getTabInsertTarget(element)
    if (!element) throw new Error('未找到“凭证”按钮')
    trace('准备点击凭证按钮', { element: elementInfo(element) })
    element.click()
  }

  function isDatagridLoading(doc) {
    try {
      return Array.from(doc.querySelectorAll('.datagrid-mask, .datagrid-mask-msg'))
        .some(function (mask) { return isElementVisible(mask) })
    } catch (error) {
      return false
    }
  }

  async function waitForNoticeRows(doc, timeoutMs) {
    // 单位筛选/切换条数后列表是异步重载的：先等 datagrid 的 loading 遮罩消失，
    // 再等行数稳定一拍，避免在“记录还没回来”时就去全选导致选中 0 行。
    const deadline = Date.now() + timeoutMs
    let lastCount = -1
    while (Date.now() < deadline) {
      const loading = isDatagridLoading(doc)
      const count = noticeListRowCount(doc)
      if (!loading && count > 0) {
        if (count === lastCount) return count
        lastCount = count
      } else {
        lastCount = -1
      }
      await sleep(300)
    }
    return noticeListRowCount(doc)
  }

  function selectedRowCount(info) {
    if (!info) return 0
    if (info.datagridSelectionCount !== null && info.datagridSelectionCount !== undefined) {
      return info.datagridSelectionCount
    }
    return (info.selectedClassCount || 0) + (info.checkedClassCount || 0) + (info.checkedInputCount || 0)
  }

  async function prepareNoticeListAndOpenVoucher(mode) {
    const registered = mode === 'registered'
    const noticeDoc = findNoticeListDoc()
    if (!noticeDoc) return null
    trace('定位到入账通知书登记页面', { mode: mode, url: docUrl(noticeDoc), menuid: getMenuId(noticeDoc) })

    assertNoticeTab(noticeDoc, mode)

    if (registered) {
      // 已登记模式：单位、日期等筛选条件由人工在页面上完成，脚本不再自动选单位，
      // 也不覆盖人工已经勾好的行，只负责“把当前筛选结果的凭证合并下来”。
      const preSelected = currentSelectionCount(noticeDoc)
      if (preSelected > 0) {
        ensureStatus().innerHTML = '沿用手工勾选的 ' + preSelected + ' 条记录...'
        trace('已登记模式：沿用人工勾选', { selected: preSelected })
        await sleep(400)
      } else {
        await setPageSize(noticeDoc)
        ensureStatus().innerHTML = '正在等待筛选结果加载...'
        const filteredCount = await waitForNoticeRows(noticeDoc, CONFIG.noticeRowsTimeout)
        trace('已登记模式：筛选结果加载完成', { rowCount: filteredCount })
        if (!filteredCount) {
          throw new Error('当前筛选结果为空，或记录加载超时。请先在页面上筛选出要合并的已登记记录。')
        }
        ensureStatus().innerHTML = '正在全选筛选结果的全部记录...'
        let filteredSelect = selectAllRows(noticeDoc)
        if (filteredSelect.ok && selectedRowCount(filteredSelect.after) === 0 && noticeListRowCount(noticeDoc) > 0) {
          trace('已登记模式：首次全选未选中，稍候重试', { after: filteredSelect.after })
          await sleep(800)
          filteredSelect = selectAllRows(noticeDoc)
        }
        if (!filteredSelect.ok) {
          throw new Error('未找到全选框，无法全选筛选结果。')
        }
        trace('已登记模式：全选完成，准备打开凭证', { selectedCount: selectedRowCount(filteredSelect.after) })
        await sleep(600)
      }
    } else {
      await selectAgencyIfNeeded(noticeDoc)
      await setPageSize(noticeDoc)

      ensureStatus().innerHTML = '正在等待本单位记录加载...'
      const rowCount = await waitForNoticeRows(noticeDoc, CONFIG.noticeRowsTimeout)
      trace('本单位记录加载完成', { rowCount: rowCount })
      if (!rowCount) {
        throw new Error('当前单位没有待登记记录，或记录加载超时。')
      }

      ensureStatus().innerHTML = '正在全选当前单位的全部记录...'
      let selectResult = selectAllRows(noticeDoc)
      // 列表偶发逐行渲染，首次全选可能选中 0 行，稍等再补一次。
      if (selectResult.ok && selectedRowCount(selectResult.after) === 0 && noticeListRowCount(noticeDoc) > 0) {
        trace('首次全选未选中，稍候重试', { after: selectResult.after })
        await sleep(800)
        selectResult = selectAllRows(noticeDoc)
      }
      if (!selectResult.ok) {
        throw new Error('未找到全选框，无法全选待登记记录。')
      }
      runtime.mergedNoticeRowCount = selectedRowCount(selectResult.after) || rowCount
      runtime.mergedNoticeRowSignatures = readSelectedNoticeRowSignatures(noticeDoc)
      trace('全选完成，准备打开凭证', {
        selectedCount: runtime.mergedNoticeRowCount,
        signatureCount: runtime.mergedNoticeRowSignatures.length
      })
      await sleep(600)
    }

    ensureStatus().innerHTML = '正在打开凭证...'
    clickVoucherButton(noticeDoc)
    const rows = await waitForVoucherRows()
    if (!rows || !rows.length) {
      trace('点击凭证后未找到可识别凭证列表', { diagnosis: collectVoucherSearchDiagnosis() })
      throw new Error('点击“凭证”后未找到可下载的凭证列表。' + voucherRecoveryHintText())
    }
    return rows
  }

  function findPdfViewerWindow(win) {
    try {
      if (win.PDFViewerApplication && typeof win.PDFViewerApplication === 'object') return win
    } catch (error) {}

    try {
      const frames = win.frames
      for (let i = 0; i < frames.length; i++) {
        const result = findPdfViewerWindow(frames[i])
        if (result) return result
      }
    } catch (error) {}

    return null
  }

  function findRowsRecursively(win) {
    try {
      const rows = Array.from(win.document.querySelectorAll('tr.datagrid-row')).filter(isVoucherRow)
      if (rows.length > 0) return rows

      const frames = win.frames
      for (let i = 0; i < frames.length; i++) {
        const result = findRowsRecursively(frames[i])
        if (result) return result
      }
    } catch (error) {}

    return null
  }

  function ensureStatus() {
    const existing = document.getElementById('salary-voucher-merge-status')
    if (existing) return existing

    const status = document.createElement('div')
    status.id = 'salary-voucher-merge-status'
    status.style.cssText = [
      'position:fixed',
      'top:60px',
      'left:50%',
      'transform:translateX(-50%)',
      'background:rgba(0,0,0,0.85)',
      'color:#fff',
      'padding:15px 30px',
      'border-radius:30px',
      'font-size:15px',
      'z-index:2147483647',
      'text-align:center',
      'box-shadow:0 4px 15px rgba(0,0,0,0.3)'
    ].join(';')
    document.body.appendChild(status)
    return status
  }

  function resolvePdfUrl(viewerWindow, rawUrl) {
    if (!rawUrl) return ''
    try {
      return new URL(rawUrl, viewerWindow && viewerWindow.location ? viewerWindow.location.href : location.href).href
    } catch (error) {}
    try {
      return new URL(rawUrl, location.href).href
    } catch (error) {}
    return rawUrl
  }

  async function fetchPdfArrayBuffer(viewerWindow, rawUrl) {
    const resolvedUrl = resolvePdfUrl(viewerWindow, rawUrl)
    const fetchFn = viewerWindow && viewerWindow.fetch ? viewerWindow.fetch.bind(viewerWindow) : fetch
    const fetchOptions = { credentials: 'include', cache: 'no-store' }
    let response
    try {
      response = await fetchFn(resolvedUrl, fetchOptions)
    } catch (error) {
      if (resolvedUrl !== rawUrl) response = await fetchFn(rawUrl, fetchOptions)
      else throw error
    }

    const contentType = response && response.headers && response.headers.get
      ? String(response.headers.get('content-type') || '')
      : ''
    if (/text\\/html/i.test(contentType)) {
      let preview = ''
      try { preview = await response.clone().text() } catch (error) {}
      throw new Error('PDF 下载返回了页面内容，请确认登录未失效：' + preview.replace(/\\s+/g, ' ').slice(0, 120))
    }

    const arrayBuffer = await response.arrayBuffer()
    if (!arrayBuffer || arrayBuffer.byteLength < 50) {
      throw new Error('PDF 下载失败：文件为空或过小')
    }
    // 关键：跨 frame 用 viewer 帧的 fetch 取回的 ArrayBuffer 属于 viewer 帧的 realm，
    // pdf-lib（在注入帧的 realm）用 instanceof 校验会判成 “NaN” 类型并抛
    // “pdf must be of type string/Uint8Array/ArrayBuffer”。把字节复制成当前 realm 的
    // Uint8Array 再交给 pdf-lib。离线油猴脚本用页面自身 fetch（同 realm），所以没踩到这个坑。
    const sourceView = new Uint8Array(arrayBuffer)
    const bytes = new Uint8Array(sourceView.length)
    bytes.set(sourceView)
    if (!response.ok) {
      trace('PDF 下载 HTTP 状态非 2xx，继续交给 PDFLib 解析兜底', {
        status: response.status,
        contentType: contentType,
        url: resolvedUrl
      })
    }
    return { arrayBuffer: bytes, url: resolvedUrl, status: response.status, contentType: contentType }
  }

  async function processSingleRow(row, indexNum, mergedPdf, isRetryPhase = false) {
    const currentDelay = isRetryPhase ? CONFIG.retryLoadDelay : CONFIG.loadDelay
    const currentMaxRetries = isRetryPhase ? CONFIG.retryMaxRound2 : CONFIG.retryMax

    try {
      const oldViewer = (findPdfViewerWindow(window) || findPdfViewerWindow(window.top))
      if (oldViewer && oldViewer.PDFViewerApplication) oldViewer.PDFViewerApplication.url = null

      clickVoucherRow(row)

      await sleep(currentDelay)

      let foundUrl = null
      let foundViewerWindow = null
      for (let attempt = 0; attempt <= currentMaxRetries; attempt++) {
        const viewerWindow = (findPdfViewerWindow(window) || findPdfViewerWindow(window.top))
        if (viewerWindow && viewerWindow.PDFViewerApplication && viewerWindow.PDFViewerApplication.url) {
          foundUrl = viewerWindow.PDFViewerApplication.url
          foundViewerWindow = viewerWindow
          break
        }
        if (attempt < currentMaxRetries) await sleep(1000)
      }

      if (!foundUrl) throw new Error('超时未获取到新 PDF URL')

      const pdfDownload = await fetchPdfArrayBuffer(foundViewerWindow || window, foundUrl)
      // 用整轮锁定的同一个 PDFLib 实例加载，保证 srcDoc 与 mergedPdf 同源（见 startBatchProcess 注释）。
      const srcDoc = await (runtime.pdfLib || window.PDFLib).PDFDocument.load(pdfDownload.arrayBuffer)
      const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices())
      copiedPages.forEach((page) => mergedPdf.addPage(page))

      row.style.backgroundColor = '#dff0d8'
      console.log('序号 ' + indexNum + ': 成功，重试模式=' + isRetryPhase)
      trace('凭证 PDF 下载成功', {
        index: indexNum,
        retry: isRetryPhase,
        status: pdfDownload.status,
        contentType: pdfDownload.contentType,
        url: pdfDownload.url
      })
      return true
    } catch (error) {
      const message = errorMessage(error)
      runtime.lastRowError = message
      row.style.backgroundColor = '#f2dede'
      console.warn('序号 ' + indexNum + ': 失败 - ' + message)
      trace('凭证 PDF 下载失败', { index: indexNum, retry: isRetryPhase, error: message })
      return false
    }
  }

  // ===== 收尾登记：关闭预览 → 回列表全选 → 登记 → 确定（依据 一体化录制-20260625 的实测点击）=====

  function findVisibleByExactText(scope, selector, label) {
    const nodes = Array.from(scope.querySelectorAll(selector))
    for (let i = 0; i < nodes.length; i++) {
      if (isElementVisible(nodes[i]) && compactText(nodes[i]) === label) return nodes[i]
    }
    return null
  }

  function clickCloseVoucherPreview() {
    // 录制：div.top-btn-box > span.top-btn，文字“关闭”（同排还有 打印/上一联/下一联）
    const docs = getAllDocs(window.top || window)
    for (let i = 0; i < docs.length; i++) {
      const btn = findVisibleByExactText(docs[i], '.top-btn-box span.top-btn, span.top-btn', '关闭')
      if (btn) {
        trace('收尾：点击关闭预览', { frame: docUrl(docs[i]) })
        btn.click()
        return true
      }
    }
    return false
  }

  function findRegisterButton(doc) {
    // 录制：div#north-btn > div > a.easyui-linkbutton.action-btn，文字“登记”
    const north = doc.getElementById('north-btn')
    const scope = north || doc
    return (
      findVisibleByExactText(scope, 'a.easyui-linkbutton, a.action-btn, a.l-btn', '登记') ||
      findVisibleByExactText(doc, 'a.easyui-linkbutton, a.action-btn, a.l-btn, button', '登记')
    )
  }

  async function confirmRegisterDialog() {
    // 录制：弹窗“提示／确定登记吗？／确定 取消”，点 .windowContentBot > button 文字“确定”
    const deadline = Date.now() + 12000
    while (Date.now() < deadline) {
      const docs = getAllDocs(window.top || window)
      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i]
        const dialogs = Array.from(doc.querySelectorAll('div')).filter(function (el) {
          return isElementVisible(el) && /确定登记吗/.test(compactText(el))
        })
        for (let j = 0; j < dialogs.length; j++) {
          const ok = findVisibleByExactText(dialogs[j], 'button, a, span.l-btn-left', '确定')
          if (ok) {
            trace('收尾：在确认框点击确定', { frame: docUrl(doc) })
            ok.click()
            return true
          }
        }
        const foot = findVisibleByExactText(doc, '.windowContentBot button, .windowContentBot a', '确定')
        if (foot) {
          trace('收尾：在弹窗底部点击确定', { frame: docUrl(doc) })
          foot.click()
          return true
        }
      }
      await sleep(400)
    }
    return false
  }

  async function completeRegistration() {
    const status = ensureStatus()
    trace('开始收尾登记流程')

    status.style.backgroundColor = 'rgba(0,120,200,0.92)'
    status.innerHTML = '正在关闭凭证预览...'
    const closed = clickCloseVoucherPreview()
    trace('收尾：关闭预览结果', { closed: closed })
    await sleep(1800)

    const noticeDoc = findNoticeListDoc()
    if (!noticeDoc) {
      trace('收尾中止：未找到入账通知书列表')
      return { ok: false, reason: '未回到入账通知书列表' }
    }

    if (!runtime.mergedNoticeRowSignatures) {
      const agencies = await readAgencies(noticeDoc)
      if (agencies.length > 1) {
        trace('收尾中止：多单位账号未经过本单位待登记列表筛选确认，跳过自动全选登记', { agencyCount: agencies.length })
        return { ok: false, reason: '多单位账号未经过本单位筛选确认，请核对列表仅含本单位记录后手动点击登记' }
      }
    }

    status.innerHTML = '正在等待列表并重新全选...'
    await waitForNoticeRows(noticeDoc, CONFIG.noticeRowsTimeout)
    let sel = selectAllRows(noticeDoc)
    if (!sel.ok || selectedRowCount(sel.after) === 0) {
      await sleep(800)
      sel = selectAllRows(noticeDoc)
    }
    const afterSelectedCount = selectedRowCount(sel.after)
    trace('收尾：全选待登记记录', { ok: sel.ok, selected: afterSelectedCount })
    if (!sel.ok || afterSelectedCount === 0) {
      return { ok: false, reason: '回到列表后未能全选待登记记录' }
    }
    if (runtime.mergedNoticeRowCount && afterSelectedCount !== runtime.mergedNoticeRowCount) {
      trace('收尾中止：当前选中记录数与合并前不一致', {
        before: runtime.mergedNoticeRowCount,
        after: afterSelectedCount
      })
      return {
        ok: false,
        reason: '当前待登记记录数（' + afterSelectedCount + '）与已合并记录数（' + runtime.mergedNoticeRowCount + '）不一致，请人工核对后手动登记'
      }
    }
    if (runtime.mergedNoticeRowSignatures && runtime.mergedNoticeRowSignatures.length > 0) {
      const currentSignatures = readSelectedNoticeRowSignatures(noticeDoc)
      const sameSignatures =
        currentSignatures.length === runtime.mergedNoticeRowSignatures.length &&
        currentSignatures.every(function (sig, idx) {
          return sig === runtime.mergedNoticeRowSignatures[idx]
        })
      if (!sameSignatures) {
        trace('收尾中止：当前选中单据集合与已合并单据集合不一致', {
          beforeCount: runtime.mergedNoticeRowSignatures.length,
          afterCount: currentSignatures.length
        })
        return {
          ok: false,
          reason: '当前待登记列表单据与已合并的本单位单据不一致，为防止误登记其他单据已停止自动登记，请人工核对后手动登记'
        }
      }
    }
    await sleep(600)

    status.innerHTML = '正在点击“登记”...'
    const register = findRegisterButton(noticeDoc)
    if (!register) {
      trace('收尾中止：未找到登记按钮', { diagnosis: collectVoucherSearchDiagnosis() })
      return { ok: false, reason: '未找到“登记”按钮' }
    }
    register.click()
    trace('收尾：已点击登记')

    status.innerHTML = '正在确认登记...'
    const confirmed = await confirmRegisterDialog()
    if (!confirmed) {
      trace('收尾中止：未弹出“确定登记吗”确认框或未点到确定')
      return { ok: false, reason: '未能确认登记（确认框未出现）' }
    }
    trace('收尾：已确认登记')
    await sleep(1500)
    return { ok: true }
  }

  async function startBatchProcess(mode) {
    // mode: 'pending'（默认，待登记：自动选单位 + 合并后收尾登记）
    //       'registered'（已登记：筛选人工做，只合并下载，绝不登记）
    const currentMode = mode === 'registered' ? 'registered' : 'pending'
    const registered = currentMode === 'registered'
    const stateHost = mergeStateHost()
    if (stateHost.__voucherMergeRunning) {
      alert('凭证合并任务正在运行，请等待当前任务完成。')
      return { ok: false, message: 'running' }
    }

    stateHost.__voucherMergeRunning = true
    trace('开始自动合并任务', {
      mode: currentMode,
      autoStart: AUTO_START,
      targetUnit: targetUnitLabel(),
      url: location.href
    })

    try {
      if (!window.PDFLib || !window.PDFLib.PDFDocument) {
        trace('自动合并中止：PDFLib 未加载')
        alert('PDF 合并库加载失败，请重新打开一体化对接页后再试。')
        return { ok: false, message: 'pdf-lib missing' }
      }

      // 关键：脚本会被反复注入，每次注入都会重新执行 pdf-lib 包并把 window.PDFLib 换成
      // 一套全新的类对象。整轮合并必须锁定同一个 PDFLib 实例——否则先建的 mergedPdf 与
      // 后加载的 srcDoc 会分属不同实例，copyPages 的 instanceof 校验失败（报 srcDoc 类型 NaN）。
      const pdfLib = window.PDFLib
      runtime.pdfLib = pdfLib

      let targetRows =
        findVoucherRowsRecursively(window) || findVoucherRowsRecursively(window.top)
      trace('检查当前是否已打开凭证列表', { count: targetRows ? targetRows.length : 0 })
      if (!targetRows || targetRows.length === 0) {
        trace('未找到已打开凭证列表，准备从入账通知书登记页面自动打开')
        targetRows = await prepareNoticeListAndOpenVoucher(currentMode)
      }
      if (!targetRows || targetRows.length === 0) {
        trace('凭证列表仍为空，尝试按普通数据行兜底查找')
        targetRows = findRowsRecursively(window) || findRowsRecursively(window.top)
      }
      if (!targetRows || targetRows.length === 0) {
        trace('自动合并中止：未找到凭证数据行')
        alert(
          registered
            ? '未找到凭证数据行。请先在“已登记”页签筛选出要合并的记录，再点击“已登记合并”。'
            : '未找到凭证数据行。请先进入直接支付入账通知书登记页面或凭证列表页面，再点击“自动合并”。'
        )
        return { ok: false, message: 'rows missing' }
      }

      trace('自动合并无需确认，直接开始遍历', { rows: targetRows.length })

      const mergedPdf = await pdfLib.PDFDocument.create()
      const status = ensureStatus()
      let successCount = 0
      const failedRows = []
      const failureReasons = []
      trace('开始遍历凭证行', { rows: targetRows.length })

      for (let i = 0; i < targetRows.length; i++) {
        const row = targetRows[i]
        const indexNum = getRowIndexText(row, i + 1)
        status.innerHTML =
          '<b>第 1 轮</b>: ' +
          (i + 1) +
          '/' +
          targetRows.length +
          '（序号: ' +
          escapeHtml(indexNum) +
          '）<br><span style="font-size:12px;color:#ccc">成功: ' +
          successCount +
          ' | 暂败: ' +
          failedRows.length +
          '</span>'

        const success = await processSingleRow(row, indexNum, mergedPdf, false)
        if (success) successCount++
        else {
          failedRows.push({ row, index: indexNum })
          if (runtime.lastRowError) failureReasons.push(runtime.lastRowError)
        }

        await sleep(CONFIG.processDelay)
      }

      if (failedRows.length > 0) {
        status.style.backgroundColor = 'rgba(200,100,0,0.9)'
        for (let i = 0; i < failedRows.length; i++) {
          const item = failedRows[i]
          status.innerHTML =
            '<b>第 2 轮补录</b>: ' +
            (i + 1) +
            '/' +
            failedRows.length +
            '<br>正在重试序号: <b>' +
            escapeHtml(item.index) +
            '</b>'

          const success = await processSingleRow(item.row, item.index, mergedPdf, true)
          if (success) successCount++
          else if (runtime.lastRowError) failureReasons.push(runtime.lastRowError)
        }
      }

      if (successCount > 0 && mergedPdf.getPageCount() > 0) {
        status.innerHTML = '正在生成最终 PDF，稍等片刻...'
        status.style.backgroundColor = 'rgba(0,150,0,0.9)'

        const finalPdfBytes = await mergedPdf.save()
        const blob = new Blob([finalPdfBytes], { type: 'application/pdf' })
        const link = document.createElement('a')
        const objectUrl = URL.createObjectURL(blob)
        const now = new Date()
        const dateStr =
          String(now.getFullYear()) +
          String(now.getMonth() + 1).padStart(2, '0') +
          String(now.getDate()).padStart(2, '0')
        link.href = objectUrl
        link.download =
          '财政凭证合并版_' + (registered ? '已登记_' : '') + dateStr + '_(总' + successCount + '张).pdf'
        link.click()
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      }

      const failedCount = targetRows.length - successCount
      if (failedCount > 0) {
        const distinctReasons = Array.from(new Set(failureReasons)).slice(0, 3)
        const reasonText = distinctReasons.length ? '失败原因：' + distinctReasons.join('；') : ''
        trace('凭证合并完成但存在失败', {
          successCount: successCount,
          failedCount: failedCount,
          reasons: distinctReasons
        })
        status.style.backgroundColor = 'rgba(180,0,0,0.9)'
        status.innerHTML =
          '处理完成，仍有 <b>' + failedCount + '</b> 条失败。' +
          (reasonText ? '<br><span style="font-size:12px;color:#ffdede">' + escapeHtml(reasonText) + '</span>' : '')
        alert(
          '处理完成，但仍有 ' +
          failedCount +
          ' 条失败。请检查变红色的行。\\n\\n' +
          (reasonText ? reasonText + '\\n\\n' : '') +
          '人工恢复：可先手工点红色行，确认右侧 PDF 可以打开，再重新点击“自动合并”补跑。'
        )
      } else {
        trace('凭证合并全部成功', { mode: currentMode, successCount: successCount })
        if (registered) {
          // 已登记的记录不能再点“登记”，这里只提示合并完成。
          status.innerHTML = '已登记凭证全部下载合并成功。'
          setTimeout(() => status.remove(), 3000)
          return { ok: true, successCount, failedCount, registered: false, mode: currentMode }
        }
        if (!AUTO_REGISTER) {
          status.innerHTML = '全部下载合并成功。'
          setTimeout(() => status.remove(), 3000)
          return { ok: true, successCount, failedCount, registered: false }
        }

        status.style.backgroundColor = 'rgba(0,150,0,0.9)'
        status.innerHTML = '全部下载合并成功，正在完成登记...'
        // 下载交给主进程异步存盘，这里先稍等再做收尾点击，避免和下载竞争
        await sleep(1500)

        let registerResult = { ok: false, reason: '未执行' }
        try {
          registerResult = await completeRegistration()
        } catch (registerError) {
          registerResult = { ok: false, reason: errorMessage(registerError) }
          trace('收尾登记异常', { error: errorMessage(registerError) })
        }

        if (registerResult.ok) {
          status.style.backgroundColor = 'rgba(0,150,0,0.9)'
          status.innerHTML = '全部下载合并并登记完成。'
          setTimeout(() => status.remove(), 4000)
        } else {
          status.style.backgroundColor = 'rgba(200,120,0,0.95)'
          status.innerHTML =
            '合并下载已成功，但自动登记未完成：' + escapeHtml(registerResult.reason || '') +
            voucherRegisterRecoveryHintHtml()
        }
        return { ok: true, successCount, failedCount, registered: registerResult.ok }
      }

      return { ok: true, successCount, failedCount }
    } catch (error) {
      const message = errorMessage(error)
      trace('自动合并失败', { error: message })
      try {
        const status = ensureStatus()
        status.style.backgroundColor = 'rgba(180,0,0,0.9)'
        status.innerHTML =
          '自动合并失败：' +
          escapeHtml(message) +
          voucherRecoveryHintHtml() +
          '<br><span style="font-size:12px;color:#ffdede">请打开控制台搜索 [voucher-merge] 查看调试日志。</span>'
      } catch (statusError) {}
      try {
        alert(
          '自动合并失败：' +
          message +
          '\\n\\n人工恢复：' +
          voucherRecoveryHintText() +
          '\\n\\n调试日志已输出到控制台，请搜索 [voucher-merge]。'
        )
      } catch (alertError) {}
      return { ok: false, message: message, trace: traceLog.slice() }
    } finally {
      stateHost.__voucherMergeRunning = false
    }
  }

  function compactText(element) {
    return (element && (element.innerText || element.textContent) ? element.innerText || element.textContent : '')
      .replace(/\\s+/g, '')
      .trim()
  }

  function findTextElement(doc, labels) {
    const nodes = doc.querySelectorAll('a,button,span,div,td,li')
    for (let i = 0; i < labels.length; i++) {
      for (let j = 0; j < nodes.length; j++) {
        if (compactText(nodes[j]) === labels[i]) return nodes[j]
      }
    }
    return null
  }

  function getTabInsertTarget(element) {
    if (!element || !element.closest) return element
    return element.closest('li,a,button,td') || element
  }

  // 挂载点探测每秒跑一次、且要扫遍所有 frame，所以一律用 textContent：
  // innerText 会强制整篇文档重排，是之前 webview 卡顿的主因之一。
  function rawText(element) {
    try {
      return String((element && element.textContent) || '').replace(/\\s+/g, '').trim()
    } catch (error) {
      return ''
    }
  }

  function findRawTextElement(doc, label, selector) {
    let nodes = []
    try {
      nodes = doc.querySelectorAll(selector)
    } catch (error) {
      return null
    }
    for (let i = 0; i < nodes.length; i++) {
      if (rawText(nodes[i]) === label) return nodes[i]
    }
    return null
  }

  function findVoucherRegisteredTabMount(doc) {
    if (rawText(doc.body).indexOf('直接支付入账通知书') < 0) return null

    const textElement = findRawTextElement(doc, '已登记', 'span,a,li,td')
    if (!textElement) return null

    const targetElement = getTabInsertTarget(textElement)
    return { doc, targetElement }
  }

  function findAlternateTopNavMount(doc) {
    const topNav = doc.getElementById('topnav')
    if (!topNav) return null

    const spans = topNav.querySelectorAll('span')
    for (let i = 0; i < spans.length; i++) {
      if (rawText(spans[i]).indexOf('已登记') >= 0) {
        return { doc, targetElement: spans[i] }
      }
    }
    return null
  }

  const MERGE_BUTTONS = [
    { id: 'my-merge-btn', text: '自动合并', color: '#6610f2', mode: 'pending' },
    { id: 'my-merge-registered-btn', text: '已登记合并', color: '#0f766e', mode: 'registered' }
  ]

  function findButtonMount(win) {
    try {
      const doc = win.document
      const existing = doc.getElementById(MERGE_BUTTONS[0].id)
      if (existing) return { existing, doc }

      const voucherRegisteredTabMount = findVoucherRegisteredTabMount(doc)
      if (voucherRegisteredTabMount) return voucherRegisteredTabMount

      const alternateTopNavMount = findAlternateTopNavMount(doc)
      if (alternateTopNavMount) return alternateTopNavMount

      const frames = win.frames
      for (let i = 0; i < frames.length; i++) {
        const result = findButtonMount(frames[i])
        if (result) return result
      }
    } catch (error) {}

    return null
  }

  function createMergeButton(doc, spec, marginLeft) {
    const btn = doc.createElement('span')
    btn.id = spec.id
    btn.innerText = spec.text
    btn.style.cssText =
      'display:inline-block;margin-left:' +
      marginLeft +
      ';padding:5px 15px;background-color:' +
      spec.color +
      ';color:white;border-radius:4px;cursor:pointer;font-size:14px;font-weight:bold;vertical-align:middle;line-height:20px;box-shadow:0 2px 4px rgba(0,0,0,0.1);'
    btn.onclick = function (event) {
      event.stopPropagation()
      startBatchProcess(spec.mode)
    }
    return btn
  }

  function injectButton() {
    if (document.visibilityState === 'hidden' || window.__laojiuPortalPassiveVisible === false) return // passive UI probe only
    // 脚本会被注入到每一个 frame；从当前 frame 自己的 window 开始扫，
    // 跨域 frame 不会互相打扰（油猴脚本就是这个行为）。
    const mount = findButtonMount(window) || findButtonMount(window.top)
    if (!mount || !mount.doc) return

    // 顶栏挂两个按钮：待登记走原来的“自动合并（含收尾登记）”，
    // 已登记走“已登记合并”（筛选人工做，只合并下载）。
    // 老版本可能只注入过第一个按钮，这里按钮各自补齐。
    const doc = mount.doc
    let anchor = mount.existing || mount.targetElement
    if (!anchor) return

    for (let i = 0; i < MERGE_BUTTONS.length; i++) {
      const spec = MERGE_BUTTONS[i]
      const existing = doc.getElementById(spec.id)
      if (existing) {
        anchor = existing
        continue
      }
      // 第一个按钮和页签之间留出录制里那段间距，后续按钮之间只留小间距。
      const btn = createMergeButton(doc, spec, i === 0 ? CONFIG.leftMargin : '8px')
      if (anchor.tagName === 'TD' && anchor.parentNode && anchor.parentNode.tagName === 'TR') {
        const cell = doc.createElement('td')
        cell.appendChild(btn)
        anchor.parentNode.insertBefore(cell, anchor.nextSibling)
        anchor = cell
      } else if (anchor.parentNode) {
        anchor.parentNode.insertBefore(btn, anchor.nextSibling)
        anchor = btn
      }
    }
  }

  function configure(nextTargetUnit) {
    runtime.targetUnit = nextTargetUnit || { unitFullName: '', unitImportCode: '' }
  }

  window.__salaryVoucherMerge = {
    version: SCRIPT_VERSION,
    startBatchProcess,
    startRegisteredMerge: function () { return startBatchProcess('registered') },
    injectButton,
    configure,
    getTrace: function () { return traceLog.slice() }
  }
  // injectButton 本身就是从 window.top 扫全树的，顶层那份定时器已经覆盖所有同源子 frame。
  // 每个 frame 各跑一个定时器 = N 个 frame × 扫 N 篇文档，白白放大 N 倍。
  function shouldRunInjectTimer() {
    try {
      if (window.top === window) return true
      return !(window.top && window.top.document)
    } catch (error) {
      return true
    }
  }

  window.addEventListener('load', injectButton)
  if (shouldRunInjectTimer()) {
    window.__salaryVoucherMergeTimer = window.__salaryVoucherMergeTimer || setInterval(injectButton, 1000)
  }
  injectButton()

  if (AUTO_START) return startBatchProcess(AUTO_START_MODE)
  return { ok: true, message: 'installed' }
  })()
})()
`
}
