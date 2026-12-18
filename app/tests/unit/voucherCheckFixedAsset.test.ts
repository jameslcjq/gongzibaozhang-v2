import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { buildVoucherCheckScript } from '../../src/renderer/src/integration/voucherCheckScript'

// Execute the generated JavaScript, including its serialized business input. Extract only
// the accounting calculation so the regression never needs a portal, network or DOM.
function generatedAssetCheck(reimbursementDate: string, debit = 0) {
  const script = buildVoucherCheckScript({ accountingCheckData: { assetCandidates: [{
    id: 1, batchNo: 'TEST-202601', reimbursementDate, invoiceNo: 'TEST-ASSET-1',
    payeeName: '测试收款人', payeeAccount: 'TEST-ACCOUNT', amount: 120,
    summary: '测试设备', reimbursementSubject: '办公设备购置', deptEcoClass: '31002'
  }] } })
  const ast = ts.createSourceFile('generated-voucher-check.js', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const names = new Set([
    'normalizeCode', 'amount', 'formatMoney', 'parseMonthValue', 'accountingCheckData',
    'arrayValue', 'rowAmount', 'assetPeriod', 'assetLabel', 'startsWithAnyCode', 'checkFixedAssetLedger'
  ])
  const declarations: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text)) {
      declarations.push(node.getText(ast))
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
      ['OPTIONS', 'FIXED_ASSET_PREFIXES'].includes(node.name.text)) {
      declarations.push(`const ${node.getText(ast)};`)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  expect(declarations).toHaveLength(names.size + 2)
  const check = new Function(`${declarations.join('\n')}\nreturn checkFixedAssetLedger;`)()
  return check([1, 2, 3, 4, 5, 6, 7, 8, 9], [{ results: [{
    issues: [], voucher: { details: [{ subjectCode: '160101', debit }] }
  }] }])
}

describe('voucher check fixed asset ledger verification', () => {
  const script = buildVoucherCheckScript()

  it('账务检查含年累计固定资产入账核验', () => {
    expect(script).toContain('固定资产入账核验')
    expect(script).toContain('checkFixedAssetLedger')
    expect(script).toContain('fixedAssetSummary')
    expect(script).toContain('SCRIPT_VERSION = \'20260716-fixed-asset-ledger-verify-v14\'')
  })

  it('模糊支付匹配跟踪已退役，退票提醒保留', () => {
    expect(script).not.toContain('办公设备购置固定资产跟踪')
    expect(script).not.toContain('办公设备购置支付跟踪')
    expect(script).not.toContain('noticeMatchesAsset')
    expect(script).not.toContain('paymentNoticesForAsset')
    expect(script).toContain('付款失败/退票处理')
  })

  it('核验只查缺口：凭证借方累计不小于资产发票累计即通过', () => {
    const gapIndex = script.indexOf('const gap = assetTotal - voucherTotal')
    const passIndex = script.indexOf('if (gap <= 0.01)')
    expect(gapIndex).toBeGreaterThan(0)
    expect(passIndex).toBeGreaterThan(gapIndex)
  })

  it.each(['2026-01-15', '2026/01/15', '2026年1月15日', '1月', '1'])(
    'R-GZ-20261017-10: generated script includes closed-month assets dated %s and reports their gap', (date) => {
      const result = generatedAssetCheck(date)
      expect(result.summary).toMatchObject({ status: 'not-found', assetCount: 1, assetTotal: 120, voucherTotal: 0 })
      expect(result.issue).toMatchObject({ period: 9, rule: '固定资产入账核验' })
      expect(result.issue.message).toContain('差额 120.00 元')
    }
  )

  it('R-GZ-20261017-10: current-month assets stay excluded and covered assets do not report a gap', () => {
    expect(generatedAssetCheck('2026-10-01').summary).toMatchObject({ status: 'none', assetCount: 0 })
    for (const debit of [120, 180]) {
      const result = generatedAssetCheck('2026-01-15', debit)
      expect(result.summary).toMatchObject({ status: 'verified', assetCount: 1, assetTotal: 120, voucherTotal: debit })
      expect(result.issue).toBeNull()
    }
  })
})
