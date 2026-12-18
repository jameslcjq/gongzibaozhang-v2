import { describe, expect, it } from 'vitest'
import { buildPayrollInstanceSummary, resolvePayrollInstanceId } from '../../src/shared/payrollInstance'

/**
 * 两个实例的业务目录结构。路径是**写死的**，与 `AGENTS.md` 的「Project paths」逐条对应。
 *
 * 这里原先测的是「D 盘不可用就退到 C 盘或家目录」的盘符兜底。那套机制已经删除：
 * 它会把数据劈成两份——D 盘临时不可用时在 C 盘新建空库，用户录了一天数据，
 * D 盘回来后启动又切回旧库，那天的数据从此看不见，而且两边都「正常」。
 * 部署前本来就会人工确认 D 盘，兜底换来的是一个安静的数据分叉。
 *
 * 现在改成守结构：路径一旦被无意改动（比如「顺手统一」成别的形态），这里会红。
 */

const SEP = '\\'
const build = (id: 'main' | 'copy2') => buildPayrollInstanceSummary({ id, isDevelopment: false })

describe('实例1 的固定目录', () => {
  const summary = build('main')

  it('业务根与四个业务目录与 AGENTS.md 一致', () => {
    expect(summary.businessRoot).toBe('D:\\laojiu\\gzbz')
    expect(summary.dataRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata')
    expect(summary.installRoot).toBe('D:\\laojiu\\gzbz\\gongzibaozhang')
    expect(summary.businessImportRoot).toBe('D:\\laojiu\\gzbz\\数据导入')
    expect(summary.salaryOutputRoot).toBe('D:\\laojiu\\gzbz\\工资数据')
    expect(summary.dataOutputRoot).toBe('D:\\laojiu\\gzbz\\数据输出')
    expect(summary.archiveOriginalsRoot).toBe('D:\\laojiu\\gzbz\\工资档案原件')
    expect(summary.archiveImportFolder).toBe('D:\\laojiu\\gzbz\\数据导入')
    expect(summary.legacyArchiveImportFolder).toBe('D:\\laojiu\\gzbz\\工资档案待导入')
  })

  it('旧输出位置留作只读回退，仍在 gzbzdata 下', () => {
    expect(summary.legacySalaryOutputRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata\\工资数据')
  })
})

describe('实例2 的固定目录', () => {
  const summary = build('copy2')

  it('只差一个「2」，结构与实例1 完全对称', () => {
    expect(summary.businessRoot).toBe('D:\\laojiu\\gzbz2')
    expect(summary.dataRoot).toBe('D:\\laojiu\\gzbz2\\gzbzdata')
    expect(summary.businessImportRoot).toBe('D:\\laojiu\\gzbz2\\数据导入2')
    expect(summary.salaryOutputRoot).toBe('D:\\laojiu\\gzbz2\\工资数据2')
    expect(summary.dataOutputRoot).toBe('D:\\laojiu\\gzbz2\\数据输出2')
    expect(summary.archiveOriginalsRoot).toBe('D:\\laojiu\\gzbz2\\工资档案原件2')
    expect(summary.archiveImportFolder).toBe('D:\\laojiu\\gzbz2\\数据导入2')
    expect(summary.legacyArchiveImportFolder).toBe('D:\\laojiu\\gzbz2\\工资档案待导入2')
  })

  it('程序装在业务根的子目录，不是业务根本身', () => {
    // 实例2 早期误装在业务根，程序文件和数据目录混在一层，卸载脚本的
    // 「只删程序、保留数据」白名单漏项就连数据一起递归删掉，已经栽过一次。
    expect(summary.installRoot).toBe('D:\\laojiu\\gzbz2\\gongzibaozhang2')
    expect(summary.installRoot).not.toBe(summary.businessRoot)
  })

  it('四个业务目录都在业务根下、与程序目录同级', () => {
    for (const path of [
      summary.dataRoot,
      summary.businessImportRoot,
      summary.salaryOutputRoot,
      summary.dataOutputRoot,
      summary.archiveOriginalsRoot
    ]) {
      expect(path.startsWith(summary.businessRoot + SEP)).toBe(true)
      expect(path.startsWith(summary.installRoot + SEP)).toBe(false)
    }
  })
})

describe('实例识别', () => {
  it('按可执行文件路径认实例，认不出时归实例1', () => {
    expect(resolvePayrollInstanceId({ execPath: 'D:\\laojiu\\gzbz2\\gongzibaozhang2\\x.exe' })).toBe('copy2')
    expect(resolvePayrollInstanceId({ execPath: 'D:\\laojiu\\gzbz\\gongzibaozhang\\x.exe' })).toBe('main')
    expect(resolvePayrollInstanceId({})).toBe('main')
  })
})
