import {
  createDefaultAutoVoucherGenerateRuleLibrary,
  type AutoVoucherGenerateRuleLibrary
} from '~/autoVoucherGenerateRules'

type AutoVoucherGenerateScriptOptions = {
  autoStart?: boolean
  ruleLibrary?: AutoVoucherGenerateRuleLibrary
}

const ACCOUNTING_VOUCHER_MENUID = 'a5c71d37157b4b2e9d68a701caf0e6e9'
const BILL_TYPE_ID = 3

export function buildAutoVoucherGenerateScript(options: AutoVoucherGenerateScriptOptions = {}): string {
  const autoStart = options.autoStart ?? false
  const ruleLibrary = options.ruleLibrary || createDefaultAutoVoucherGenerateRuleLibrary()

  return `
;(async function installAutoVoucherGenerate() {
  const AUTO_START = ${autoStart ? 'true' : 'false'}
  const RULE_LIBRARY = ${JSON.stringify(ruleLibrary)}
  const VERSION = '20260621-auto-voucher-generate-direct-pay-' + String((RULE_LIBRARY && (RULE_LIBRARY.updatedAt || RULE_LIBRARY.libraryVersion)) || 'default')
  const BTN_ID = 'zhangwu-auto-voucher-generate-btn'
  const STATUS_ID = 'zhangwu-auto-voucher-generate-status'
  const DEFAULT_MENUID = ${JSON.stringify(ACCOUNTING_VOUCHER_MENUID)}
  const BILL_TYPE_ID = ${JSON.stringify(BILL_TYPE_ID)}

  window.__zhangwuAutoVoucherGenerateRuleLibrary = RULE_LIBRARY

  if (window.__zhangwuAutoVoucherGenerate && window.__zhangwuAutoVoucherGenerate.version === VERSION && !AUTO_START) {
    window.__zhangwuAutoVoucherGenerate.injectButton()
    return { ok: true, message: 'installed' }
  }

  if (window.__zhangwuAutoVoucherGenerateTimer) {
    clearInterval(window.__zhangwuAutoVoucherGenerateTimer)
    window.__zhangwuAutoVoucherGenerateTimer = null
  }

  var running = false

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms) })
  }

  function normalize(value) {
    return String(value || '').replace(/\\s+/g, '').trim()
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function isVisible(el) {
    try {
      var style = el.ownerDocument.defaultView.getComputedStyle(el)
      var rect = el.getBoundingClientRect()
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
    } catch (error) {
      return true
    }
  }

  function getReachableDocs(win, out, seen) {
    out = out || []
    seen = seen || []
    if (!win || seen.indexOf(win) >= 0) return out
    seen.push(win)
    try {
      if (win.document && out.indexOf(win.document) < 0) out.push(win.document)
    } catch (error) {}
    try {
      for (var i = 0; i < win.frames.length; i++) getReachableDocs(win.frames[i], out, seen)
    } catch (error) {}
    return out
  }

  function getAllDocs() {
    var docs = getReachableDocs(window)
    try {
      if (window.top && window.top !== window) docs = getReachableDocs(window.top, docs)
    } catch (error) {}
    return docs
  }

  function findButton(doc, text) {
    var wanted = normalize(text)
    var nodes = []
    try {
      nodes = Array.prototype.slice.call(doc.querySelectorAll('button,a,span.l-btn-text,input[type="button"],input[type="submit"]'))
    } catch (error) {
      return null
    }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i]
      if (!isVisible(el)) continue
      var value = normalize(el.value || el.innerText || el.textContent || el.title || '')
      if (value === wanted) return el
    }
    return null
  }

  function getButtonAnchor(el) {
    if (!el || !el.closest) return el
    return el.closest('a,button') || el
  }

  function isVoucherGeneratedUrl(url) {
    return /gld-web\\/gl\\/html\\/transact\\/VoucherGenerated\\.html/i.test(String(url || ''))
  }

  function isVoucherGeneratedPage(doc) {
    try {
      if (isVoucherGeneratedUrl(doc.location && doc.location.href)) return true
    } catch (error) {}
    // 这条判断每 1.2 秒对每篇文档跑一次，顺序很重要：
    // 先做便宜的 textContent 文本闸门（innerText 会强制整篇重排），
    // 绝大多数 frame 在这里就出局，不必再走 findButton（每个候选节点一次
    // getComputedStyle + getBoundingClientRect）。
    var text = normalize(doc.body && doc.body.textContent)
    if (text.indexOf('凭证') < 0 || text.indexOf('查询') < 0) return false
    if (text.indexOf('单据') < 0 && text.indexOf('直接支付') < 0) return false
    return !!(doc.getElementById('credGen') || findButton(doc, '生成'))
  }

  function findTargetPageDoc() {
    var docs = getAllDocs()
    for (var i = 0; i < docs.length; i++) {
      if (isVoucherGeneratedPage(docs[i])) return docs[i]
    }
    return null
  }

  function parseQueryParam(url, name) {
    var re = new RegExp('[?&]' + name + '=([^&#]+)')
    var match = re.exec(String(url || ''))
    return match ? decodeURIComponent(match[1]) : ''
  }

  function getMenuId(win) {
    try {
      var fromLocation = parseQueryParam(win.location && win.location.href, 'menuid')
      if (fromLocation) return fromLocation
    } catch (error) {}
    return DEFAULT_MENUID
  }

  function ensureStatus(doc) {
    doc = doc || document
    var el = doc.getElementById(STATUS_ID)
    if (el) return el
    el = doc.createElement('div')
    el.id = STATUS_ID
    el.style.cssText = [
      'position:fixed','top:88px','right:24px','min-width:340px','max-width:620px',
      'padding:14px 18px','background:rgba(33,33,33,0.92)','color:#fff',
      'border-radius:8px','font-size:13px','line-height:1.6','white-space:pre-wrap',
      'box-shadow:0 6px 20px rgba(0,0,0,0.35)','z-index:2147483647'
    ].join(';')
    doc.body.appendChild(el)
    return el
  }

  function status(doc, text, kind) {
    var el = ensureStatus(doc)
    el.textContent = text
    if (kind === 'ok') el.style.background = 'rgba(38,128,80,0.95)'
    else if (kind === 'err') el.style.background = 'rgba(180,40,40,0.95)'
    else if (kind === 'warn') el.style.background = 'rgba(178,112,32,0.95)'
    else el.style.background = 'rgba(33,33,33,0.92)'
    try { console.log('[zhangwu-auto-voucher-generate]', text) } catch (error) {}
  }

  function clearStatusLater(doc, ms) {
    setTimeout(function () {
      try {
        var el = doc.getElementById(STATUS_ID)
        if (el && el.parentNode) el.parentNode.removeChild(el)
      } catch (error) {}
    }, ms || 10000)
  }

  function getJQuery(win) {
    try {
      return win.jQuery || win.$ || null
    } catch (error) {
      return null
    }
  }

  function rowLooksLikeBill(row) {
    if (!row || typeof row !== 'object') return false
    return !!(row.bill_id || row.bill_no || row.pay_cert_no || row.pay_voucher_no || row.pay_note_id)
  }

  function uniqueRows(rows) {
    var out = []
    var seen = {}
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i]
      if (!rowLooksLikeBill(row)) continue
      var key = String(row.bill_id || row.bill_no || row.pay_cert_no || row.pay_note_id || JSON.stringify(row).slice(0, 200))
      if (seen[key]) continue
      seen[key] = true
      out.push(row)
    }
    return out
  }

  function findBillGrid(win) {
    var $ = getJQuery(win)
    if (!$) return null
    var candidates = []
    try {
      $('table').each(function () { candidates.push(this) })
      $('.easyui-datagrid').each(function () { candidates.push(this) })
    } catch (error) {}

    var best = null
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i]
      try {
        var grid = $(el)
        var rows = grid.datagrid('getRows') || []
        var billRows = uniqueRows(rows)
        if (!billRows.length) continue
        var selections = []
        try { selections = uniqueRows(grid.datagrid('getSelections') || []) } catch (error) {}
        var score = billRows.length + selections.length * 10
        if (!best || score > best.score) best = { grid: grid, rows: billRows, selections: selections, score: score }
      } catch (error) {}
    }
    return best
  }

  function cloneForPost(rows) {
    return JSON.parse(JSON.stringify(rows || []))
  }

  function cleanCode(value) {
    return String(value == null ? '' : value).replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  }

  function textValue(value) {
    return String(value == null ? '' : value).replace(/\\s+/g, ' ').trim()
  }

  function fieldValue(row, field) {
    if (!row) return ''
    if (field === 'gov_exp_eco_code') return textValue(row.gov_exp_eco_code || row.gov_bgt_eco_code || row.gov_exp_eco_defCode)
    if (field === 'gov_exp_eco_name') return textValue(row.gov_exp_eco_name || row.gov_bgt_eco_name || row.gov_exp_eco_code_name)
    if (field === 'expense_eco_code') return textValue(row.__autoExpenseEcoCode || row.exp_eco_code || row.dep_bgt_eco_code || row.exp_eco_defCode)
    if (field === 'expense_eco_name') return textValue(row.__autoExpenseEcoName || row.exp_eco_name || row.dep_bgt_eco_name || row.exp_eco_code_name)
    if (field === 'bill_type') return textValue(
      row.bill_type_name || row.billTypeName || row.bill_type || row.billType ||
      row.business_type_name || row.businessTypeName || row.business_type || row.businessType ||
      row.pay_type_name || row.payTypeName || row.pay_type || row.payType ||
      row.voucher_type_name || row.voucherTypeName || row.voucher_type || row.voucherType ||
      row.doc_type_name || row.docTypeName || row.doc_type || row.docType
    )
    if (field === 'payee_name') return textValue(row.hold_s1 || row.payee_acct_name || row.payee_name || row.payee_acct_name_name)
    if (field === 'summary') return textValue(row.summary || row.use_des || row.remark)
    return ''
  }

  function rowStringValues(row) {
    var values = []
    try {
      Object.keys(row || {}).forEach(function (key) {
        var value = row[key]
        if (typeof value === 'string' || typeof value === 'number') values.push(String(value))
      })
    } catch (error) {}
    return values
  }

  function moneyValue(value) {
    var raw = String(value == null ? '' : value)
      .replace(/,/g, '')
      .replace(/[￥¥\\s]/g, '')
    if (/^\\(.+\\)$/.test(raw)) raw = '-' + raw.slice(1, -1)
    var n = Number(raw)
    return Number.isFinite(n) ? n : 0
  }

  function hasNegativeAmount(row) {
    var fields = [
      'pay_refund_amount', 'payRefundAmount', 'pay_refund_amt', 'payRefundAmt',
      'pay_money', 'payMoney', 'pay_amt', 'payAmt', 'pay_amount', 'payAmount',
      'amount', 'amt', 'sum_money', 'sumMoney', 'budget_money', 'budgetMoney',
      'realAmt', 'real_amt', 'apply_amount', 'applyAmount', 'bill_money', 'billMoney',
      'use_money', 'useMoney', 'money'
    ]
    for (var i = 0; i < fields.length; i++) {
      if (row && row[fields[i]] != null && moneyValue(row[fields[i]]) < 0) return true
    }
    return false
  }

  function isRefundPaymentRow(row) {
    var billTypeText = normalize(fieldValue(row, 'bill_type'))
    var allText = normalize(rowStringValues(row).join(' '))
    if (billTypeText.indexOf('支付退款') >= 0 || allText.indexOf('支付退款') >= 0) return true
    return (billTypeText.indexOf('退款') >= 0 || allText.indexOf('退款') >= 0) && hasNegativeAmount(row)
  }

  function firstValue(row, keys) {
    for (var i = 0; i < keys.length; i++) {
      var value = row && row[keys[i]]
      if (value !== undefined && value !== null && String(value).trim() !== '') return value
    }
    return ''
  }

  function paymentAmount(row) {
    return moneyValue(firstValue(row, [
      'pay_refund_amount', 'payRefundAmount', 'pay_refund_amt', 'payRefundAmt',
      'pay_money', 'payMoney', 'pay_amt', 'payAmt', 'pay_amount', 'payAmount',
      'amount', 'amt', 'sum_money', 'sumMoney', 'budget_money', 'budgetMoney',
      'realAmt', 'real_amt', 'apply_amount', 'applyAmount', 'bill_money', 'billMoney',
      'use_money', 'useMoney', 'money'
    ]))
  }

  function normCodeValue(value) {
    return cleanCode(value)
  }

  function normTextValue(value) {
    return normalize(value)
  }

  function normAccountValue(value) {
    return String(value == null ? '' : value).replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  }

  function identityValue(row, kind) {
    if (kind === 'payeeAccount') return normAccountValue(firstValue(row, [
      'payee_acct_no', 'payeeAcctNo', 'payee_account', 'payeeAccount', 'rec_acct_no', 'recAcctNo'
    ]))
    if (kind === 'payeeName') return normTextValue(firstValue(row, [
      'hold_s1', 'payee_acct_name', 'payeeAcctName', 'payee_name', 'payeeName', 'payee_acct_name_name'
    ]))
    if (kind === 'budgetProject') return normTextValue(firstValue(row, [
      'budget_project', 'budgetProject', 'pro_name', 'proName', 'dep_pro_name', 'depProName', 'project_name', 'projectName'
    ]))
    if (kind === 'budgetUnit') {
      return normCodeValue(firstValue(row, ['agency_code', 'agencyCode', 'budget_unit_code', 'budgetUnitCode'])) ||
        normTextValue(firstValue(row, ['agency_name', 'agencyName', 'budget_unit_name', 'budgetUnitName', 'budget_unit', 'budgetUnit']))
    }
    if (kind === 'govEco') {
      return normCodeValue(firstValue(row, [
        'gov_exp_eco_code', 'gov_bgt_eco_code', 'gov_exp_eco_defCode', 'gov_economic_code', 'govEconomicCode'
      ])) || normTextValue(firstValue(row, [
        'gov_exp_eco_name', 'gov_bgt_eco_name', 'gov_exp_eco_code_name', 'gov_economic_name', 'govEconomicName'
      ]))
    }
    if (kind === 'deptEco') {
      return normCodeValue(firstValue(row, [
        'exp_eco_code', 'dep_bgt_eco_code', 'exp_eco_defCode', 'dept_economic_code', 'deptEconomicCode'
      ])) || normTextValue(firstValue(row, [
        'exp_eco_name', 'dep_bgt_eco_name', 'exp_eco_code_name', 'dept_economic_name', 'deptEconomicName'
      ]))
    }
    return ''
  }

  function sameComparableField(refundRow, directRow, kind) {
    var left = identityValue(refundRow, kind)
    var right = identityValue(directRow, kind)
    if (!left && !right) return { ok: true, compared: false }
    return { ok: !!left && !!right && left === right, compared: true }
  }

  function directPaymentMatchesRefund(refundRow, directRow) {
    if (!refundRow || !directRow || refundRow === directRow) return false
    if (isRefundPaymentRow(directRow)) return false
    var refundAmount = paymentAmount(refundRow)
    var directAmount = paymentAmount(directRow)
    if (!(refundAmount < 0 && directAmount > 0)) return false
    if (Math.abs(Math.abs(refundAmount) - directAmount) > 0.005) return false

    var compared = 0
    var kinds = ['payeeAccount', 'payeeName', 'budgetProject', 'budgetUnit', 'govEco', 'deptEco']
    for (var i = 0; i < kinds.length; i++) {
      var result = sameComparableField(refundRow, directRow, kinds[i])
      if (!result.ok) return false
      if (result.compared) compared += 1
    }
    return compared >= 3
  }

  function conditionMatches(row, condition) {
    var actual = fieldValue(row, condition.field)
    var actualCompact = normalize(actual)
    var raw = condition.value
    var values = Array.isArray(raw) ? raw : [raw]
    var expected = values.map(function (item) { return textValue(item) }).filter(Boolean)
    if (!expected.length) return false
    if (condition.operator === 'equals') {
      var codeFields = ['gov_exp_eco_code', 'expense_eco_code']
      if (codeFields.indexOf(condition.field) >= 0) return cleanCode(actual) === cleanCode(expected[0])
      return actualCompact === normalize(expected[0])
    }
    if (condition.operator === 'contains') {
      return actualCompact.indexOf(normalize(expected[0])) >= 0
    }
    if (condition.operator === 'notContains') {
      return actualCompact.indexOf(normalize(expected[0])) < 0
    }
    if (condition.operator === 'containsAny') {
      return expected.some(function (item) { return actualCompact.indexOf(normalize(item)) >= 0 })
    }
    return false
  }

  function ruleMatches(row, rule) {
    var conditions = Array.isArray(rule.conditions) ? rule.conditions : []
    if (!conditions.length) return true
    return conditions.every(function (condition) { return conditionMatches(row, condition) })
  }

  function applySetExpenseEco(row, action) {
    row.__autoExpenseEcoCode = cleanCode(action.code)
    row.__autoExpenseEcoName = textValue(action.name)
    row.__autoExpenseEcoId = textValue(action.id)
    row.exp_eco_code = row.__autoExpenseEcoCode
    row.exp_eco_defCode = row.__autoExpenseEcoCode
    row.dep_bgt_eco_code = row.__autoExpenseEcoCode
    row.exp_eco_name = row.__autoExpenseEcoName
    row.dep_bgt_eco_name = row.__autoExpenseEcoName
    if (row.__autoExpenseEcoId) row.exp_eco_id = row.__autoExpenseEcoId
  }

  function applyRulesToRow(sourceRow) {
    var row = cloneForPost([sourceRow])[0]
    var include = false
    var excluded = false
    var appliedRuleIds = []
    var activeLib = window.__zhangwuAutoVoucherGenerateRuleLibrary || RULE_LIBRARY
    var rules = ((activeLib && activeLib.rules) || [])
      .filter(function (rule) { return rule && rule.enabled !== false })
      .slice()
      .sort(function (a, b) { return Number(a.priority || 0) - Number(b.priority || 0) })

    rules.forEach(function (rule) {
      if (!ruleMatches(row, rule)) return
      appliedRuleIds.push(rule.id)
      ;(rule.actions || []).forEach(function (action) {
        if (!action) return
        if (action.type === 'include') include = true
        else if (action.type === 'exclude') excluded = true
        else if (action.type === 'setExpenseEco') applySetExpenseEco(row, action)
      })
    })

    if (!include || excluded) return null
    return { row: row, sourceRow: sourceRow, appliedRuleIds: appliedRuleIds }
  }

  function stripLeadingCode(value) {
    return textValue(value).replace(/^\\s*[0-9A-Za-z]+\\s*/, '').trim()
  }

  function effectiveExpenseEco(row) {
    var code = cleanCode(row.__autoExpenseEcoCode || row.exp_eco_code || row.dep_bgt_eco_code || row.exp_eco_defCode)
    var name = textValue(row.__autoExpenseEcoName || row.exp_eco_name || row.dep_bgt_eco_name || row.exp_eco_code_name)
    return { code: code, name: name, id: textValue(row.__autoExpenseEcoId || row.exp_eco_id) }
  }

  function renderSummary(group) {
    var activeLib = window.__zhangwuAutoVoucherGenerateRuleLibrary || RULE_LIBRARY
    var template = textValue(activeLib && activeLib.generation && activeLib.generation.summaryTemplate) || '支付{{expenseEcoNameWithoutCode}}'
    var rawName = group.expenseEco.name || group.expenseEco.code
    var nameWithoutCode = stripLeadingCode(rawName) || rawName
    return template
      .replace(/\\{\\{\\s*expenseEcoNameWithoutCode\\s*\\}\\}/g, nameWithoutCode)
      .replace(/\\{\\{\\s*expenseEcoName\\s*\\}\\}/g, group.expenseEco.name)
      .replace(/\\{\\{\\s*expenseEcoCode\\s*\\}\\}/g, group.expenseEco.code)
  }

  function buildGroups(rows) {
    var map = {}
    var groups = []
    rows.forEach(function (sourceRow) {
      var applied = applyRulesToRow(sourceRow)
      if (!applied) return
      var eco = effectiveExpenseEco(applied.row)
      if (!eco.code) return
      var key = eco.code
      if (!map[key]) {
        map[key] = { key: key, expenseEco: eco, rows: [], sourceRows: [], appliedRuleIds: [] }
        groups.push(map[key])
      }
      map[key].rows.push(applied.row)
      map[key].sourceRows.push(sourceRow)
      applied.appliedRuleIds.forEach(function (id) {
        if (map[key].appliedRuleIds.indexOf(id) < 0) map[key].appliedRuleIds.push(id)
      })
    })
    return groups
  }

  function filterRefundPaymentRows(rows) {
    var included = []
    var refundRows = []
    var directRows = []
    var unmatchedRefunds = []
    var ambiguousRefunds = []
    var directKeys = {}
    var allRows = rows || []

    allRows.forEach(function (row) {
      if (isRefundPaymentRow(row)) refundRows.push(row)
    })

    refundRows.forEach(function (refundRow) {
      var matches = []
      allRows.forEach(function (candidate) {
        var key = rowKey(candidate)
        if (directKeys[key]) return
        if (directPaymentMatchesRefund(refundRow, candidate)) matches.push(candidate)
      })
      if (matches.length === 1) {
        var matched = matches[0]
        directKeys[rowKey(matched)] = true
        directRows.push(matched)
      } else if (matches.length > 1) {
        ambiguousRefunds.push({ refund: refundRow, candidates: matches })
      } else {
        unmatchedRefunds.push(refundRow)
      }
    })

    allRows.forEach(function (row) {
      if (isRefundPaymentRow(row)) return
      if (directKeys[rowKey(row)]) return
      included.push(row)
    })
    return {
      included: included,
      refundRows: refundRows,
      directRows: directRows,
      unmatchedRefunds: unmatchedRefunds,
      ambiguousRefunds: ambiguousRefunds
    }
  }

  function refundFilterStatusLine(filteredRows) {
    if (!filteredRows || !filteredRows.refundRows || !filteredRows.refundRows.length) return ''
    var parts = [
      '已排除支付退款 ' + filteredRows.refundRows.length + ' 条',
      '对应直接支付 ' + (filteredRows.directRows ? filteredRows.directRows.length : 0) + ' 条'
    ]
    if (filteredRows.unmatchedRefunds && filteredRows.unmatchedRefunds.length) {
      parts.push('未匹配 ' + filteredRows.unmatchedRefunds.length + ' 条')
    }
    if (filteredRows.ambiguousRefunds && filteredRows.ambiguousRefunds.length) {
      parts.push('多候选 ' + filteredRows.ambiguousRefunds.length + ' 条')
    }
    return '\\n' + parts.join('，')
  }

  function rowKey(row) {
    return String(row && (
      row.bill_id || row.bill_no || row.pay_cert_no || row.pay_voucher_no ||
      row.pay_note_id || row.pay_note_no || row.id || JSON.stringify(row).slice(0, 300)
    ))
  }

  function selectGroupRows(gridInfo, sourceRows) {
    try {
      var grid = gridInfo.grid
      var rows = gridInfo.rows || []
      var wanted = {}
      sourceRows.forEach(function (row) { wanted[rowKey(row)] = true })
      try { grid.datagrid('uncheckAll') } catch (error) {}
      try { grid.datagrid('unselectAll') } catch (error) {}
      rows.forEach(function (row, index) {
        if (!wanted[rowKey(row)]) return
        try { grid.datagrid('checkRow', index) } catch (error) {}
        try { grid.datagrid('selectRow', index) } catch (error) {}
      })
    } catch (error) {}
  }

  function numericValue(value) {
    var n = Number(String(value == null ? '' : value).replace(/,/g, ''))
    return Number.isFinite(n) ? n : 0
  }

  function isBudgetExpenseDetail(detail) {
    if (!detail) return false
    var asCode = String(detail.as_code || '')
    var subjectType = String(detail.subject_type || '')
    var moneyType = normalize(detail.money_type || '')
    var debitMoney = numericValue(detail.deb_money || detail.debit || detail.realAmt)
    return !!(
      detail.exp_eco_code ||
      detail.exp_eco_name ||
      asCode.indexOf('720') === 0 ||
      subjectType === '7' ||
      (moneyType === 'debite' && debitMoney > 0)
    )
  }

  function inferExpenseEcoFromVouchers(vouchers, fallbackCode) {
    var fallback = { code: cleanCode(fallbackCode), name: '', id: '' }
    for (var i = 0; i < vouchers.length; i++) {
      var details = vouchers[i] && Array.isArray(vouchers[i].details) ? vouchers[i].details : []
      for (var j = 0; j < details.length; j++) {
        var detail = details[j]
        if (!isBudgetExpenseDetail(detail)) continue
        var code = cleanCode(detail.exp_eco_code || detail.exp_eco_defCode || fallback.code)
        var name = textValue(detail.exp_eco_name || detail.exp_eco_code_name)
        var id = textValue(detail.exp_eco_id)
        if (code || name || id) return { code: code || fallback.code, name: name || fallback.name, id: id || fallback.id }
      }
    }
    return fallback
  }

  function hydrateGroupExpenseEco(group, vouchers) {
    var inferred = inferExpenseEcoFromVouchers(vouchers, group.expenseEco.code)
    if (!group.expenseEco.code && inferred.code) group.expenseEco.code = inferred.code
    if (!group.expenseEco.name && inferred.name) group.expenseEco.name = inferred.name
    if (!group.expenseEco.id && inferred.id) group.expenseEco.id = inferred.id
  }

  function detailOrder(detail) {
    var asCode = String(detail && detail.as_code ? detail.as_code : '')
    var subjectType = String(detail && detail.subject_type ? detail.subject_type : '')
    var debitMoney = numericValue(detail && (detail.deb_money || detail.debit || detail.realAmt))
    var creditMoney = numericValue(detail && (detail.cre_money || detail.credit))
    if (subjectType === '5' || asCode.indexOf('5') === 0) return debitMoney > 0 ? 10 : 19
    if (subjectType === '4' || asCode.indexOf('4') === 0) return creditMoney > 0 ? 20 : 29
    if (subjectType === '7' || asCode.indexOf('7') === 0) return debitMoney > 0 ? 30 : 39
    if (subjectType === '6' || asCode.indexOf('6') === 0) return creditMoney > 0 ? 40 : 49
    return 90
  }

  function normalizeVoucherDetails(voucher, group, summary) {
    var details = Array.isArray(voucher.details) ? voucher.details : []
    details.sort(function (a, b) {
      var diff = detailOrder(a) - detailOrder(b)
      if (diff) return diff
      return Number(a.detail_id || 0) - Number(b.detail_id || 0)
    })
    details.forEach(function (detail, index) {
      detail.tr_index = index
      detail.detail_id = index + 1
      detail.summary = summary
      detail.assistant_summary = summary
      if (isBudgetExpenseDetail(detail)) {
        detail.exp_eco_code = group.expenseEco.code
        detail.exp_eco_defCode = group.expenseEco.code
        detail.exp_eco_name = group.expenseEco.name
        if (group.expenseEco.id) detail.exp_eco_id = group.expenseEco.id
      }
    })
    voucher.details = details
  }

  function applyVoucherMutations(vouchers, group) {
    var summary = renderSummary(group)
    var attachmentCount = group.rows.length
    vouchers.forEach(function (voucher) {
      voucher.summary = summary
      voucher.assistant_summary = summary
      voucher.accessory_num = attachmentCount
      normalizeVoucherDetails(voucher, group, summary)
    })
    return { summary: summary, attachmentCount: attachmentCount }
  }

  function pickRowsForGenerate(win, doc) {
    var grid = findBillGrid(win)
    if (!grid) {
      throw new Error('没有从当前页读取到直接支付待生成单据。请确认已停在“凭证生成”的待生成列表页。')
    }
    var selected = grid.selections || []
    if (selected.length > 0) {
      return { rows: cloneForPost(selected), source: 'selected', totalRows: grid.rows.length }
    }

    var rows = grid.rows || []
    if (!rows.length) {
      throw new Error('当前列表没有可生成凭证的单据。')
    }
    var ok = win.confirm(
      '当前没有勾选单据。\\n\\n是否自动生成当前列表全部 ' + rows.length + ' 条直接支付单据的凭证？\\n\\n如需排除某张单据，请先在列表中勾选要生成的单据后再点“自动生成凭证”。'
    )
    if (!ok) return { rows: [], source: 'cancelled', totalRows: rows.length }
    return { rows: cloneForPost(rows), source: 'current-page', totalRows: rows.length }
  }

  function formatMoney(value) {
    var n = Number(value)
    if (!Number.isFinite(n)) return String(value == null ? '' : value)
    return n.toFixed(2)
  }

  function voucherSummaryLines(vouchers) {
    var lines = []
    for (var i = 0; i < Math.min(vouchers.length, 8); i++) {
      var item = vouchers[i] || {}
      lines.push(
        (i + 1) + '. ' +
        (item.summary || '无摘要') +
        '，金额 ' + formatMoney(item.sum_money || item.budget_money || 0) +
        (item.accessory_num != null ? '，附件 ' + item.accessory_num : '')
      )
    }
    if (vouchers.length > 8) lines.push('... 其余 ' + (vouchers.length - 8) + ' 张')
    return lines
  }

  async function postJson(win, url, body) {
    var fetchFn = win && win.fetch ? win.fetch.bind(win) : fetch
    var res = await fetchFn(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json;charset=UTF-8',
        'accept': 'application/json, text/plain, */*'
      },
      body: JSON.stringify(body)
    })
    var text = ''
    try { text = await res.text() } catch (error) {}
    if (!res.ok) throw new Error(url + ' HTTP ' + res.status + ': ' + text.slice(0, 200))
    if (/^\\s*</.test(text || '')) throw new Error('一体化返回了页面内容，不是 JSON。请确认登录未失效。')
    try {
      return text ? JSON.parse(text) : {}
    } catch (error) {
      throw new Error('一体化返回值不是合法 JSON：' + text.slice(0, 200))
    }
  }

  function assertPortalOk(json, actionName) {
    var code = json && json.status_code != null ? String(json.status_code) : ''
    var message = String((json && (json.reason || json.message || json.msg)) || '')
    if (code && code !== '0000' && code !== '200') {
      throw new Error(actionName + '失败：' + code + (message ? '，' + message : ''))
    }
    if (!code && json && json.success === false) {
      throw new Error(actionName + '失败：' + (message || JSON.stringify(json).slice(0, 300)))
    }
  }

  function auditMessage(auditJson) {
    var data = auditJson && auditJson.data
    if (!Array.isArray(data) || !data.length) return ''
    var lines = []
    for (var i = 0; i < Math.min(data.length, 6); i++) {
      var item = data[i]
      if (typeof item === 'string') lines.push(item)
      else lines.push(String((item && (item.reason || item.message || item.msg || item.auditMessage)) || JSON.stringify(item)))
    }
    if (data.length > 6) lines.push('... 其余 ' + (data.length - 6) + ' 条')
    return lines.join('\\n')
  }

  function refreshGrid(win) {
    try {
      var grid = findBillGrid(win)
      if (grid && grid.grid) {
        grid.grid.datagrid('reload')
        return true
      }
    } catch (error) {}
    try {
      var query = win.document.getElementById('query') || findButton(win.document, '查询')
      query = getButtonAnchor(query)
      if (query) {
        query.click()
        return true
      }
    } catch (error) {}
    return false
  }

  async function startAutoGenerate(targetDoc) {
    targetDoc = targetDoc || findTargetPageDoc() || document
    var win = targetDoc.defaultView || window
    if (running) {
      win.alert('自动生成凭证正在运行，请等待当前任务完成。')
      return { ok: false, reason: 'running' }
    }
    running = true
    setButtonRunning(targetDoc, true)
    try {
      if (!isVoucherGeneratedPage(targetDoc)) {
        throw new Error('请先进入“中科单位核算 → 凭证管理 → 凭证生成”的待生成列表页。')
      }

      var gridInfo = findBillGrid(win)
      if (!gridInfo || !gridInfo.rows || !gridInfo.rows.length) {
        throw new Error('没有从当前页读取到直接支付待生成单据。请确认已停在“凭证生成”的待生成列表页。')
      }

      var filteredRows = filterRefundPaymentRows(gridInfo.rows)
      var refundExcludedCount = filteredRows.refundRows.length
      var directPaymentExcludedCount = filteredRows.directRows.length
      var refundUnmatchedCount = filteredRows.unmatchedRefunds.length
      var refundAmbiguousCount = filteredRows.ambiguousRefunds.length
      var refundStatusLine = refundFilterStatusLine(filteredRows)
      var groups = buildGroups(filteredRows.included)
      if (!groups.length) {
        status(
          targetDoc,
          '当前列表没有符合规则的待生成单据' + refundStatusLine,
          'warn'
        )
        clearStatusLater(targetDoc, 8000)
        return {
          ok: true,
          rowCount: 0,
          voucherCount: 0,
          savedCount: 0,
          refundExcludedCount: refundExcludedCount,
          directPaymentExcludedCount: directPaymentExcludedCount,
          refundUnmatchedCount: refundUnmatchedCount,
          refundAmbiguousCount: refundAmbiguousCount,
          skipped: true
        }
      }
      var menuid = getMenuId(win)
      var totalRows = 0
      var totalVouchers = 0
      var totalSaved = 0
      var savedResults = []
      for (var groupIndex = 0; groupIndex < groups.length; groupIndex++) {
        var group = groups[groupIndex]
        selectGroupRows(gridInfo, group.sourceRows)
        var ecoLabel = group.expenseEco.code + ' ' + group.expenseEco.name
        status(
          targetDoc,
          '自动生成凭证：' + (groupIndex + 1) + '/' + groups.length +
            '\\n经济分类：' + ecoLabel +
            '\\n选择条目：' + group.rows.length + ' 条' +
            refundStatusLine,
          'info'
        )

        var generateJson = await postJson(
          win,
          '/gld-account-server/generate/getGenerateVoucherList?billTypeID=' + BILL_TYPE_ID + '&menuid=' + encodeURIComponent(menuid),
          group.rows
        )
        assertPortalOk(generateJson, '生成凭证')
        var vouchers = Array.isArray(generateJson.data) ? generateJson.data : []
        if (!vouchers.length) throw new Error(ecoLabel + ' 没有返回可保存的凭证。')

        hydrateGroupExpenseEco(group, vouchers)
        ecoLabel = group.expenseEco.code + ' ' + group.expenseEco.name
        var mutation = applyVoucherMutations(vouchers, group)
        status(
          targetDoc,
          '正在审核并保存：' + ecoLabel +
            '\\n摘要：' + mutation.summary +
            '\\n附单据：' + mutation.attachmentCount + ' 张',
          'info'
        )

        var auditJson = await postJson(
          win,
          '/gld-account-server/voucherRuleAudit/middleAuditVoucher?menuid=' + encodeURIComponent(menuid),
          vouchers
        )
        assertPortalOk(auditJson, '凭证审核')
        var auditText = auditMessage(auditJson)
        if (auditText) throw new Error(ecoLabel + ' 凭证审核未通过：\\n' + auditText)

        var insertJson = await postJson(
          win,
          '/gld-account-server/generate/insertVoucherDTOList?billTypeID=' + BILL_TYPE_ID + '&menuid=' + encodeURIComponent(menuid),
          vouchers
        )
        assertPortalOk(insertJson, '保存凭证')
        var saved = Array.isArray(insertJson.data) ? insertJson.data : []
        if (!saved.length) throw new Error(ecoLabel + ' 保存接口没有返回凭证结果，不能确认已成功。')

        totalRows += group.rows.length
        totalVouchers += vouchers.length
        totalSaved += saved.length
        savedResults.push({ expenseEco: group.expenseEco, rowCount: group.rows.length, voucherCount: vouchers.length, saved: saved })
        refreshGrid(win)
        await sleep(900)
      }

      status(
        targetDoc,
        '自动生成凭证完成：处理 ' + totalRows + ' 条，保存 ' + totalSaved + ' 张凭证' +
          refundStatusLine,
        'ok'
      )
      refreshGrid(win)
      clearStatusLater(targetDoc, 12000)
      return {
        ok: true,
        groupCount: groups.length,
        rowCount: totalRows,
        voucherCount: totalVouchers,
        savedCount: totalSaved,
        refundExcludedCount: refundExcludedCount,
        directPaymentExcludedCount: directPaymentExcludedCount,
        refundUnmatchedCount: refundUnmatchedCount,
        refundAmbiguousCount: refundAmbiguousCount,
        saved: savedResults
      }
    } catch (error) {
      var msg = error && error.message ? error.message : String(error)
      status(targetDoc, '自动生成凭证失败：' + msg, 'err')
      clearStatusLater(targetDoc, 15000)
      try { console.error('[zhangwu-auto-voucher-generate]', error) } catch (logError) {}
      return { ok: false, reason: msg }
    } finally {
      running = false
      setButtonRunning(targetDoc, false)
    }
  }

  function setButtonRunning(doc, isRunning) {
    try {
      var btn = doc.getElementById(BTN_ID)
      if (!btn) return
      btn.setAttribute('data-running', isRunning ? '1' : '0')
      btn.style.opacity = isRunning ? '0.72' : '1'
      btn.style.pointerEvents = isRunning ? 'none' : 'auto'
      var text = btn.querySelector('.l-btn-text') || btn
      text.textContent = isRunning ? '生成中...' : '自动生成凭证'
    } catch (error) {}
  }

  function injectButton() {
    if (document.visibilityState === 'hidden' || window.__laojiuPortalPassiveVisible === false) return // passive UI probe only
    var docs = getAllDocs()
    for (var i = 0; i < docs.length; i++) {
      var doc = docs[i]
      var existing = doc.getElementById(BTN_ID)
      if (!isVoucherGeneratedPage(doc)) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
        continue
      }
      var afterButton = getButtonAnchor(findButton(doc, '全部'))
      if (!afterButton || !afterButton.parentNode) {
        afterButton = getButtonAnchor(doc.getElementById('credGen') || findButton(doc, '生成'))
      }
      if (!afterButton || !afterButton.parentNode) continue
      if (existing) {
        if (afterButton.nextSibling !== existing) afterButton.parentNode.insertBefore(existing, afterButton.nextSibling)
        continue
      }

      var btn = doc.createElement('a')
      btn.id = BTN_ID
      btn.href = 'javascript:void(0);'
      btn.className = 'easyui-linkbutton action-btn btn_level_2 l-btn l-btn-small l-btn-plain'
      btn.style.cssText = [
        'display:inline-block',
        'margin-left:8px',
        'padding:0 10px',
        'height:28px',
        'line-height:28px',
        'background:#1677ff',
        'color:#fff',
        'border-radius:2px',
        'text-decoration:none',
        'vertical-align:middle',
        'font-weight:700'
      ].join(';')
      btn.innerHTML = '<span class="l-btn-left"><span class="l-btn-text">自动生成凭证</span></span>'
      btn.onclick = function (event) {
        event.preventDefault()
        event.stopPropagation()
        startAutoGenerate(this.ownerDocument)
      }
      afterButton.parentNode.insertBefore(btn, afterButton.nextSibling)
    }
  }

  window.__zhangwuAutoVoucherGenerate = {
    version: VERSION,
    injectButton: injectButton,
    startAutoGenerate: startAutoGenerate
  }

  // injectButton 走的是 getAllDocs()（含 window.top 全树），顶层那份定时器已经覆盖
  // 所有同源子 frame；每帧各跑一个 = N 帧 × N 篇文档，白白放大 N 倍。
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
    window.__zhangwuAutoVoucherGenerateTimer = setInterval(injectButton, 1200)
  }
  injectButton()

  if (AUTO_START) return startAutoGenerate()
  return { ok: true, message: 'installed' }
})()
`
}
