import { execFile } from 'node:child_process'
import type { SystemPrintFont } from '../../shared/types'
import { normalizePrintFontFamily } from '../../shared/reportPrintSettings'

// 静态脚本，不接收或拼接页面传入的字体、路径或命令。
// WPF 的 TryGetGlyphTypeface 只接受真实物理字体；复合字体不会靠系统回退冒充中文覆盖。
// https://learn.microsoft.com/en-us/dotnet/api/system.windows.media.typeface.trygetglyphtypeface
const WINDOWS_FONT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName PresentationCore
$fontResults = New-Object 'System.Collections.Generic.List[object]'
$requiredCharacters = '工资金额报销凭证五险一金'
foreach ($fontFamily in [System.Windows.Media.Fonts]::SystemFontFamilies) {
  $fontName = [string]$fontFamily.Source
  if ([string]::IsNullOrWhiteSpace($fontName) -or $fontName.StartsWith('@')) { continue }
  $familyAliases = @($fontName) + @($fontFamily.FamilyNames.Values)
  $hasChineseGlyphs = $false
  foreach ($typeface in $fontFamily.GetTypefaces()) {
    $glyphTypeface = $null
    if (-not $typeface.TryGetGlyphTypeface([ref]$glyphTypeface)) { continue }
    $physicalAliases = @($glyphTypeface.Win32FamilyNames.Values) + @($glyphTypeface.FamilyNames.Values)
    $samePhysicalFamily = $false
    foreach ($declaredName in $familyAliases) {
      foreach ($physicalName in $physicalAliases) {
        if ([string]::Equals($declaredName, $physicalName, [StringComparison]::OrdinalIgnoreCase)) { $samePhysicalFamily = $true; break }
      }
      if ($samePhysicalFamily) { break }
    }
    if (-not $samePhysicalFamily) { continue }
    $allCharactersExist = $true
    foreach ($character in $requiredCharacters.ToCharArray()) {
      $codePoint = [int]$character
      if (-not $glyphTypeface.CharacterToGlyphMap.ContainsKey($codePoint) -or $glyphTypeface.CharacterToGlyphMap[$codePoint] -eq 0) { $allCharactersExist = $false; break }
    }
    if ($allCharactersExist) { $hasChineseGlyphs = $true; break }
  }
  if (-not $hasChineseGlyphs) { continue }
  $displayName = $fontName
  foreach ($language in $fontFamily.FamilyNames.Keys) {
    if ($language.IetfLanguageTag -match '^zh') { $displayName = [string]$fontFamily.FamilyNames[$language]; break }
  }
  $fontResults.Add([pscustomobject]@{ family = $fontName; displayName = $displayName })
}
ConvertTo-Json -InputObject @($fontResults.ToArray()) -Compress -Depth 3
`

const FONT_CACHE_TTL_MS = 60_000
let cache: { fonts: SystemPrintFont[]; time: number } | undefined
let inFlight: Promise<SystemPrintFont[]> | undefined

function runFontCommand(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(new Error('读取本机中文字体失败，请检查系统字体服务后点击“刷新字体”重试', { cause: error }))
      } else resolve(stdout)
    })
  })
}

function uniqueFonts(fonts: SystemPrintFont[]): SystemPrintFont[] {
  const unique = new Map<string, SystemPrintFont>()
  for (const font of fonts) {
    const family = normalizePrintFontFamily(font.family)
    const displayName = normalizePrintFontFamily(font.displayName)
    if (!family || !displayName) throw new Error('系统字体列表格式无效')
    const key = family.toLocaleLowerCase('en-US')
    if (!unique.has(key)) unique.set(key, { family, displayName })
  }
  return [...unique.values()].sort((left, right) => left.displayName.localeCompare(right.displayName, 'zh-CN'))
}

async function readInstalledFonts(): Promise<SystemPrintFont[]> {
  if (process.platform === 'win32') {
    const encodedScript = Buffer.from(WINDOWS_FONT_SCRIPT, 'utf16le').toString('base64')
    const output = await runFontCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encodedScript])
    let parsed: unknown
    try { parsed = JSON.parse(output.trim().replace(/^\uFEFF/, '')) } catch (error) {
      throw new Error('系统字体列表格式无效，未使用预设字体列表代替', { cause: error })
    }
    if (!Array.isArray(parsed)) throw new Error('系统字体列表格式无效')
    const fonts: SystemPrintFont[] = parsed.map((font: unknown) => {
      if (!font || typeof font !== 'object' || !('family' in font) || !('displayName' in font) || typeof font.family !== 'string' || typeof font.displayName !== 'string') {
        throw new Error('系统字体列表格式无效')
      }
      return { family: font.family, displayName: font.displayName }
    })
    return uniqueFonts(fonts)
  }
  if (process.platform === 'linux') {
    // fontconfig 的 lang 匹配使用字体字符覆盖，不按字体名称是否含中文猜测。
    const output = await runFontCommand('fc-list', [':lang=zh', '--format=%{family}\n'])
    const fonts = output.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
      const aliases = line.split(',').map((name) => name.trim()).filter(Boolean)
      return { family: aliases[0], displayName: aliases.find((name) => /[\u3400-\u9fff]/u.test(name)) ?? aliases[0] }
    })
    return uniqueFonts(fonts)
  }
  throw new Error('当前系统暂不支持读取本机中文字体列表')
}

/** 查询缓存仅用于下拉列表；输出验证和手动刷新强制重新枚举，避免字体卸载后仍被认为可用。 */
export function listSystemPrintFonts(forceRefresh = false): Promise<SystemPrintFont[]> {
  if (inFlight) return inFlight
  if (!forceRefresh && cache && Date.now() - cache.time < FONT_CACHE_TTL_MS) return Promise.resolve(cache.fonts.map((font) => ({ ...font })))
  const task = readInstalledFonts().then((fonts) => {
    cache = { fonts, time: Date.now() }
    return fonts.map((font) => ({ ...font }))
  })
  inFlight = task
  void task.then(() => { if (inFlight === task) inFlight = undefined }, () => { if (inFlight === task) inFlight = undefined })
  return task
}

export async function assertSystemPrintFontAvailable(fontFamily: string): Promise<void> {
  const family = normalizePrintFontFamily(fontFamily)
  if (!family) return
  const fonts = await listSystemPrintFonts(true)
  if (!fonts.some((font) => font.family.toLocaleLowerCase('en-US') === family.toLocaleLowerCase('en-US'))) {
    throw new Error(`本机未安装或不支持常用中文的字体：${family}。请重新选择字体后打印`)
  }
}
