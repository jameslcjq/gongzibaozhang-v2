import { assertDevelopmentExternalAction } from '../../config/developmentIsolation'
/**
 * 工资表 Excel 打印 · PowerShell 运行时与打印机助手。
 *
 * 从 printSalaryViaExcel.ts 抽出的通用件：进程启动、错误清洗、字符串转义、
 * 打印机切换/还原。与具体脚本内容无关，三个脚本构建器共用。
 */

import { spawn } from 'node:child_process'

/** PowerShell 字符串字面量转义（单引号内只需把单引号翻倍）。 */
export function psString(value: string): string {
  return `'${String(value ?? '').replace(/'/g, "''")}'`
}

const DEFAULT_POWERSHELL_TIMEOUT_MS = 60_000

export async function runPowerShellScript(
  script: string,
  errorPrefix: string,
  timeoutMs = DEFAULT_POWERSHELL_TIMEOUT_MS
): Promise<string> {
  assertDevelopmentExternalAction('Excel / PowerShell 自动化（工作簿可能包含外部链接）')
  const encoded = Buffer.from(buildPowerShellPreamble() + script, 'utf16le').toString('base64')
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-OutputFormat', 'Text', '-EncodedCommand', encoded],
      { windowsHide: true }
    )
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          if (settled) return
          settled = true
          if (child.pid) {
            try {
              spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
            } catch {}
          }
          try {
            child.kill()
          } catch {}
          reject(
            new Error(
              `${errorPrefix}：等待 Excel 处理超时（可能该工资表正被桌面 Excel 打开或弹出了提示框，请关闭 Excel 中的该文件后重试）`
            )
          )
        }, timeoutMs)
      : undefined
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(new Error(`无法启动 PowerShell：${error.message}`))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (code === 0) {
        resolve(stdout)
        return
      }
      const message = cleanPowerShellError(stderr) || `PowerShell 退出码 ${code}`
      reject(new Error(`${errorPrefix}：${message}`))
    })
  })
}

function buildPowerShellPreamble(): string {
  return `
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
`
}

export function buildExcelPrinterHelpersScript(): string {
  return `
$DefaultPrinterToRestore = $null
# 工资表每页可用的内容高度（mm）。改这个数就改每页装多少行。
$SalaryPageContentMm = 130.0

function Get-CurrentDefaultPrinterName {
  try {
    $printer = Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop |
      Where-Object { $_.Default } |
      Select-Object -First 1
    if ($printer) { return [string]$printer.Name }
  } catch {}
  return ''
}

function Find-PrinterByName {
  param([string]$Name)
  if ([string]::IsNullOrWhiteSpace($Name)) { return $null }
  try {
    return Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop |
      Where-Object { $_.Name -eq $Name } |
      Select-Object -First 1
  } catch {
    return $null
  }
}

function Select-ExcelDefaultPrinter {
  param([string]$Name)
  if ([string]::IsNullOrWhiteSpace($Name)) { return '' }
  $printer = Find-PrinterByName $Name
  if ($null -eq $printer) { throw "未找到报表打印机：$Name" }

  $previous = Get-CurrentDefaultPrinterName
  $script:DefaultPrinterToRestore = $previous
  try {
    $network = New-Object -ComObject WScript.Network
    $network.SetDefaultPrinter($Name)
  } catch {
    throw "Excel 无法切换到软件选择的报表打印机「$Name」：$($_.Exception.Message)"
  }

  # 改默认打印机后，WMI（Win32_Printer.Default）不是立刻刷新的，机器慢的时候
  # 300ms 死等会读到旧值，报"切换失败"，再点一次却又好了。改成轮询到超时。
  $current = ''
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Milliseconds 200
    $current = Get-CurrentDefaultPrinterName
    if ($current -eq $Name) { break }
  }
  if ($current -ne $Name) {
    throw "Excel 无法切换到软件选择的报表打印机「$Name」，当前默认打印机是「$current」。若反复出现，请到「设置 → 蓝牙和其他设备 → 打印机和扫描仪」关闭「让 Windows 管理默认打印机」。"
  }

  return $previous
}

function Restore-ExcelDefaultPrinter {
  param([string]$Name)
  if ([string]::IsNullOrWhiteSpace($Name)) { return }
  try {
    $network = New-Object -ComObject WScript.Network
    $network.SetDefaultPrinter($Name)
  } catch {}
}

function Assert-ExcelActivePrinter {
  param($Excel, [string]$Name)
  if ([string]::IsNullOrWhiteSpace($Name) -or $null -eq $Excel) { return }
  $active = ''
  try { $active = [string]$Excel.ActivePrinter } catch {}
  if ([string]::IsNullOrWhiteSpace($active)) { return }
  if (-not $active.StartsWith($Name, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Excel 当前打印机不是软件选择的报表打印机「$Name」，当前为「$active」"
  }
}
`
}

export function cleanPowerShellError(stderr: string): string {
  const trimmed = stderr.trim()
  if (!trimmed) return ''
  if (!trimmed.startsWith('#< CLIXML')) return trimmed

  const errorParts = Array.from(trimmed.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g))
    .map((match) => decodePowerShellXmlText(match[1]))
    .join('')
  const lines = errorParts
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !line.includes('_x000D__x000A_'))
    .filter((line) => !line.startsWith('+ '))
    .filter((line) => !line.startsWith('CategoryInfo'))
    .filter((line) => !line.startsWith('FullyQualifiedErrorId'))
  return lines.slice(-3).join('\n') || trimmed
}

function decodePowerShellXmlText(value: string): string {
  return value
    .replace(/_x000D__x000A_/g, '\n')
    .replace(/_x000D_/g, '\r')
    .replace(/_x000A_/g, '\n')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}
