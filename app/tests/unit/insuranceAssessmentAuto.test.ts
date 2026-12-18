import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'
import { expect, it } from 'vitest'
import { parseAssessmentFiles } from '../../src/main/services/insuranceAssessmentRules'
import type { AssessmentInput } from '../../src/shared/insuranceAssessment'

type Fixture = {
  unitName: string; unitCode: string
  regular: { idCard: string; name: string }
  temporary: { idCard: string; name: string }
  headers: string[]; rows: Array<Array<string | number>>
}
const fixture: Fixture = JSON.parse(readFileSync(new URL('../../../tests/fixtures/insurance-assessment/auto.json', import.meta.url), 'utf8'))
type Context = NonNullable<Parameters<typeof parseAssessmentFiles>[4]>
function sample(path = 'unrelated.xlsx') {
  const input: AssessmentInput = {
    mode: 'auto', files: [{ path }], batchCode: '', excludedIds: [], action: 'normal', historyMonths: [], priorHandlingVerified: false
  }
  const context: Context = {
    hasTemporaryStaff: true, largeMedicalMonthlyRate: 7,
    regularPeople: [{ ...fixture.regular }],
    temporaryPeople: [{ ...fixture.temporary, coverage: { pension: true, medical: true, unemployment: true } }]
  }
  return { input, context, rows: fixture.rows.map(row => [...row]) }
}
function parse(input: AssessmentInput, context: Context, rows: Fixture['rows']) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([fixture.headers, ...rows]), '明细')
  const bytes = new Map([[input.files[0].path, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer]])
  return parseAssessmentFiles(input, bytes, fixture.unitName, fixture.unitCode, context)
}

it('R-GZ-20261017-WF: auto classifies mixed people and kinds by content and roster', () => {
  const { input, context, rows } = sample()
  const result = parse(input, context, rows)
  expect(result.blockers).toEqual([])
  expect(result.people).toHaveLength(2)
  expect(result.people.find(person => person.idCard === fixture.regular.idCard)).toMatchObject({
    employment: 'established', values: { 养老保险缴费: 100, 职业年金缴费: 5, 医疗保险: 17, 失业保险: 5 }
  })
  expect(result.people.find(person => person.idCard === fixture.temporary.idCard)).toMatchObject({
    employment: 'temporary', values: { 养老保险缴费: 90, 医疗保险: 15, 失业保险: 3 }
  })
})
it('R-GZ-20261017-WF: filename and legacy manual hints cannot override auto content', () => {
  const base = sample(), misleading = sample('机关养老_全部正式人员.xlsx')
  misleading.input.employment = 'established'
  misleading.input.files[0].kind = 'annuity'
  misleading.input.files[0].medicalMode = 'included'
  const expected = parse(base.input, base.context, base.rows)
  const actual = parse(misleading.input, misleading.context, misleading.rows)
  expect(actual.blockers).toEqual([])
  expect(actual.people).toEqual(expected.people)
})
it.each(['', '养老保险', '基本医疗保险及失业保险'])('R-GZ-20261017-WF: ambiguous kind %j blocks instead of using a manual hint', kind => {
  const { input, context, rows } = sample('机关事业养老.xlsx')
  input.files[0].kind = 'pension-established'
  rows[0][6] = kind
  expect(parse(input, context, rows).blockers.length).toBeGreaterThan(0)
})
it('R-GZ-20261017-WF: missing medical inclusion evidence blocks despite a manual selection', () => {
  const { input, context, rows } = sample()
  input.files[0].medicalMode = 'excluded'
  rows[2][7] = ''
  expect(parse(input, context, rows).blockers.length).toBeGreaterThan(0)
})
it('R-GZ-20261017-WF: unknown identity and overlapping rosters are blocked', () => {
  const unknown = sample()
  unknown.context.regularPeople = []
  expect(parse(unknown.input, unknown.context, unknown.rows).blockers.length).toBeGreaterThan(0)
  const overlap = sample()
  overlap.context.regularPeople.push({ ...fixture.temporary })
  expect(parse(overlap.input, overlap.context, overlap.rows).blockers.length).toBeGreaterThan(0)
})
it('R-GZ-20261017-WF: temporary classification requires enabled roster and confirmed coverage', () => {
  const disabled = sample()
  disabled.context.hasTemporaryStaff = false
  expect(parse(disabled.input, disabled.context, disabled.rows).blockers.length).toBeGreaterThan(0)
  const unknown = sample()
  unknown.context.temporaryPeople[0].coverage.medical = null
  expect(parse(unknown.input, unknown.context, unknown.rows).blockers.length).toBeGreaterThan(0)
  const conflicting = sample()
  conflicting.context.temporaryPeople[0].coverage.pension = false
  expect(parse(conflicting.input, conflicting.context, conflicting.rows).blockers.length).toBeGreaterThan(0)
})
it('R-GZ-20261017-WF: included medical is not increased by the configured supplement', () => {
  const { input, context, rows } = sample()
  rows[2][7] = '已包含'; rows[5][7] = '已包含'
  const result = parse(input, context, rows)
  expect(result.blockers).toEqual([])
  expect(result.people.find(person => person.idCard === fixture.regular.idCard)?.values['医疗保险']).toBe(10)
  expect(result.people.find(person => person.idCard === fixture.temporary.idCard)?.values['医疗保险']).toBe(8)
})

it('R-GZ-20261017-WF: explicitly uninsured temporary medical stays zero without a supplement', () => {
  const { input, context, rows } = sample()
  context.temporaryPeople[0].coverage.medical = false
  rows[5][2] = 0
  const result = parse(input, context, rows)
  expect(result.blockers).toEqual([])
  expect(result.people.find(person => person.idCard === fixture.temporary.idCard)?.values['医疗保险']).toBe(0)
})
