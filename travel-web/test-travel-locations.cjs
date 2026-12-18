const assert = require('node:assert/strict')
const locations = require('./public/travel-locations.js')

let matches = locations.search('桑墟')
assert.ok(matches.length > 0)
assert.match(matches[0].label, /沭阳县\s+桑墟镇/)

matches = locations.search('南京鼓楼')
assert.ok(matches.some((item) => item.label.includes('南京市 鼓楼区')))

matches = locations.search('青岛')
assert.ok(matches.some((item) => item.label.includes('山东省 青岛市')))

matches = locations.search('泗阳')
assert.ok(matches.some((item) => item.label.includes('宿迁市 泗阳县')))

console.log('travel location suggestion tests passed')
