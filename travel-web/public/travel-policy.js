;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  root.TravelPolicy = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DAY_MS = 24 * 60 * 60 * 1000

  const SHUYANG_TOWNS = [
    '沭城', '梦溪', '南湖', '十字', '章集', '七雄', '陇集', '高墟', '耿圩', '韩山', '胡集', '华冲',
    '李恒', '刘集', '龙庙', '马厂', '庙头', '钱集', '青伊湖', '桑墟', '塘沟', '潼阳', '吴集', '贤官',
    '新河', '颜集', '悦来', '扎下', '周集', '汤涧', '西圩', '张圩', '东小店'
  ]

  const JIANGSU_380 = ['南京', '苏州', '无锡', '常州', '镇江']
  const JIANGSU_360 = ['徐州', '淮安', '盐城', '连云港', '宿迁', '扬州', '泰州', '南通']

  const PROVINCE_HOTEL = [
    [['北京'], 500], [['天津'], 380], [['河北', '石家庄'], 350], [['山西', '太原'], 350],
    [['内蒙古', '呼和浩特'], 350], [['辽宁', '沈阳'], 350], [['吉林', '长春'], 350],
    [['黑龙江', '哈尔滨'], 350], [['上海'], 500], [['浙江', '杭州'], 400], [['安徽', '合肥'], 350],
    [['福建', '福州'], 380], [['江西', '南昌'], 350], [['山东', '济南'], 380], [['河南', '郑州'], 380],
    [['湖北', '武汉'], 350], [['湖南', '长沙'], 350], [['广东', '广州'], 450], [['广西', '南宁'], 350],
    [['海南', '海口'], 350], [['重庆'], 370], [['四川', '成都'], 370], [['贵州', '贵阳'], 370],
    [['云南', '昆明'], 380], [['西藏', '拉萨'], 350], [['陕西', '西安'], 350], [['甘肃', '兰州'], 350],
    [['青海', '西宁'], 350], [['宁夏', '银川'], 350], [['新疆', '乌鲁木齐'], 350]
  ]

  const CITY_HOTEL = [
    { aliases: ['大连'], normal: 350, peak: 420, months: [7, 8, 9] },
    { aliases: ['哈尔滨'], normal: 350, peak: 420, months: [7, 8, 9] },
    { aliases: ['青岛'], normal: 380, peak: 450, months: [7, 8, 9] },
    { aliases: ['宁波'], normal: 350 },
    { aliases: ['厦门'], normal: 400 },
    { aliases: ['深圳'], normal: 450 },
    { aliases: ['海口', '海南'], normal: 350, peak: 450, months: [11, 12, 1, 2] },
    { aliases: ['拉萨', '西藏'], normal: 350, peak: 530, months: [6, 7, 8, 9] },
    { aliases: ['西宁', '青海'], normal: 350, peak: 530, months: [6, 7, 8, 9] }
  ]

  function clean(value) {
    return String(value || '').replace(/\s+/g, '').trim()
  }

  function parseDate(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
    if (!m) return null
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    return Number.isNaN(d.getTime()) ? null : d
  }

  function travelDays(startDate, endDate) {
    const start = parseDate(startDate)
    const end = parseDate(endDate)
    if (!start || !end || end < start) return 0
    return Math.floor((end - start) / DAY_MS) + 1
  }

  function defaultHotelNights(startDate, endDate) {
    return Math.max(0, travelDays(startDate, endDate) - 1)
  }

  const SUQIAN_OTHER_COUNTIES = ['宿城', '宿豫', '泗阳', '泗洪']
  const JIANGSU_OTHER_CITIES = ['南京', '苏州', '无锡', '常州', '镇江', '徐州', '淮安', '盐城', '连云港', '扬州', '泰州', '南通']
  const OUTSIDE_PROVINCE_KEYWORDS = [
    ...PROVINCE_HOTEL.flatMap(([aliases]) => aliases),
    ...CITY_HOTEL.flatMap((city) => city.aliases),
    '香港', '澳门', '台湾'
  ]

  function containsPlaceName(text, keyword) {
    let idx = text.indexOf(keyword)
    while (idx !== -1) {
      const rest = text.slice(idx + keyword.length)
      // 排除道路街巷名误命中城市名（例如“上海市黄浦区南京东路”中的“南京东路”）
      if (!/^(?:[东西南北中]?路|大道|街|巷|弄|胡同|桥)/.test(rest)) {
        return true
      }
      idx = text.indexOf(keyword, idx + keyword.length)
    }
    return false
  }

  function hasExplicitOutsideJiangsuPrefix(place) {
    const text = clean(place)
    if (!text || text.includes('沭阳')) return false
    if (text.startsWith('江苏') || text.startsWith('宿迁')) return false
    const provMatch = /^([一-龥]{2,5}(?:省|自治区|特别行政区))/.exec(text)
    if (provMatch && !provMatch[1].startsWith('江苏')) return true
    if (OUTSIDE_PROVINCE_KEYWORDS.some((kw) => containsPlaceName(text, kw))) {
      return true
    }
    const cityMatch = /^([一-龥]{2,5}(?:市|自治州|盟))/.exec(text)
    if (cityMatch) {
      const cityName = cityMatch[1].replace(/(?:市|自治州|盟)$/, '')
      if (cityName !== '宿迁' && !JIANGSU_OTHER_CITIES.includes(cityName)) {
        return true
      }
    }
    return false
  }

  function hasNonShuyangJurisdiction(place) {
    const text = clean(place)
    if (!text || text.includes('沭阳')) return false
    if (hasExplicitOutsideJiangsuPrefix(text)) return true
    if (SUQIAN_OTHER_COUNTIES.some((name) => containsPlaceName(text, name))) return true
    if (JIANGSU_OTHER_CITIES.some((name) => containsPlaceName(text, name))) return true
    const countyMatch = /^([一-龥]{2,5}(?:县|市|区))/.exec(text)
    if (countyMatch && !countyMatch[1].startsWith('沭阳') && !SHUYANG_TOWNS.some((t) => countyMatch[1].startsWith(t))) {
      return true
    }
    return false
  }

  function townOf(place) {
    const text = clean(place)
    if (!text || hasNonShuyangJurisdiction(text)) return ''
    return SHUYANG_TOWNS.find((name) => containsPlaceName(text, name)) || ''
  }

  function isShuyang(place) {
    const text = clean(place)
    if (!text) return false
    if (text.includes('沭阳')) return true
    if (hasNonShuyangJurisdiction(text)) return false
    return Boolean(townOf(text))
  }

  function isSuqian(place) {
    const text = clean(place)
    if (!text) return false
    if (isShuyang(text)) return true
    if (hasExplicitOutsideJiangsuPrefix(text)) return false
    return ['宿迁', ...SUQIAN_OTHER_COUNTIES].some((name) => containsPlaceName(text, name))
  }

  function isJiangsu(place) {
    const text = clean(place)
    if (!text) return false
    if (isSuqian(text)) return true
    if (hasExplicitOutsideJiangsuPrefix(text)) return false
    return text.includes('江苏') || [...JIANGSU_380, ...JIANGSU_360].some((name) => containsPlaceName(text, name))
  }

  function classifyScope(startPlace, endPlace) {
    const start = clean(startPlace)
    const end = clean(endPlace)
    if (!end) return { code: 'UNKNOWN', label: '待判断' }

    if (isShuyang(end)) {
      const startTown = townOf(start)
      const endTown = townOf(end)
      if (startTown && endTown && startTown === endTown) return { code: 'LOCAL_STATION', label: '常驻地范围内' }
      return { code: 'COUNTY_OUTSIDE', label: '沭阳县内、常驻地外' }
    }
    if (isSuqian(end)) return { code: 'SUQIAN_OUTSIDE', label: '宿迁市内、沭阳县外' }
    if (isJiangsu(end)) return { code: 'JIANGSU_OUTSIDE', label: '江苏省内、宿迁市外' }
    return { code: 'OUTSIDE_JIANGSU', label: '江苏省外' }
  }

  function allowanceForScope(scopeCode) {
    switch (scopeCode) {
      case 'LOCAL_STATION': return { mealDaily: 0, cityTransportDaily: 0 }
      case 'COUNTY_OUTSIDE': return { mealDaily: 30, cityTransportDaily: 40 }
      case 'SUQIAN_OUTSIDE': return { mealDaily: 70, cityTransportDaily: 80 }
      case 'JIANGSU_OUTSIDE': return { mealDaily: 100, cityTransportDaily: 80 }
      case 'OUTSIDE_JIANGSU': return { mealDaily: 100, cityTransportDaily: 80 }
      default: return { mealDaily: 0, cityTransportDaily: 0 }
    }
  }

  function monthFromDate(value) {
    const d = parseDate(value)
    return d ? d.getUTCMonth() + 1 : 0
  }

  function hotelRate(place, dateValue) {
    const text = clean(place)
    const month = monthFromDate(dateValue)
    if (!text) return null

    if (isShuyang(text)) return null
    const explicitOutside = hasExplicitOutsideJiangsuPrefix(text)
    for (const city of CITY_HOTEL) {
      if (city.aliases.some((name) => containsPlaceName(text, name))) {
        const peak = Array.isArray(city.months) && city.months.includes(month)
        return { daily: peak ? city.peak : city.normal, normal: city.normal, peak, source: city.aliases[0] }
      }
    }
    if (!explicitOutside) {
      if (JIANGSU_380.some((name) => containsPlaceName(text, name))) return { daily: 380, normal: 380, peak: false, source: '江苏一类地区' }
      if (JIANGSU_360.some((name) => containsPlaceName(text, name))) return { daily: 360, normal: 360, peak: false, source: '江苏二类地区' }
    }

    for (const [aliases, rate] of PROVINCE_HOTEL) {
      if (aliases.some((name) => containsPlaceName(text, name))) return { daily: rate, normal: rate, peak: false, source: aliases[0] }
    }
    return null
  }

  function calculate(input) {
    const days = travelDays(input.startDate, input.endDate)
    const scope = classifyScope(input.startPlace, input.endPlace)
    const allowance = allowanceForScope(scope.code)
    const hotelNights = Number.isFinite(Number(input.hotelNights))
      ? Math.max(0, Number(input.hotelNights))
      : defaultHotelNights(input.startDate, input.endDate)
    const hotel = hotelRate(input.endPlace, input.startDate)
    const hotelActual = Math.max(0, Number(input.hotelActual || 0))
    const hotelLimit = hotel ? hotel.daily * hotelNights : null
    const hotelExcess = hotelLimit === null ? null : Math.max(0, hotelActual - hotelLimit)
    const mealDaily = input.officialReception ? 0 : allowance.mealDaily
    const cityTransportDaily = input.unitVehicleProvided ? 0 : allowance.cityTransportDaily
    // 出差人数（整单一个）。只有伙食补助和市内交通补助按人头算；
    // 住宿费、城市间交通费、票据费等实报实销，不乘人数。没传按 1 人。
    const travelerCount = Math.max(1, Math.round(Number(input.travelerCount) || 1))

    return {
      days,
      scope,
      hotelNights,
      travelerCount,
      mealDaily,
      mealTotal: mealDaily * days * travelerCount,
      cityTransportDaily,
      // 学校填报默认仅补往返：同日 1 天、跨日 2 天。公务出差可手填全程金额，days 仍保留实际天数。
      cityTransportTotal: cityTransportDaily * Math.min(days, 2) * travelerCount,
      hotelDailyLimit: hotel ? hotel.daily : null,
      hotelLimit,
      hotelActual,
      hotelExcess,
      hotelOverLimit: hotelExcess !== null && hotelExcess > 0,
      hotelPeak: Boolean(hotel && hotel.peak),
      hotelSource: hotel ? hotel.source : '',
      policyVersion: '沭财字〔2016〕44号'
    }
  }

  return {
    SHUYANG_TOWNS,
    classifyScope,
    travelDays,
    defaultHotelNights,
    hotelRate,
    calculate
  }
})
