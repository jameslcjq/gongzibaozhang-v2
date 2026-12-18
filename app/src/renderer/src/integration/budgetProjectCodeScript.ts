export type BudgetProjectCodeTargetUnit = {
  unitImportCode?: string
  unitFullName?: string
}

export type BudgetProjectCodeOptions = {
  unit?: BudgetProjectCodeTargetUnit
}

export type BudgetProjectCodeResult =
  | {
      ok: true
      activeCode: string
      activeName: string
      retiredCode: string
      retiredName: string
      total: number
    }
  | {
      ok: false
      message: string
      total?: number
      availableNames?: string[]
    }

/**
 * 从一体化当前登录态读取预算项目基础资料。
 * 采集包确认接口为 getBaseInfoListInside + eleCode=DEP_PRO。
 */
export function buildBudgetProjectCodeScript(options: BudgetProjectCodeOptions = {}): string {
  const unit = {
    unitImportCode: (options.unit?.unitImportCode ?? '').trim(),
    unitFullName: (options.unit?.unitFullName ?? '').trim()
  }

  return `
;(async function resolveBudgetProjectCodes() {
  const URL = '/gld-account-server/baseInfo/getBaseInfoListInside?menuid=457cadeb5cd643c0bb946dfb6d23f971'
  const BASE_INFO_URL = '/gld-web/gl/html/common/BaseInfo.html?menuid=457cadeb5cd643c0bb946dfb6d23f971'
  const TARGET_UNIT = ${JSON.stringify(unit)}
  const ACTIVE_NAMES = ['事业人员工资']
  const RETIRED_NAMES = ['退休提租补贴', '退休人员提租补贴']

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms) })
  }

  function text(value) {
    return String(value == null ? '' : value).replace(/\\s+/g, '').trim()
  }

  function normalizeCode(value) {
    return String(value == null ? '' : value).replace(/[^0-9A-Za-z]/g, '').toUpperCase()
  }

  function codeOf(row) {
    return text(row && (row.code || row.code1 || row.in_code))
  }

  function rowName(row) {
    return text(row && (row.name || row.codename))
  }

  function accountName(account) {
    return String((account && (account.text || account.agency_name || account.name)) || '').trim()
  }

  function accountLabel(account) {
    if (!account) return ''
    return [account.agency_code || account.code || '', accountName(account)].filter(Boolean).join(' ')
  }

  function accountMatchesTarget(account) {
    const expectedCode = normalizeCode(TARGET_UNIT.unitImportCode)
    const expectedName = text(TARGET_UNIT.unitFullName)
    const codes = [
      normalizeCode(account && account.agency_code),
      normalizeCode(account && account.code)
    ].filter(Boolean)
    if (expectedCode) {
      for (var i = 0; i < codes.length; i++) {
        var code = codes[i]
        if (code === expectedCode || code.endsWith(expectedCode) || expectedCode.endsWith(code)) return true
      }
    }
    const name = text(accountName(account))
    return !!expectedName && !!name && (name.indexOf(expectedName) >= 0 || expectedName.indexOf(name) >= 0)
  }

  function pick(rows, names) {
    for (var ni = 0; ni < names.length; ni++) {
      var want = text(names[ni])
      var exact = rows.find(function (row) { return rowName(row) === want && codeOf(row) })
      if (exact) return exact
    }
    for (var ni2 = 0; ni2 < names.length; ni2++) {
      var keyword = text(names[ni2])
      var fuzzy = rows.find(function (row) { return rowName(row).indexOf(keyword) >= 0 && codeOf(row) })
      if (fuzzy) return fuzzy
    }
    return null
  }

  async function fetchWithTimeout(url, options, timeoutMs) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    var timer = controller
      ? setTimeout(function () { controller.abort() }, timeoutMs)
      : null
    try {
      return await fetch(url, Object.assign({}, options || {}, controller ? { signal: controller.signal } : {}))
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function getJson(url) {
    try {
      const res = await fetchWithTimeout(url, { credentials: 'include' }, 10000)
      const raw = await res.text()
      try { return JSON.parse(raw) } catch (error) { return null }
    } catch (error) {
      return null
    }
  }

  async function readSession() {
    const json = await getJson('/new-framework-engin2/userSession/user?time=' + Date.now())
    const data = json && String(json.status_code) === '0000' ? json.data : null
    if (!data) return null
    return {
      userId: data.userId != null ? String(data.userId) : '',
      acctSetId: data.acctSetId != null ? String(data.acctSetId) : '',
      acctSetName: String(data.acctSetName || '')
    }
  }

  async function ensureTargetAcctSet() {
    const listJson = await getJson('/new-framework-engin2/userAcctSets?time=' + Date.now())
    const sets = listJson && Array.isArray(listJson.data) ? listJson.data : []
    const sess = await readSession()
    if (sets.length <= 1) return { ok: true, switched: false }

    if (!TARGET_UNIT.unitImportCode && !TARGET_UNIT.unitFullName) {
      return { ok: false, message: '当前账号有多个账套，但系统设置中的单位编码/名称为空，无法自动切到目标账套' }
    }

    const target = sets.find(accountMatchesTarget)
    if (!target) {
      const available = sets.map(accountLabel).filter(Boolean).join('、')
      return { ok: false, message: '账套列表未匹配到本单位（' + [TARGET_UNIT.unitImportCode, TARGET_UNIT.unitFullName].filter(Boolean).join(' ') + '）；可选：' + available }
    }

    const targetId = String(target.id)
    if (!sess || !sess.userId) return { ok: false, message: '读取当前一体化会话失败，无法自动切换账套' }
    if (sess.acctSetId === targetId) return { ok: true, switched: false }

    const changeJson = await getJson(
      '/new-framework-engin2/changeAcctSet?userId=' + encodeURIComponent(sess.userId) +
        '&acctSetId=' + encodeURIComponent(targetId) + '&time=' + Date.now()
    )
    if (!changeJson || String(changeJson.status_code) !== '0000') {
      return { ok: false, message: '切换账套失败：' + ((changeJson && (changeJson.reason || changeJson.message)) || '门户未返回成功') }
    }

    for (var i = 0; i < 14; i++) {
      await sleep(700)
      const current = await readSession()
      if (current && current.acctSetId === targetId) return { ok: true, switched: true }
    }
    return { ok: false, message: '切换账套后会话回读仍不是目标账套，请在一体化内确认当前账套' }
  }

  async function preheatBaseInfo() {
    try {
      await fetchWithTimeout(BASE_INFO_URL + '&_=' + Date.now(), { credentials: 'include', cache: 'no-store' }, 5000)
    } catch (preheatError) {}
    await sleep(500)
  }

  async function readBudgetRows() {
    const res = await fetchWithTimeout(URL, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: 'eleCode=DEP_PRO'
    }, 10000)
    if (!res.ok) {
      return { ok: false, message: '读取预算项目失败：HTTP ' + res.status }
    }
    const contentType = String(res.headers && res.headers.get ? res.headers.get('content-type') : '')
    if (contentType && contentType.indexOf('json') < 0) {
      return { ok: false, message: '一体化返回的不是预算项目数据，请先登录 0101 业务账号后再点自动填入' }
    }
    const json = await res.json()
    const rows = Array.isArray(json && json.data) ? json.data : []
    return { ok: true, rows: rows }
  }

  try {
    const account = await ensureTargetAcctSet()
    if (!account.ok) return { ok: false, message: account.message }

    let rows = []
    let lastMessage = ''
    for (var attempt = 0; attempt < 3; attempt++) {
      await preheatBaseInfo()
      const read = await readBudgetRows()
      if (!read.ok) return read
      rows = read.rows
      if (rows.length) break
      lastMessage = '一体化没有返回预算项目列表'
      await sleep(1000)
    }

    if (!rows.length) {
      return { ok: false, message: lastMessage + '，请确认已登录 0101 业务账号且当前账套正确', total: 0 }
    }

    const active = pick(rows, ACTIVE_NAMES)
    const retired = pick(rows, RETIRED_NAMES)
    if (!active || !retired) {
      const availableNames = rows.map(rowName).filter(Boolean).slice(0, 80)
      return {
        ok: false,
        message:
          '未找到' +
          (!active ? '“事业人员工资”' : '') +
          (!active && !retired ? '、' : '') +
          (!retired ? '“退休提租补贴”' : '') +
          '对应的预算项目',
        total: rows.length,
        availableNames: availableNames
      }
    }

    return {
      ok: true,
      activeCode: codeOf(active),
      activeName: rowName(active),
      retiredCode: codeOf(retired),
      retiredName: rowName(retired),
      total: rows.length
    }
  } catch (error) {
    if (error && error.name === 'AbortError') {
      return {
        ok: false,
        message: '读取预算项目接口超时，请确认 0101 账号已登录且一体化页面可正常访问'
      }
    }
    return {
      ok: false,
      message: error && error.message ? error.message : String(error)
    }
  }
})();
`
}
