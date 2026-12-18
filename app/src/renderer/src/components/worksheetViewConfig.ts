export const nonSortableFields = new Set([
  '身份证号',
  '身份证号码',
  '证件号码',
  '证件号码*',
  '教职工身份证号'
])

export const personnelDrawerTables = new Set([
  '在职工资',
  '退休工资',
  '其他工资'
])

export const plainAllFieldTables = new Set([
  '在职工资',
  '退休工资',
  '其他工资'
])

export const genericPersonTabs = [
  { id: 'basic', label: '基本信息' },
  { id: 'edu', label: '学历职称' },
  { id: 'career', label: '岗位薪酬' },
  { id: 'all', label: '字段详情' }
]

export const allFieldTabs = [{ id: 'all', label: '字段详情' }]
