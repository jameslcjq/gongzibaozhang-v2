import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ stdout: '[]', fail: false, calls: [] as Array<{ file: string; args: string[]; options: Record<string, unknown> }> }))
vi.mock('node:child_process', () => ({
  execFile: (file: string, args: string[], options: Record<string, unknown>, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    state.calls.push({ file, args, options })
    queueMicrotask(() => callback(state.fail ? new Error('虚构系统字体读取失败') : null, state.stdout, ''))
  }
}))

beforeEach(() => { vi.resetModules(); state.calls.length = 0; state.stdout = '[]'; state.fail = false })
afterEach(() => { vi.unstubAllGlobals() })

describe('R-PRINT-20261017-01 实际本机中文字体', () => {
  it('Windows只运行静态脚本，按物理字体族名及CMAP检查中文，不插入用户字体到命令', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    state.stdout = JSON.stringify([{ family: 'Fictional CJK', displayName: '虚构宋体' }, { family: 'Fictional CJK', displayName: '虚构宋体' }])
    const { listSystemPrintFonts } = await import('../../src/main/services/systemPrintFonts')
    expect(await listSystemPrintFonts()).toEqual([{ family: 'Fictional CJK', displayName: '虚构宋体' }])
    const command = state.calls[0]
    expect(command.file).toBe('powershell.exe')
    expect(command.args).toContain('-EncodedCommand')
    expect(command.options.windowsHide).toBe(true)
    const script = Buffer.from(command.args.at(-1)!, 'base64').toString('utf16le')
    expect(script).toContain('TryGetGlyphTypeface')
    expect(script).toContain('CharacterToGlyphMap')
    expect(script).toContain('Win32FamilyNames')
    expect(script).not.toContain('Fictional CJK')
  })

  it('字体被移除后输出验证明确失败，缓存不会伪装成已安装，空模板默认不查询系统', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const { listSystemPrintFonts, assertSystemPrintFontAvailable } = await import('../../src/main/services/systemPrintFonts')
    await assertSystemPrintFontAvailable('')
    expect(state.calls).toHaveLength(0)
    state.stdout = JSON.stringify([{ family: 'Fictional CJK', displayName: '虚构宋体' }])
    await listSystemPrintFonts()
    await assertSystemPrintFontAvailable('Fictional CJK')
    state.stdout = '[]'
    await expect(assertSystemPrintFontAvailable('Fictional CJK')).rejects.toThrow('未安装或不支持常用中文')
  })

  it('并发检查多张报表共享一次系统读取，系统错误和损坏结果都不能降级为空列表', async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    const { assertSystemPrintFontAvailable, listSystemPrintFonts } = await import('../../src/main/services/systemPrintFonts')
    state.stdout = JSON.stringify([{ family: 'Font A', displayName: '虚构甲' }, { family: 'Font B', displayName: '虚构乙' }])
    await Promise.all([assertSystemPrintFontAvailable('Font A'), assertSystemPrintFontAvailable('Font B')])
    expect(state.calls).toHaveLength(1)
    state.fail = true
    await expect(listSystemPrintFonts(true)).rejects.toThrow('读取本机中文字体失败')
    state.fail = false; state.stdout = '{broken'
    await expect(listSystemPrintFonts(true)).rejects.toThrow('格式无效')
  })

  it('Linux按实际fontconfig中文覆盖枚举并去重，不使用字体名称猜测中文', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    state.stdout = 'Fictional CJK,虚构中文\nFictional CJK,虚构中文\nAnother CJK\n'
    const { listSystemPrintFonts } = await import('../../src/main/services/systemPrintFonts')
    const result = await listSystemPrintFonts()
    expect(state.calls[0].file).toBe('fc-list')
    expect(state.calls[0].args).toContain(':lang=zh')
    expect(result).toHaveLength(2)
    expect(result).toContainEqual({ family: 'Fictional CJK', displayName: '虚构中文' })
  })
})
