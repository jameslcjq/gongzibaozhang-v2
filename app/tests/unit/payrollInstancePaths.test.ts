import { describe, expect, it } from 'vitest'
import { buildPayrollInstanceSummary, resolvePayrollInstanceId } from '../../src/shared/payrollInstance'

describe('payroll instance paths', () => {
  it('uses the three production directories under D:\\laojiu\\gzbz for the main instance', () => {
    const instance = buildPayrollInstanceSummary({ id: 'main', isDevelopment: false })

    expect(instance.installRoot).toBe('D:\\laojiu\\gzbz\\gongzibaozhang')
    expect(instance.dataRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata')
    expect(instance.businessImportRoot).toBe('D:\\laojiu\\gzbz\\数据导入')
    expect(instance.importFolder).toBe('D:\\laojiu\\gzbz\\数据导入')
    // 工资数据/数据输出提升为顶层目录；旧 gzbzdata\工资数据 保留为只读回退。
    expect(instance.salaryOutputRoot).toBe('D:\\laojiu\\gzbz\\工资数据')
    expect(instance.dataOutputRoot).toBe('D:\\laojiu\\gzbz\\数据输出')
    expect(instance.legacySalaryOutputRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata\\工资数据')
  })

  it('uses the same fixed paths in development', () => {
    const instance = buildPayrollInstanceSummary({ id: 'main', isDevelopment: true })

    expect(instance.installRoot).toBe('D:\\laojiu\\gzbz\\gongzibaozhang')
    expect(instance.dataRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata')
    expect(instance.businessImportRoot).toBe('D:\\laojiu\\gzbz\\数据导入')
    expect(instance.importFolder).toBe('D:\\laojiu\\gzbz\\数据导入')
  })

  it('ignores path override environment variables', () => {
    const instance = buildPayrollInstanceSummary({
      id: 'main',
      isDevelopment: false,
      env: {
        PAYROLL_DATA_ROOT: 'E:\\elsewhere',
        PAYROLL_INSTALL_ROOT: 'E:\\program',
        PAYROLL_IMPORT_ROOT: 'E:\\import',
        PAYROLL_DATA_IMPORT_ROOT: 'E:\\data-import',
        PAYROLL_OUTPUT_ROOT: 'E:\\output',
        PAYROLL_TEMP_ROOT: 'E:\\temp',
        PAYROLL_EXCHANGE_ROOT: 'E:\\exchange',
        PAYROLL_USER_DATA_ROOT: 'E:\\userData',
      },
    })

    expect(instance.installRoot).toBe('D:\\laojiu\\gzbz\\gongzibaozhang')
    expect(instance.dataRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata')
    expect(instance.businessImportRoot).toBe('D:\\laojiu\\gzbz\\数据导入')
    expect(instance.importFolder).toBe('D:\\laojiu\\gzbz\\数据导入')
    expect(instance.salaryOutputRoot).toBe('D:\\laojiu\\gzbz\\工资数据')
    expect(instance.dataOutputRoot).toBe('D:\\laojiu\\gzbz\\数据输出')
    expect(instance.legacySalaryOutputRoot).toBe('D:\\laojiu\\gzbz\\gzbzdata\\工资数据')
  })

  it('keeps copy2 under its own gzbz2 root', () => {
    const instance = buildPayrollInstanceSummary({ id: 'copy2', isDevelopment: false })

    // 与实例1 对称：程序装在业务根下的子目录，数据目录与它同级、在上一级目录里。
    // 2.5.15 及以前误装在业务根本身，卸载白名单漏项就会连数据一起递归删掉。
    expect(instance.installRoot).toBe('D:\\laojiu\\gzbz2\\gongzibaozhang2')
    expect(instance.dataRoot).toBe('D:\\laojiu\\gzbz2\\gzbzdata')
    expect(instance.businessImportRoot).toBe('D:\\laojiu\\gzbz2\\数据导入2')
    expect(instance.importFolder).toBe('D:\\laojiu\\gzbz2\\数据导入2')
    expect(instance.salaryOutputRoot).toBe('D:\\laojiu\\gzbz2\\工资数据2')
    expect(instance.dataOutputRoot).toBe('D:\\laojiu\\gzbz2\\数据输出2')
    expect(instance.legacySalaryOutputRoot).toBe('D:\\laojiu\\gzbz2\\gzbzdata\\工资数据')
  })

  it('does not let environment variables or arguments switch instances', () => {
    expect(resolvePayrollInstanceId({
      env: { PAYROLL_INSTANCE: 'copy2', PAYROLL_PROFILE: 'secondary' },
      argv: ['--payroll-instance', 'copy2'],
      execPath: 'D:\\laojiu\\gzbz\\gongzibaozhang\\老九工资报账系统.exe',
      appName: '老九工资报账系统',
    })).toBe('main')
  })

  it('detects copy2 only from the fixed installation path or app name', () => {
    // 新装法：程序在 gzbz2\gongzibaozhang2 子目录下，仍必须判定为实例2，
    // 否则会连到实例1 的数据库。
    expect(resolvePayrollInstanceId({
      execPath: 'D:\\laojiu\\gzbz2\\gongzibaozhang2\\老九工资报账系统2.exe',
      appName: '老九工资报账系统2',
    })).toBe('copy2')
    // 旧装法（2.5.15 及以前直接装在业务根）也要继续认，升级过渡期两种都可能存在。
    expect(resolvePayrollInstanceId({
      execPath: 'D:\\laojiu\\gzbz2\\老九工资报账系统2.exe',
      appName: '老九工资报账系统2',
    })).toBe('copy2')
  })

  it('still recognizes the older copy2 installation path', () => {
    expect(resolvePayrollInstanceId({
      execPath: 'D:\\laojiu\\gzbz\\gongzibaozhang\\实例2\\老九工资报账系统2.exe',
      appName: '老九工资报账系统2',
    })).toBe('copy2')
  })
})
