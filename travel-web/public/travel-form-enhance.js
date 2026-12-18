;(function () {
  const policy = window.TravelPolicy
  const locations = window.TravelLocations
  if (!policy) return

  function read(row, name) {
    return row.querySelector(`[name="${name}"]`)?.value || ''
  }

  /** 出差人数是整单一个，从表头输入框读；没填或填错按 1 人。 */
  function readTravelerCount() {
    const raw = document.querySelector('[name="traveler_count"]')?.value
    const value = Math.round(Number(raw))
    return Number.isFinite(value) && value >= 1 ? value : 1
  }

  function checked(row, name) {
    return Boolean(row.querySelector(`[name="${name}"]`)?.checked)
  }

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

  function isTravelRow(node) {
    return Boolean(node?.matches?.('.public-line, #lineRows tr'))
  }

  function resultFor(row) {
    const startDate = read(row, 'start_date') || read(row, 'travel_date')
    const endDate = read(row, 'end_date') || startDate
    const suggestedNights = policy.defaultHotelNights(startDate, endDate)
    const nights = row.querySelector('[name="hotel_nights"]')
    return policy.calculate({
      startDate,
      endDate,
      startPlace: read(row, 'start_place'),
      endPlace: read(row, 'end_place'),
      hotelNights: nights ? nights.value : suggestedNights,
      hotelActual: read(row, 'hotel_fee'),
      unitVehicleProvided: checked(row, 'unit_vehicle_provided'),
      officialReception: checked(row, 'official_reception'),
      travelerCount: readTravelerCount()
    })
  }

  function rememberDisabled(input) {
    if (!input || input.dataset.originalDisabled != null) return
    input.dataset.originalDisabled = input.disabled ? '1' : '0'
  }

  function restoreDisabled(input) {
    if (!input) return
    input.disabled = input.dataset.originalDisabled === '1'
  }

  function enforceSameDay(row) {
    const start = read(row, 'start_date') || read(row, 'travel_date')
    const end = read(row, 'end_date') || start
    const nights = row.querySelector('[name="hotel_nights"]')
    const hotel = row.querySelector('[name="hotel_fee"]')
    if (!start || !end || !nights || !hotel) return false

    rememberDisabled(nights)
    rememberDisabled(hotel)
    const sameDay = start === end
    let changed = false

    if (sameDay) {
      if (nights.value !== '0') { nights.value = '0'; changed = true }
      if (hotel.value !== '') { hotel.value = ''; changed = true }
      if (!nights.disabled) { nights.disabled = true; changed = true }
      if (!hotel.disabled) { hotel.disabled = true; changed = true }
      nights.dataset.forcedSameDay = '1'
      hotel.dataset.forcedSameDay = '1'
    } else if (nights.dataset.forcedSameDay === '1' || hotel.dataset.forcedSameDay === '1') {
      restoreDisabled(nights)
      restoreDisabled(hotel)
      nights.dataset.touched = '0'
      delete nights.dataset.forcedSameDay
      delete hotel.dataset.forcedSameDay
      changed = true
    }
    return changed
  }

  // 原来这里会在每行下面画一块「系统预填标准」。按业务要求，页面上不再展示系统判断，
  // 只由各自页面在超标时点名提示，所以这块整个去掉；enforceSameDay 之类的行为保持不变。
  function attachLocationInputs(row) {
    if (!locations) return
    row.querySelectorAll('input[name="start_place"], input[name="end_place"]').forEach((input) => {
      locations.attach(input)
    })
  }

  function enhanceRow(row, dispatchIfChanged = false) {
    if (!isTravelRow(row)) return
    attachLocationInputs(row)
    const changed = enforceSameDay(row)
    if (changed && dispatchIfChanged) {
      const trigger = row.querySelector('[name="start_date"]') || row.querySelector('[name="travel_date"]')
      queueMicrotask(() => trigger?.dispatchEvent(new Event('input', { bubbles: true })))
    }
  }

  function enhanceAll(dispatchIfChanged = false) {
    document.querySelectorAll('.public-line, #lineRows tr').forEach((row) => enhanceRow(row, dispatchIfChanged))
  }

  document.addEventListener('input', (event) => {
    const row = event.target.closest?.('.public-line, #lineRows tr')
    if (row) enforceSameDay(row)
  }, true)

  document.addEventListener('change', (event) => {
    const row = event.target.closest?.('.public-line, #lineRows tr')
    if (row) enforceSameDay(row)
  }, true)

  // 只处理新插入的差旅行。旧实现对任意 DOM 变化都全页 enhanceAll，
  // 而当时的预填面板自己又会改 innerHTML，导致 MutationObserver 自触发循环，
  // 扫码页和新增登记弹窗会持续占用 CPU、表现为页面打开/输入明显卡顿。
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue
        if (isTravelRow(node)) enhanceRow(node, true)
        node.querySelectorAll?.('.public-line, #lineRows tr').forEach((row) => enhanceRow(row, true))
      }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true })
  enhanceAll(true)

  const style = document.createElement('style')
  style.textContent = `
    .location-suggest-menu{position:absolute;z-index:100000;background:#fff;border:1px solid #d7dee8;border-radius:10px;box-shadow:0 10px 28px rgba(15,23,42,.16);padding:5px;max-height:310px;overflow:auto}
    .location-suggest-menu[hidden]{display:none!important}
    .location-suggest-item{display:block;width:100%;border:0;background:transparent;text-align:left;padding:9px 10px;border-radius:7px;cursor:pointer;font-size:13px;color:#1f2937}
    .location-suggest-item:hover{background:#f1f5f9}
    input[name="hotel_fee"]:disabled,input[name="hotel_nights"]:disabled{background:#f1f5f9!important;color:#94a3b8!important;cursor:not-allowed}
    @media(max-width:720px){.location-suggest-menu{max-width:calc(100vw - 24px)}}
  `
  document.head.appendChild(style)
})()
