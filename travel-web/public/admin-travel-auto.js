;(function () {
  const policy = window.TravelPolicy
  if (!policy) return

  function money(value) {
    const n = Number(value || 0)
    return Number.isFinite(n) ? n.toFixed(2) : '0.00'
  }

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  }

  function addDays(dateText, days) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || ''))
    if (!m) return dateText || ''
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    d.setUTCDate(d.getUTCDate() + Math.max(0, Number(days || 0)))
    return d.toISOString().slice(0, 10)
  }

  function read(row, name) {
    return row.querySelector(`[name="${name}"]`)?.value || ''
  }

  function num(row, name) {
    const n = Number(read(row, name) || 0)
    return Number.isFinite(n) ? n : 0
  }

  /** 出差人数是整单一个，从当前弹窗表单输入框读；没填或填错按 1 人。 */
  function readTravelerCount(scope) {
    const root = scope || document
    const raw = root.querySelector('[name="traveler_count"]')?.value
    const value = Math.round(Number(raw))
    return Number.isFinite(value) && value >= 1 ? value : 1
  }

  function checked(row, name) {
    return Boolean(row.querySelector(`[name="${name}"]`)?.checked)
  }

  function hidden(name, value) {
    return `<input type="hidden" name="${name}" value="${esc(value)}">`
  }

  function rowResult(row, refreshHotelNights = false) {
    const startDate = read(row, 'start_date') || read(row, 'travel_date')
    const endDate = read(row, 'end_date') || startDate
    const nightsInput = row.querySelector('[name="hotel_nights"]')
    const suggestedNights = policy.defaultHotelNights(startDate, endDate)
    if (nightsInput && (refreshHotelNights || nightsInput.dataset.touched !== '1')) {
      nightsInput.value = String(suggestedNights)
    }
    return policy.calculate({
      startDate,
      endDate,
      startPlace: read(row, 'start_place'),
      endPlace: read(row, 'end_place'),
      hotelNights: nightsInput ? nightsInput.value : suggestedNights,
      hotelActual: read(row, 'hotel_fee'),
      unitVehicleProvided: checked(row, 'unit_vehicle_provided'),
      officialReception: checked(row, 'official_reception'),
      travelerCount: readTravelerCount(typeof row.closest === 'function' ? row.closest('form') : null)
    })
  }

  // 伙食补助按原标准、市内交通补助按往返天数默认填。公务出差可手填全程金额，包食宿可改为 0；
  // 改过之后就认手填、不再自动覆盖；要回到默认值用这一行的「重填」。
  function isManual(row, name) {
    return row.querySelector(`[name="${name}"]`)?.dataset.touched === '1'
  }

  function syncLegacyFields(row, result) {
    const set = (name, value) => {
      const input = row.querySelector(`[name="${name}"]`)
      if (input) input.value = value == null ? '' : String(value)
    }
    set('travel_date', read(row, 'start_date'))
    set('days', result.days)
    set('allowance_standard', 0)
    if (!isManual(row, 'meal_allowance')) set('meal_allowance', money(result.mealTotal))
    if (!isManual(row, 'city_transport_fee')) set('city_transport_fee', money(result.cityTransportTotal))
  }

  // 平时不显示任何系统判断，只有某一笔超过标准时才点名提示是哪一笔、超了多少。
  function ruleText(row, result) {
    const messages = []
    if (result.hotelOverLimit) {
      messages.push(`住宿费超标 ${money(result.hotelExcess)} 元（限额 ${money(result.hotelLimit)} 元）`)
    } else if (result.hotelDailyLimit === null && result.hotelActual > 0) {
      messages.push('住宿费未匹配到标准，请人工审核')
    }
    for (const [name, standard, label] of [
      ['meal_allowance', result.mealTotal, '伙食补助'],
      // 往返默认金额不是公务出差上限，手填仍按完整行程及人数核对。
      ['city_transport_fee', result.cityTransportDaily * result.days * result.travelerCount, '市内交通费']
    ]) {
      if (!isManual(row, name)) continue
      const filled = num(row, name)
      if (filled > standard + 0.005) {
        messages.push(`${label}超标 ${money(filled - standard)} 元（标准 ${money(standard)} 元）`)
      }
    }
    if (!messages.length) return { cls: '', html: '' }
    return {
      cls: 'auto-rule-warn',
      html: `<div class="auto-rule auto-rule-warn">${messages.map((text) => esc(text)).join('<br>')}</div>`
    }
  }

  function recalcRow(row, refreshHotelNights = false) {
    if (!row.dataset.autoPolicyRow) return
    const result = rowResult(row, refreshHotelNights)
    syncLegacyFields(row, result)
    const box = row.querySelector('.auto-rule-cell')
    if (box) box.innerHTML = ruleText(row, result).html
    return result
  }

  function localTodayText() {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  }

  function upgradeRow(row, readOnly) {
    if (row.dataset.autoPolicyRow) return

    const travelDate = read(row, 'travel_date') || localTodayText()
    const legacyDays = Math.max(1, num(row, 'days') || 1)
    const startDate = travelDate
    const endDate = addDays(startDate, legacyDays - 1)
    const startPlace = read(row, 'start_place')
    const endPlace = read(row, 'end_place')
    const purpose = read(row, 'purpose')
    const transportFee = num(row, 'transport_fee')
    const hotelFee = num(row, 'hotel_fee')
    const savedNightsText = read(row, 'hotel_nights')
    const savedNights = Number(savedNightsText)
    const hasSavedNights = savedNightsText.trim() !== '' && Number.isFinite(savedNights) && savedNights >= 0
    const hotelNights = hasSavedNights ? savedNights : Math.max(0, legacyDays - 1)
    const insuranceFee = num(row, 'insurance_fee')
    const ticketFee = num(row, 'ticket_fee')
    const meetingFee = num(row, 'meeting_fee')
    const savedMeal = num(row, 'meal_allowance')
    const savedCity = num(row, 'city_transport_fee')
    const disabled = readOnly ? 'disabled' : ''

    const basic = policy.calculate({
      startDate,
      endDate,
      startPlace,
      endPlace,
      hotelNights,
      hotelActual: hotelFee,
      unitVehicleProvided: false,
      officialReception: false,
      travelerCount: readTravelerCount(typeof row.closest === 'function' ? row.closest('form') : null)
    })
    // 已保存金额与当前默认值不同（含旧版全程补助、包食宿、单位派车等），按手填原样保留不重算。
    const mealManual = Math.abs(savedMeal - basic.mealTotal) > 0.005
    const cityManual = Math.abs(savedCity - basic.cityTransportTotal) > 0.005

    row.dataset.autoPolicyRow = '1'
    row.innerHTML = `
      <td>
        <input name="start_date" type="date" value="${esc(startDate)}" ${disabled}>
        ${hidden('travel_date', travelDate)}
        ${hidden('days', legacyDays)}
        ${hidden('allowance_standard', 0)}
      </td>
      <td><input name="end_date" type="date" value="${esc(endDate)}" ${disabled}></td>
      <td><input name="start_place" value="${esc(startPlace)}" placeholder="如：沭阳县桑墟镇" required ${disabled}></td>
      <td><input name="end_place" value="${esc(endPlace)}" placeholder="如：南京市鼓楼区" required ${disabled}></td>
      <td><input class="purpose-input" name="purpose" value="${esc(purpose)}" required ${disabled}></td>
      <td><input name="hotel_nights" type="number" min="0" step="1" value="${hotelNights}" data-touched="${hasSavedNights ? '1' : '0'}" ${disabled}></td>
      <td><input name="transport_fee" type="number" min="0" step="0.01" value="${esc(transportFee || '')}" ${disabled}></td>
      <td><input name="hotel_fee" type="number" min="0" step="0.01" value="${esc(hotelFee || '')}" ${disabled}></td>
      <td><input name="meal_allowance" type="number" min="0" step="0.01" value="${esc(money(savedMeal))}" data-touched="${mealManual ? '1' : '0'}" ${disabled}></td>
      <td><input name="city_transport_fee" type="number" min="0" step="0.01" value="${esc(money(savedCity))}" data-touched="${cityManual ? '1' : '0'}" ${disabled}></td>
      <td><input name="insurance_fee" type="number" min="0" step="0.01" value="${esc(insuranceFee || '')}" ${disabled}></td>
      <td><input name="ticket_fee" type="number" min="0" step="0.01" value="${esc(ticketFee || '')}" ${disabled}></td>
      <td><input name="meeting_fee" type="number" min="0" step="0.01" value="${esc(meetingFee || '')}" ${disabled}></td>
      <td class="auto-check"><label><input name="unit_vehicle_provided" type="checkbox" ${disabled}>单位派车</label></td>
      <td class="auto-check"><label><input name="official_reception" type="checkbox" ${disabled}>公务接待</label></td>
      <td class="auto-rule-cell"></td>
      <td>${readOnly ? '' : '<button type="button" data-auto-line title="按标准重新计算伙食补助、市内交通补助和住宿晚数">重填</button> <button type="button" class="danger" data-remove-line>删除</button>'}</td>
    `

    const nights = row.querySelector('[name="hotel_nights"]')
    nights?.addEventListener('input', () => { nights.dataset.touched = '1' })
    recalcRow(row)
  }

  function updateSummary(modal) {
    const rows = [...modal.querySelectorAll('#lineRows tr')].filter((row) => row.dataset.autoPolicyRow)
    const results = rows.map((row) => recalcRow(row)).filter(Boolean)
    const totalDays = results.reduce((sum, r) => sum + Number(r.days || 0), 0)
    const total = rows.reduce((sum, row) => sum +
      num(row, 'transport_fee') +
      num(row, 'hotel_fee') +
      num(row, 'meal_allowance') +
      num(row, 'city_transport_fee') +
      num(row, 'insurance_fee') +
      num(row, 'ticket_fee') +
      num(row, 'meeting_fee'), 0)
    const summary = modal.querySelector('#formSummary')
    if (summary) summary.innerHTML = `
      <span>明细：<strong>${rows.length}</strong> 条</span>
      <span>合计天数：<strong>${money(totalDays)}</strong></span>
      <span>合计金额：<strong>${money(total)}</strong> 元</span>
    `
  }

  function upgradeModal(modal) {
    if (!modal || modal.dataset.autoPolicyModal === '1') return
    const form = modal.querySelector('#applicationForm')
    const tbody = modal.querySelector('#lineRows')
    const table = modal.querySelector('.lines-table')
    if (!form || !tbody || !table) return

    modal.dataset.autoPolicyModal = '1'
    const readOnly = !form.querySelector('button[type="submit"]')

    const head = table.querySelector('thead tr')
    if (head) head.innerHTML = `
      <th>起始日期</th><th>结束日期</th><th>起点</th><th>讫点</th><th>事由</th>
      <th>住宿晚数</th><th>城市间交通</th><th>住宿</th><th>伙食补助</th><th>市内交通</th><th>保险</th><th>订退票</th><th>会务费</th>
      <th>派车</th><th>接待</th><th>超标提示</th><th>操作</th>
    `

    tbody.querySelectorAll('tr').forEach((row) => upgradeRow(row, readOnly))

    const rowObserver = new MutationObserver(() => {
      tbody.querySelectorAll('tr').forEach((row) => upgradeRow(row, readOnly))
      updateSummary(modal)
    })
    rowObserver.observe(tbody, { childList: true })

    const travelerInput = form.querySelector('[name="traveler_count"]')
    if (travelerInput && !readOnly) {
      const recalcAllForTravelerCount = () => {
        tbody.querySelectorAll('tr').forEach((row) => {
          if (row.dataset.autoPolicyRow) recalcRow(row)
        })
        updateSummary(modal)
      }
      travelerInput.addEventListener('input', recalcAllForTravelerCount)
      travelerInput.addEventListener('change', recalcAllForTravelerCount)
    }

    table.addEventListener('input', (event) => {
      const row = event.target.closest('tr')
      if (!row?.dataset.autoPolicyRow) return
      if (event.target.name === 'meal_allowance' || event.target.name === 'city_transport_fee') {
        event.target.dataset.touched = '1'
      }
      const refreshNights = event.target.name === 'start_date' || event.target.name === 'end_date'
      if (refreshNights) {
        const nights = row.querySelector('[name="hotel_nights"]')
        if (nights) nights.dataset.touched = '0'
      }
      recalcRow(row, refreshNights)
      updateSummary(modal)
    })
    table.addEventListener('change', (event) => {
      const row = event.target.closest('tr')
      if (!row?.dataset.autoPolicyRow) return
      recalcRow(row)
      updateSummary(modal)
    })
    table.addEventListener('click', (event) => {
      const autoButton = event.target.closest('[data-auto-line]')
      if (autoButton) {
        event.preventDefault()
        event.stopPropagation()
        const row = autoButton.closest('tr')
        row?.querySelectorAll('[name="hotel_nights"], [name="meal_allowance"], [name="city_transport_fee"]')
          .forEach((input) => { input.dataset.touched = '0' })
        if (row) recalcRow(row, true)
        updateSummary(modal)
        return
      }
      const button = event.target.closest('[data-remove-line]')
      if (!button) return
      event.preventDefault()
      event.stopPropagation()
      const rows = tbody.querySelectorAll('tr')
      if (rows.length <= 1) {
        if (typeof window.toast === 'function') window.toast('至少保留一条明细')
        return
      }
      button.closest('tr')?.remove()
      updateSummary(modal)
    }, true)

    updateSummary(modal)
  }

  const style = document.createElement('style')
  style.textContent = `
    .lines-table .auto-check { min-width: 78px; white-space: nowrap; }
    .lines-table .auto-check label { display:flex; gap:4px; align-items:center; }
    .lines-table .auto-rule-cell { min-width: 150px; white-space: normal; line-height:1.55; }
    .auto-rule { font-size:12px; color:var(--muted, #64748b); }
    .auto-rule strong { color:inherit; }
    .auto-rule-ok { color:#16794b; }
    .auto-rule-warn { color:#b42318; font-weight:600; }
    .auto-policy-note { margin-top:10px; }
  `
  document.head.appendChild(style)

  const observer = new MutationObserver(() => {
    document.querySelectorAll('.modal-backdrop').forEach(upgradeModal)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  document.querySelectorAll('.modal-backdrop').forEach(upgradeModal)
})()
