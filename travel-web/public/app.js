const statusLabels = {
  registered: '已登记',
  draft: '历史登记（原草稿）',
  submitted: '历史登记（原提交）',
  approved: '历史登记（原通过）',
  returned: '历史登记（原退回）',
  reimbursed: '已报销',
  archived: '已归档'
}

// 内联图标（feather 风格，stroke 继承 currentColor）
const ICONS = {
  brand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>'
}

const state = {
  user: null,
  schools: [],
  selectedSchoolId: 0,
  settings: {},
  authCenter: null,
  applications: [],
  selected: new Set(),
  filters: { status: '', month: '', keyword: '' },
  view: 'travel',
  toastTimer: null
}

const app = document.getElementById('app')
const BASE_PATH = window.location.pathname.split('/').filter(Boolean)[0] === 'travel' ? '/travel' : ''

function appUrl(path) {
  return `${BASE_PATH}${path}`
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function yuan(value) {
  const n = Number(value || 0)
  return Number.isFinite(n) ? n.toFixed(2) : '0.00'
}

function toast(message) {
  clearTimeout(state.toastTimer)
  let node = document.querySelector('.toast')
  if (!node) {
    node = document.createElement('div')
    node.className = 'toast'
    document.body.appendChild(node)
  }
  node.textContent = message
  state.toastTimer = setTimeout(() => node.remove(), 3200)
}

async function api(path, options = {}) {
  const res = await fetch(appUrl(path), {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  })
  const data = await res.json().catch(() => ({ success: false, error: '服务响应异常' }))
  if (!res.ok || data.success === false) throw new Error(data.error || `请求失败：${res.status}`)
  return data.data
}

async function init() {
  try {
    state.user = await api('/api/auth/me')
  } catch {
    state.user = null
  }
  if (state.user) {
    await loadSchools()
    await Promise.all([loadSettings(), loadApplications(), loadAuthCenterStatus()])
  } else if (BASE_PATH === '/travel') {
    window.location.replace('/admin-portal/sso/travel')
    return
  }
  render()
}

function isGlobalAdmin() {
  return state.user && (state.user.role === 'superadmin' || state.user.role === 'admin')
}

function selectedSchool() {
  return state.schools.find((school) => Number(school.id) === Number(state.selectedSchoolId)) || null
}

function selectedSchoolRole() {
  if (isGlobalAdmin()) return 'superadmin'
  return selectedSchool()?.user_school_role || ''
}

function canEditSelectedSchool() {
  const role = selectedSchoolRole()
  return role === 'superadmin' || role === 'school_admin'
}



function canManageSelectedSchool() {
  return canEditSelectedSchool()
}


let settingsLoadSeq = 0
let applicationsLoadSeq = 0

async function loadSettings() {
  const targetSchoolId = state.selectedSchoolId
  const seq = ++settingsLoadSeq
  const data = await api(`/api/settings/travel?school_id=${targetSchoolId || ''}`)
  if (seq !== settingsLoadSeq || state.selectedSchoolId !== targetSchoolId) return
  state.settings = data
}

async function loadApplications() {
  const targetSchoolId = state.selectedSchoolId
  const seq = ++applicationsLoadSeq
  const params = new URLSearchParams()
  if (targetSchoolId) params.set('school_id', targetSchoolId)
  if (state.filters.status) params.set('status', state.filters.status)
  if (state.filters.month) params.set('month', state.filters.month)
  if (state.filters.keyword) params.set('keyword', state.filters.keyword)
  const list = await api(`/api/travel/applications?${params}`)
  if (seq !== applicationsLoadSeq || state.selectedSchoolId !== targetSchoolId) return
  state.applications = list
  const ids = new Set(state.applications.map((item) => Number(item.id)))
  state.selected = new Set([...state.selected].filter((id) => ids.has(id)))
}

async function loadSchools() {
  state.schools = await api('/api/schools')
  const saved = Number(localStorage.getItem('travel_web_school_id') || 0)
  const selected = state.schools.find((school) => Number(school.id) === saved) || state.schools[0]
  state.selectedSchoolId = selected ? Number(selected.id) : 0
  if (state.selectedSchoolId) localStorage.setItem('travel_web_school_id', String(state.selectedSchoolId))
}

async function loadAuthCenterStatus() {
  if (!isGlobalAdmin()) {
    state.authCenter = null
    return
  }
  try {
    state.authCenter = await api('/api/auth-center/status')
  } catch {
    state.authCenter = null
  }
}


function render() {
  if (!state.user) {
    app.innerHTML = loginHtml()
    bindLogin()
    return
  }
  if (state.view === 'settings' && !canManageSelectedSchool()) state.view = 'travel'
  app.innerHTML = shellHtml()
  bindShell()
}

function loginHtml() {
  return `<div class="login-page"><div class="login-panel">
    <div class="login-brand">${ICONS.brand}</div><div class="login-title">差旅登记打印</div>
    <p>通过统一入口登录后进入本系统。</p>
    <a class="primary" href="/admin-portal/sso/travel">从统一入口进入</a>
    <p class="login-footnote">老师扫码登记无需登录，请使用本校专属二维码。</p>
  </div></div>`
}
function bindLogin() {}

function shellHtml() {
  const displayName = state.user.display_name || state.user.username || ''
  const initial = String(displayName).trim().charAt(0).toUpperCase() || '?'
  return `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark">${ICONS.brand}</div>
          <div class="brand-text">
            <div class="brand-title">差旅登记打印</div>
            <div class="brand-subtitle">${esc(state.settings.unitName || '')}</div>
          </div>
        </div>
        <div class="topbar-right">
          ${schoolSelectHtml()}
          <div class="user-chip" title="${esc(state.user.username)}">
            <span class="user-avatar">${esc(initial)}</span>
            <span class="user-meta">
              <span class="user-name">${esc(displayName)}</span>
              <span class="user-role">${esc(roleLabel(state.user.role))}</span>
            </span>
          </div>
          <button id="logoutBtn" class="ghost" title="退出登录">${ICONS.logout}退出</button>
        </div>
      </header>
      <div class="main-layout">
        <aside class="sidebar">
          <button class="nav-item ${state.view === 'travel' ? 'active' : ''}" data-view="travel">${ICONS.list}<span>差旅登记</span></button>
          ${canManageSelectedSchool() ? `<button class="nav-item ${state.view === 'settings' ? 'active' : ''}" data-view="settings">${ICONS.settings}<span>差旅设置</span></button>` : ''}
        </aside>
        <main class="content">
          ${state.view === 'settings' ? settingsHtml() : travelHtml()}
        </main>
      </div>
    </div>
  `
}

function schoolSelectHtml() {
  if (!state.schools.length) return ''
  return `
    <select id="schoolSwitcher" title="当前学校">
      ${state.schools.map((school) => `<option value="${school.id}" ${Number(school.id) === Number(state.selectedSchoolId) ? 'selected' : ''}>${esc(school.school_name)}</option>`).join('')}
    </select>
  `
}

function travelHtml() {
  const selectedCount = state.selected.size
  return `
    <div class="toolbar">
      <div class="toolbar-left">
        ${canEditSelectedSchool() ? '<button class="primary" id="newApplicationBtn">新增登记</button>' : ''}
      </div>
      <div class="filters">
        <input type="month" id="monthFilter" value="${esc(state.filters.month)}">
        <select id="statusFilter">
          <option value="">全部状态</option>
          ${Object.entries(statusLabels).map(([value, label]) => `<option value="${value}" ${state.filters.status === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
        <input id="keywordFilter" value="${esc(state.filters.keyword)}" placeholder="出差人、地点、事由">
        <button id="searchBtn">查询</button>
      </div>
    </div>
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">差旅登记</div>
        <div class="panel-meta">共 ${state.applications.length} 条${selectedCount ? ` · 已选 ${selectedCount} 条` : ''}</div>
      </div>
      ${state.applications.length ? applicationTableHtml() : '<div class="empty">暂无差旅登记</div>'}
    </div>
  `
}

function applicationTableHtml() {
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th><input type="checkbox" id="selectAll" ${state.selected.size === state.applications.length ? 'checked' : ''}></th>
            <th>登记编号</th>
            <th>状态</th>
            <th>出差人</th>
            <th>出差日期</th>
            <th>事由/地点</th>
            <th class="amount">天数</th>
            <th class="amount">金额</th>
            <th>打印</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${state.applications.map(rowHtml).join('')}
        </tbody>
      </table>
    </div>
  `
}

function rowHtml(row) {
  const checked = state.selected.has(Number(row.id)) ? 'checked' : ''
  const dateRange = row.start_date === row.end_date ? row.start_date : `${row.start_date || ''} 至 ${row.end_date || ''}`
  const canEdit = canEditSelectedSchool()
  return `
    <tr>
      <td><input type="checkbox" class="row-check" data-id="${row.id}" ${checked}></td>
      <td>${esc(row.application_no)}</td>
      <td><span class="status ${esc(row.status)}">${esc(statusLabels[row.status] || row.status)}</span></td>
      <td>${esc(row.applicant_name)}</td>
      <td>${esc(dateRange)}</td>
      <td class="wrap">${esc(row.unit_name)}<br><span class="muted">${esc(row.line_count)} 条明细，${esc(row.attachment_count)} 个附件</span></td>
      <td class="amount">${yuan(row.total_days)}</td>
      <td class="amount">${yuan(row.total_amount)}</td>
      <td>
        <div class="print-counts">
          <span>登记单 × ${row.approval_print_count || 0}</span>
          <span>报销 × ${row.reimbursement_print_count || 0}</span>
        </div>
      </td>
      <td>
        <div class="row-actions">
          <button data-action="edit" data-id="${row.id}">${canEdit ? '查看/编辑' : '查看'}</button>
        </div>
      </td>
    </tr>
  `
}

function settingField(name, label) {
  return `<label>${esc(label)}<input name="${esc(name)}" value="${esc(state.settings[name] ?? '')}"></label>`
}

function settingsHtml() {
  return `
    ${isGlobalAdmin() ? authCenterHtml() : ''}
    <form class="panel modal-body" id="settingsForm">
      <input type="hidden" name="school_id" value="${esc(state.selectedSchoolId)}">
      <div class="section-title">当前学校设置</div>
      <div class="form-grid">
        ${settingField('unitName', '工作单位')}
        ${settingField('approvalTitle', '登记单标题')}
        ${settingField('reimbursementTitle', '报销单标题')}
        ${settingField('defaultTransport', '默认交通工具')}
        ${settingField('defaultAllowanceStandard', '默认补助标准')}
        ${settingField('handlerName', '报销经手人')}
        ${settingField('reimbursementSubject', '默认记账科目')}
        <label class="full">登记单备注<textarea name="noteText">${esc(state.settings.noteText || '')}</textarea></label>
      </div>
      <div class="modal-footer">
        <button class="primary" type="submit">保存设置</button>
      </div>
    </form>
    <div class="panel modal-body stack">
      <div class="section-title">${isGlobalAdmin() ? '学校管理与二维码' : '本校二维码'}</div>
      ${isGlobalAdmin() ? `
        <form id="schoolForm" class="form-grid">
          <label>学校代码<input name="school_code" placeholder="如 019052"></label>
          <label class="wide">学校名称<input name="school_name" placeholder="请输入学校全称"></label>
          <label>简称<input name="short_name" placeholder="可留空"></label>
          <label><span>&nbsp;</span><button class="primary" type="submit">新增学校</button></label>
        </form>
      ` : ''}
      ${schoolsQrHtml()}
    </div>
  `
}

function authCenterHtml() {
  const info = state.authCenter || {}
  const configured = Boolean(info.configured)
  return `
    <div class="panel modal-body auth-center-panel">
      <div class="section-title">
        <span>授权中心</span>
        <button class="primary" type="button" id="syncAuthCenterBtn" ${configured ? '' : 'disabled'}>同步授权学校</button>
      </div>
      <div class="auth-center-row">
        <span class="status ${configured ? 'approved' : 'returned'}">${configured ? '已配置' : '未配置'}</span>
        <span class="muted">${configured ? esc(info.url || '') : '配置 TRAVEL_AUTH_CENTER_URL 和 TRAVEL_SYNC_TOKEN 后启用授权准入'}</span>
        <span class="muted">产品：${esc(info.product_key || 'payroll')}</span>
        <span class="muted">最近同步：${esc(info.lastSyncAt || '暂无')}</span>
        <span class="muted">学校数：${esc(info.lastSyncCount ?? 0)}</span>
      </div>
    </div>
  `
}

function schoolAuthStatusHtml(school) {
  if (school.eligible) return '<span class="status approved">可使用</span>'
  return '<span class="status returned">未开通</span>'
}

function schoolAuthMetaHtml(school) {
  const source = school.auth_source === 'authorization-center' ? '授权中心' : '本地'
  const expires = school.auth_expires_at ? `有效期 ${esc(school.auth_expires_at)}` : '未返回有效期'
  const synced = school.auth_synced_at ? `同步 ${esc(school.auth_synced_at)}` : ''
  return [source, expires, synced].filter(Boolean).join(' · ')
}

function schoolsQrHtml() {
  if (!state.schools.length) return '<div class="empty">暂无学校</div>'
  return `
    <div class="qr-grid">
      ${state.schools.map((school) => `
        <div class="qr-card">
          <div class="qr-info">
            <div class="qr-title">${esc(school.school_name)}</div>
            <div class="muted">${esc(school.school_code || '')}</div>
            <div>${schoolAuthStatusHtml(school)}</div>
            <div class="muted">${schoolAuthMetaHtml(school)}</div>
            <a class="qr-url" href="${esc(school.qr_url)}" target="_blank" rel="noreferrer">${esc(school.qr_url)}</a>
            <div class="row-actions">
              <button type="button" data-copy-qr="${esc(school.qr_url)}">复制链接</button>
              <a class="button-link" href="${esc(school.qr_url)}" target="_blank" rel="noreferrer">打开填报页</a>
            </div>
          </div>
          <img class="qr-image" src="${appUrl(`/api/schools/${school.id}/qr.svg`)}" alt="${esc(school.school_name)}二维码">
        </div>
      `).join('')}
    </div>
  `
}

function roleLabel(role) {
  if (role === 'school_approver') return '本校只读账号'
  if (role === 'school_admin') return '学校管理员'
  if (role === 'superadmin' || role === 'admin') return '超级管理员'
  return role || ''
}

function bindShell() {
  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST', body: '{}' })
    window.location.assign('/admin-portal/logout')
    return
    state.user = null
    render()
  })

  const schoolSwitcher = document.getElementById('schoolSwitcher')
  if (schoolSwitcher) {
    schoolSwitcher.addEventListener('change', async () => {
      const targetSchoolId = Number(schoolSwitcher.value)
      state.selectedSchoolId = targetSchoolId
      localStorage.setItem('travel_web_school_id', String(targetSchoolId))
      state.selected = new Set()
      await Promise.all([loadSettings(), loadApplications(), loadAuthCenterStatus()])
      if (state.selectedSchoolId !== targetSchoolId) return
      render()
    })
  }

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      state.view = button.dataset.view
      render()
    })
  })

  if (state.view === 'settings') {
    const settingsForm = document.getElementById('settingsForm')
    if (settingsForm) settingsForm.addEventListener('submit', saveSettings)
    const schoolForm = document.getElementById('schoolForm')
    if (schoolForm) schoolForm.addEventListener('submit', createSchoolFromForm)
    const syncBtn = document.getElementById('syncAuthCenterBtn')
    if (syncBtn) syncBtn.addEventListener('click', syncAuthCenter)
    document.querySelectorAll('[data-copy-qr]').forEach((button) => {
      button.addEventListener('click', () => copyQrUrl(button.dataset.copyQr))
    })
    return
  }

  const newApplicationBtn = document.getElementById('newApplicationBtn')
  if (newApplicationBtn) newApplicationBtn.addEventListener('click', () => showApplicationForm())
  document.getElementById('searchBtn').addEventListener('click', applyFilters)
  document.getElementById('monthFilter').addEventListener('change', applyFilters)
  document.getElementById('statusFilter').addEventListener('change', applyFilters)
  document.getElementById('keywordFilter').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') applyFilters()
  })


  const selectAll = document.getElementById('selectAll')
  if (selectAll) {
    selectAll.addEventListener('change', () => {
      state.selected = selectAll.checked
        ? new Set(state.applications.map((item) => Number(item.id)))
        : new Set()
      render()
    })
  }

  document.querySelectorAll('.row-check').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      const id = Number(checkbox.dataset.id)
      if (checkbox.checked) state.selected.add(id)
      else state.selected.delete(id)
      render()
    })
  })

  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', () => handleRowAction(button.dataset.action, Number(button.dataset.id)))
  })
}

async function saveSettings(event) {
  event.preventDefault()
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries())
  try {
    state.settings = await api('/api/settings/travel', { method: 'PUT', body: JSON.stringify(payload) })
    await loadSchools()
    toast('设置已保存')
    render()
  } catch (error) {
    toast(error.message)
  }
}

async function createSchoolFromForm(event) {
  event.preventDefault()
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries())
  try {
    const school = await api('/api/schools', { method: 'POST', body: JSON.stringify(payload) })
    await loadSchools()
    state.selectedSchoolId = Number(school.id)
    localStorage.setItem('travel_web_school_id', String(state.selectedSchoolId))
    await Promise.all([loadSettings(), loadApplications()])
    toast('学校已新增')
    render()
  } catch (error) {
    toast(error.message)
  }
}




async function syncAuthCenter() {
  try {
    const result = await api('/api/auth-center/sync', { method: 'POST', body: '{}' })
    await loadSchools()
    await Promise.all([loadSettings(), loadApplications(), loadAuthCenterStatus()])
    toast(`授权中心已同步：${result.count} 所学校`)
    render()
  } catch (error) {
    toast(error.message)
  }
}

async function copyQrUrl(url) {
  try {
    await navigator.clipboard.writeText(url)
    toast('二维码链接已复制')
  } catch {
    toast(url)
  }
}

async function applyFilters() {
  state.filters.month = document.getElementById('monthFilter').value
  state.filters.status = document.getElementById('statusFilter').value
  state.filters.keyword = document.getElementById('keywordFilter').value.trim()
  await loadApplications()
  render()
}

async function handleRowAction(action, id) {
  if (action !== 'edit') return
  try { showApplicationForm(await api(`/api/travel/applications/${id}`)) }
  catch (error) { toast(error.message) }
}

function showApplicationForm(detail = null) {
  const isEdit = Boolean(detail)
  const readOnly = !canEditSelectedSchool()
  const lines = isEdit ? detail.lines : [defaultLine()]
  const disabled = readOnly ? 'disabled' : ''
  const modal = document.createElement('div')
  modal.className = 'modal-backdrop'
  modal.innerHTML = `
    <form class="modal" id="applicationForm">
      <div class="modal-header">
        <div class="modal-title">${readOnly ? '查看差旅登记' : (isEdit ? '查看/编辑差旅登记' : '新增差旅登记')}</div>
        <button type="button" class="ghost" data-close>关闭</button>
      </div>
      <div class="modal-body">
        <div class="form-grid">
          <label>工作单位<input name="unit_name" value="${esc(detail?.unit_name || state.settings.unitName || '')}" ${disabled}></label>
          <label>出差人<input name="applicant_name" value="${esc(detail?.applicant_name || '')}" required ${disabled}></label>
          <label>部门<input name="department" value="${esc(detail?.department || '')}" ${disabled}></label>
          <label>出差人数<input name="traveler_count" type="number" min="1" step="1" value="${esc(detail?.traveler_count ?? 1)}" ${disabled}></label>
          <label>交通工具<input name="transport" value="${esc(detail?.transport || state.settings.defaultTransport || '')}" ${disabled}></label>
          <label class="full">备注<textarea name="remark" ${disabled}>${esc(detail?.remark || '')}</textarea></label>
          ${readOnly ? '' : '<label class="full">附件<input type="file" id="attachmentInput" multiple></label>'}
        </div>
        ${attachmentHtml(detail)}
        <div class="section-title">
          <span>出差明细</span>
          ${readOnly ? '' : '<button type="button" id="addLineBtn">增加明细</button>'}
        </div>
        <div class="table-wrap">
          <table class="lines-table">
            <thead>
              <tr>
                <th>日期</th>
                <th>起点</th>
                <th>讫点</th>
                <th>事由</th>
                <th>天数</th>
                <th>补助标准</th>
                <th>交通</th>
                <th>住宿</th>
                <th>伙食</th>
                <th>市内交通</th>
                <th>保险</th>
                <th>订退票</th><th>会务费</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="lineRows">${lines.map((line) => lineRowHtml(line, readOnly)).join('')}</tbody>
          </table>
        </div>
        <div class="summary-strip" id="formSummary"></div>
      </div>
      <div class="modal-footer">
        <button type="button" data-close>取消</button>
        ${readOnly ? '' : '<button class="primary" type="submit">保存</button>'}
      </div>
    </form>
  `
  document.body.appendChild(modal)
  const form = modal.querySelector('#applicationForm')
  modal.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => modal.remove()))
  const addLineBtn = modal.querySelector('#addLineBtn')
  if (addLineBtn) {
    addLineBtn.addEventListener('click', () => {
      modal.querySelector('#lineRows').insertAdjacentHTML('beforeend', lineRowHtml(defaultLine(), false))
      bindLineEvents(modal)
      updateFormSummary(modal)
    })
  }
  if (!readOnly) bindLineEvents(modal)
  updateFormSummary(modal)
  let saving = false
  let persistedId = isEdit ? Number(detail.id) : 0
  const uploadedFiles = new WeakSet()
  const submitBtn = form.querySelector('button[type="submit"]')
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (saving) return
    const payload = collectApplicationForm(form)
    for (let i = 0; i < payload.lines.length; i += 1) {
      const line = payload.lines[i]
      if (!line.travel_date) {
        toast(`第${i + 1}条明细缺少日期`)
        return
      }
      if (line.start_date && line.end_date && line.end_date < line.start_date) {
        toast(`第${i + 1}条明细结束日期不能早于起始日期`)
        return
      }
      if (!(Number(line.days) > 0)) {
        toast(`第${i + 1}条明细天数必须大于0`)
        return
      }
    }
    saving = true
    if (submitBtn) submitBtn.disabled = true
    try {
      const saved = persistedId > 0
        ? await api(`/api/travel/applications/${persistedId}`, { method: 'PUT', body: JSON.stringify(payload) })
        : await api('/api/travel/applications', { method: 'POST', body: JSON.stringify(payload) })
      persistedId = Number(saved.id) || persistedId
      await uploadSelectedFiles(persistedId, modal.querySelector('#attachmentInput')?.files, uploadedFiles)
      await loadApplications()
      modal.remove()
      render()
      toast('差旅登记已保存')
    } catch (error) {
      toast(error.message)
    } finally {
      saving = false
      if (submitBtn) submitBtn.disabled = false
    }
  })
}

function attachmentHtml(detail) {
  if (!detail?.attachments?.length) return ''
  return `
    <div class="attachment-list">
      ${detail.attachments.map((item) => `<a href="${appUrl(`/api/travel/attachments/${item.id}/download`)}" target="_blank">${esc(item.file_name)}</a>`).join('')}
    </div>
  `
}

function localTodayText() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function defaultLine() {
  const today = localTodayText()
  return {
    travel_date: today,
    start_place: '',
    end_place: '',
    purpose: '',
    days: 1,
    allowance_standard: Number(state.settings.defaultAllowanceStandard || 40),
    transport_fee: 0,
    hotel_fee: 0,
    meal_allowance: 0,
    city_transport_fee: 0,
    insurance_fee: 0,
    ticket_fee: 0,
    meeting_fee: 0
  }
}

function lineRowHtml(line, readOnly = false) {
  const disabled = readOnly ? 'disabled' : ''
  return `
    <tr>
      <td><input name="travel_date" type="date" value="${esc(line.travel_date || '')}" ${disabled}><input name="hotel_nights" type="hidden" value="${esc(line.hotel_nights ?? '')}"></td>
      <td><input name="start_place" value="${esc(line.start_place || '')}" required ${disabled}></td>
      <td><input name="end_place" value="${esc(line.end_place || '')}" required ${disabled}></td>
      <td><input class="purpose-input" name="purpose" value="${esc(line.purpose || '')}" required ${disabled}></td>
      <td><input name="days" type="number" min="0" step="0.5" value="${esc(line.days || 1)}" ${disabled}></td>
      <td><input name="allowance_standard" type="number" min="0" step="0.01" value="${esc(line.allowance_standard || state.settings.defaultAllowanceStandard || 0)}" ${disabled}></td>
      <td><input name="transport_fee" type="number" min="0" step="0.01" value="${esc(line.transport_fee || 0)}" ${disabled}></td>
      <td><input name="hotel_fee" type="number" min="0" step="0.01" value="${esc(line.hotel_fee || 0)}" ${disabled}></td>
      <td><input name="meal_allowance" type="number" min="0" step="0.01" value="${esc(line.meal_allowance || 0)}" ${disabled}></td>
      <td><input name="city_transport_fee" type="number" min="0" step="0.01" value="${esc(line.city_transport_fee || 0)}" ${disabled}></td>
      <td><input name="insurance_fee" type="number" min="0" step="0.01" value="${esc(line.insurance_fee || 0)}" ${disabled}></td>
      <td><input name="ticket_fee" type="number" min="0" step="0.01" value="${esc(line.ticket_fee || 0)}" ${disabled}></td>
      <td><input name="meeting_fee" type="number" min="0" step="0.01" value="${esc(line.meeting_fee || 0)}" ${disabled}></td>
      <td>${readOnly ? '' : '<button type="button" class="danger" data-remove-line>删除</button>'}</td>
    </tr>
  `
}

function bindLineEvents(scope) {
  scope.querySelectorAll('[data-remove-line]').forEach((button) => {
    button.onclick = () => {
      const rows = scope.querySelectorAll('#lineRows tr')
      if (rows.length <= 1) {
        toast('至少保留一条明细')
        return
      }
      button.closest('tr').remove()
      updateFormSummary(scope)
    }
  })
  scope.querySelectorAll('#lineRows input').forEach((input) => {
    input.oninput = () => updateFormSummary(scope)
  })
}

function numberInput(row, name) {
  return Number(row.querySelector(`[name="${name}"]`)?.value || 0)
}

function lineAmount(row) {
  const days = numberInput(row, 'days')
  const standard = numberInput(row, 'allowance_standard')
  return days * standard +
    numberInput(row, 'transport_fee') +
    numberInput(row, 'hotel_fee') +
    numberInput(row, 'meal_allowance') +
    numberInput(row, 'city_transport_fee') +
    numberInput(row, 'insurance_fee') +
    numberInput(row, 'ticket_fee') +
    numberInput(row, 'meeting_fee')
}

function updateFormSummary(scope) {
  const rows = [...scope.querySelectorAll('#lineRows tr')]
  const days = rows.reduce((sum, row) => sum + numberInput(row, 'days'), 0)
  const total = rows.reduce((sum, row) => sum + lineAmount(row), 0)
  scope.querySelector('#formSummary').innerHTML = `
    <span>明细：<strong>${rows.length}</strong> 条</span>
    <span>合计天数：<strong>${yuan(days)}</strong></span>
    <span>合计金额：<strong>${yuan(total)}</strong> 元</span>
  `
}

function collectApplicationForm(form) {
  const fd = new FormData(form)
  const rows = [...form.querySelectorAll('#lineRows tr')]
  return {
    school_id: state.selectedSchoolId,
    unit_name: fd.get('unit_name'),
    applicant_name: fd.get('applicant_name'),
    department: fd.get('department'),
    // 出差人数：整单一个，伙食补助和市内交通补助按人头算。
    traveler_count: Math.max(1, Math.round(Number(fd.get('traveler_count'))) || 1),
    transport: fd.get('transport'),
    remark: fd.get('remark'),
    lines: rows.map((row) => {
      const startDate = row.querySelector('[name="start_date"]')?.value
      const endDate = row.querySelector('[name="end_date"]')?.value
      return {
        travel_date: row.querySelector('[name="travel_date"]').value,
        ...(startDate !== undefined ? { start_date: startDate } : {}),
        ...(endDate !== undefined ? { end_date: endDate } : {}),
        start_place: row.querySelector('[name="start_place"]').value,
        end_place: row.querySelector('[name="end_place"]').value,
        purpose: row.querySelector('[name="purpose"]').value,
        days: numberInput(row, 'days'),
        allowance_standard: numberInput(row, 'allowance_standard'),
        transport_fee: numberInput(row, 'transport_fee'),
        hotel_fee: numberInput(row, 'hotel_fee'),
        hotel_nights: row.querySelector('[name="hotel_nights"]')?.value || null,
        meal_allowance: numberInput(row, 'meal_allowance'),
        city_transport_fee: numberInput(row, 'city_transport_fee'),
        insurance_fee: numberInput(row, 'insurance_fee'),
        ticket_fee: numberInput(row, 'ticket_fee'),
        meeting_fee: numberInput(row, 'meeting_fee')
      }
    })
  }
}

async function uploadSelectedFiles(applicationId, files, uploadedFiles) {
  for (const file of files || []) {
    if (uploadedFiles && uploadedFiles.has(file)) continue
    const dataUrl = await fileToDataUrl(file)
    await api('/api/travel/attachments', {
      method: 'POST',
      body: JSON.stringify({
        application_id: applicationId,
        file_name: file.name,
        data_url: dataUrl
      })
    })
    if (uploadedFiles) uploadedFiles.add(file)
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('附件读取失败'))
    reader.readAsDataURL(file)
  })
}

init()
