;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  root.TravelLocations = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const items = []

  function add(label, aliases = []) {
    items.push({ label, aliases: [label, ...aliases].filter(Boolean) })
  }

  const shuyangTowns = [
    '沭城街道', '梦溪街道', '南湖街道', '十字街道', '章集街道', '七雄街道',
    '陇集镇', '高墟镇', '耿圩镇', '韩山镇', '胡集镇', '华冲镇', '李恒镇', '刘集镇',
    '龙庙镇', '马厂镇', '庙头镇', '钱集镇', '青伊湖镇', '桑墟镇', '塘沟镇', '潼阳镇',
    '吴集镇', '贤官镇', '新河镇', '颜集镇', '悦来镇', '扎下镇', '周集乡', '汤涧镇',
    '西圩乡', '张圩乡', '东小店乡'
  ]
  for (const town of shuyangTowns) {
    const shortName = town.replace(/(街道|镇|乡)$/u, '')
    add(`江苏省 宿迁市 沭阳县 ${town}`, [shortName, `沭阳${shortName}`, town])
  }

  add('江苏省 宿迁市 沭阳县', ['沭阳', '沭阳县'])
  add('江苏省 宿迁市 宿城区', ['宿城', '宿城区'])
  add('江苏省 宿迁市 宿豫区', ['宿豫', '宿豫区'])
  add('江苏省 宿迁市 泗阳县', ['泗阳', '泗阳县'])
  add('江苏省 宿迁市 泗洪县', ['泗洪', '泗洪县'])
  add('江苏省 宿迁市', ['宿迁', '宿迁市'])

  const jiangsuCities = ['南京', '苏州', '无锡', '常州', '镇江', '徐州', '淮安', '盐城', '连云港', '宿迁', '扬州', '泰州', '南通']
  for (const city of jiangsuCities) add(`江苏省 ${city}市`, [city, `${city}市`])

  // 常见同名区县，优先给出带城市的完整选项，避免只填“鼓楼区”造成歧义。
  ;[
    ['南京', '鼓楼区'], ['南京', '玄武区'], ['南京', '秦淮区'], ['南京', '建邺区'], ['南京', '江宁区'],
    ['南京', '浦口区'], ['南京', '栖霞区'], ['南京', '雨花台区'], ['南京', '六合区'],
    ['徐州', '鼓楼区'], ['徐州', '云龙区'], ['徐州', '泉山区'],
    ['苏州', '姑苏区'], ['苏州', '吴中区'], ['苏州', '相城区'], ['苏州', '吴江区'],
    ['无锡', '梁溪区'], ['无锡', '锡山区'], ['无锡', '惠山区'], ['无锡', '滨湖区'],
    ['常州', '天宁区'], ['常州', '钟楼区'], ['常州', '新北区'], ['常州', '武进区'],
    ['淮安', '清江浦区'], ['淮安', '淮安区'], ['淮安', '淮阴区'],
    ['扬州', '广陵区'], ['扬州', '邗江区'], ['泰州', '海陵区'], ['南通', '崇川区']
  ].forEach(([city, district]) => add(`江苏省 ${city}市 ${district}`, [`${city}${district}`, district]))

  const national = [
    ['北京市', ['北京']], ['天津市', ['天津']], ['上海市', ['上海']], ['重庆市', ['重庆']],
    ['河北省 石家庄市', ['河北', '石家庄']], ['山西省 太原市', ['山西', '太原']],
    ['内蒙古自治区 呼和浩特市', ['内蒙古', '呼和浩特']],
    ['辽宁省 沈阳市', ['辽宁', '沈阳']], ['辽宁省 大连市', ['大连']],
    ['吉林省 长春市', ['吉林', '长春']], ['黑龙江省 哈尔滨市', ['黑龙江', '哈尔滨']],
    ['浙江省 杭州市', ['浙江', '杭州']], ['浙江省 宁波市', ['宁波']],
    ['安徽省 合肥市', ['安徽', '合肥']], ['福建省 福州市', ['福建', '福州']], ['福建省 厦门市', ['厦门']],
    ['江西省 南昌市', ['江西', '南昌']], ['山东省 济南市', ['山东', '济南']], ['山东省 青岛市', ['青岛']],
    ['河南省 郑州市', ['河南', '郑州']], ['湖北省 武汉市', ['湖北', '武汉']], ['湖南省 长沙市', ['湖南', '长沙']],
    ['广东省 广州市', ['广东', '广州']], ['广东省 深圳市', ['深圳']],
    ['广西壮族自治区 南宁市', ['广西', '南宁']], ['海南省 海口市', ['海南', '海口']],
    ['四川省 成都市', ['四川', '成都']], ['贵州省 贵阳市', ['贵州', '贵阳']], ['云南省 昆明市', ['云南', '昆明']],
    ['西藏自治区 拉萨市', ['西藏', '拉萨']], ['陕西省 西安市', ['陕西', '西安']], ['甘肃省 兰州市', ['甘肃', '兰州']],
    ['青海省 西宁市', ['青海', '西宁']], ['宁夏回族自治区 银川市', ['宁夏', '银川']],
    ['新疆维吾尔自治区 乌鲁木齐市', ['新疆', '乌鲁木齐']]
  ]
  national.forEach(([label, aliases]) => add(label, aliases))

  function normalize(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[\s·•,，。/\\-]+/g, '')
      .replace(/(壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区|省|市|区|县|街道|镇|乡)/g, '')
      .trim()
  }

  function score(item, query) {
    const q = normalize(query)
    if (!q) return -1
    let best = -1
    for (const alias of item.aliases) {
      const a = normalize(alias)
      if (!a) continue
      if (a === q) best = Math.max(best, 100)
      else if (a.startsWith(q)) best = Math.max(best, 80 - Math.min(20, a.length - q.length))
      else if (a.includes(q)) best = Math.max(best, 60 - Math.min(20, a.indexOf(q)))
      else {
        let pos = -1
        let ok = true
        for (const ch of q) {
          pos = a.indexOf(ch, pos + 1)
          if (pos < 0) { ok = false; break }
        }
        if (ok) best = Math.max(best, 30)
      }
    }
    return best
  }

  function search(query, limit = 8) {
    return items
      .map((item, index) => ({ item, index, score: score(item, query) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, limit)
      .map((entry) => entry.item)
  }

  function attach(input, options = {}) {
    if (!input || input.dataset.locationSuggest === '1') return
    input.dataset.locationSuggest = '1'
    input.setAttribute('autocomplete', 'off')

    const menu = document.createElement('div')
    menu.className = 'location-suggest-menu'
    menu.hidden = true
    document.body.appendChild(menu)

    function position() {
      if (menu.hidden) return
      const rect = input.getBoundingClientRect()
      menu.style.left = `${window.scrollX + rect.left}px`
      menu.style.top = `${window.scrollY + rect.bottom + 4}px`
      menu.style.width = `${Math.max(rect.width, 260)}px`
    }

    // 选中候选后要回填输入框并派发 input 事件通知表单重算，而 input 又正是弹菜单的触发器。
    // 不挡一下的话 close() 刚关上就被自己派发的事件重新打开，表现为选完地点菜单赖着不走。
    let suppressRender = false

    function close() {
      menu.hidden = true
      menu.innerHTML = ''
    }

    function render() {
      if (suppressRender) return
      const value = input.value.trim()
      if (!value) { close(); return }
      const matches = search(value)
      if (!matches.length) { close(); return }
      // 值已经是某个候选的全称，说明已经选过了，再弹出来只会挡住下面的输入框。
      if (matches[0].label === value) { close(); return }
      menu.innerHTML = matches.map((item) => `<button type="button" class="location-suggest-item" data-value="${escapeHtml(item.label)}">${escapeHtml(item.label)}</button>`).join('')
      menu.hidden = false
      position()
    }

    input.addEventListener('input', render)
    input.addEventListener('focus', render)
    input.addEventListener('blur', () => setTimeout(close, 160))
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)

    menu.addEventListener('mousedown', (event) => event.preventDefault())
    menu.addEventListener('click', (event) => {
      const button = event.target.closest('[data-value]')
      if (!button) return
      input.value = button.dataset.value || ''
      close()
      suppressRender = true
      try {
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      } finally {
        suppressRender = false
      }
      options.onSelect?.(input.value)
    })
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  }

  return { items, search, attach, normalize }
})
