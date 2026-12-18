import { assertDevelopmentExternalAction, isIsolatedDevelopment, assertNoPathAliases } from '../../config/developmentIsolation'
import { assertDevelopmentFilePath, developmentCheckedPath } from '../../config/developmentIsolation'
import { readExternalWorkbook } from '../readExternalWorkbook'
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, lstatSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as XLSX from 'xlsx'
import { all, getDatabase, refreshAllPersonnelStatuses, run, runWithLastId } from '../../db/connection'
import { getWorksheetLocalColumns, quoteIdentifier } from '../../db/schema'
import { readUnitSettings } from '../unitSettings'
import { getWorksheetByName, tableNameOf } from '../worksheetTable'
import { getDataPath, getUniqueDataOutputPath } from '../../config/paths'
import { readMonthlyPayrollSettings } from '../monthly-payroll/monthlyPayrollSettings'
import {
  applyIntegratedComputedFieldsForUpdate,
  applyIntegratedComputedFieldsToRows
} from '../monthly-payroll/integratedPayrollRules'
import { activeBackpayAdjustmentTotals } from '../monthly-payroll/salaryBackpayAdjustments'
import { resolveCurrentSalaryPeriod } from '../localSalaryCycle'
import { historyUnitKey } from '../historySalary'
import type { PayrollPerson, SalarySummary } from '../monthly-payroll/monthlyPayrollTypes'
import type { SalaryPeriod } from '../../../shared/salaryPeriod'
import { resolvePersonalTaxHousingFund } from '../annualAdjustmentHousingFund'
import { invalidateWorksheetPayrollRuns } from '../monthly-payroll/invalidateWorksheetPayrollRuns'
import type {
  AnnualAdjustmentPreviewInput,
  AnnualAdjustmentSourceRow,
  AnnualIntegratedChangePreview,
  SocialBaseBatchSelection,
  SocialBaseChangeRow,
  SocialBaseManualChange,
  SocialBasePreviewInput,
  UnitSettings,
  WorksheetRecordValue
} from '../../../shared/types'
import { readSocialBaseTargetSnapshot } from '../payrollWriteSnapshot'
import { psString } from './utils'
import { existsForRead } from './annualSources'



export function buildWriteSalaryScript(input: {
  salaryWorkbookPath: string
  outputPath: string
  dataPath: string
}): string {
  const salaryPath = psString(input.salaryWorkbookPath)
  assertDevelopmentFilePath(input.outputPath)
  const outputPath = psString(input.outputPath)
  const dataPath = psString(input.dataPath)
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$SalaryPath = ${salaryPath}
$OutputPath = ${outputPath}
$DataPath = ${dataPath}

function N([object]$v) {
  if ($null -eq $v) { return '' }
  return ([string]$v).Trim()
}
function Norm([string]$s) {
  if ($null -eq $s) { return '' }
  return (($s -replace '\\s+', '') -replace '[（）()]', '').Trim()
}
function CellText($ws, [int]$r, [int]$c) {
  return N $ws.Cells.Item($r, $c).Text
}
function FindHeader($ws) {
  $used = $ws.UsedRange
  $firstRow = [int]$used.Row
  $lastRow = [int]($used.Row + $used.Rows.Count - 1)
  $firstCol = [int]$used.Column
  $lastCol = [int]($used.Column + $used.Columns.Count - 1)
  for ($r = $firstRow; $r -le [math]::Min($lastRow, $firstRow + 30); $r++) {
    $headers = @{}
    for ($c = $firstCol; $c -le $lastCol; $c++) {
      $key = Norm (CellText $ws $r $c)
      if ($key -and -not $headers.ContainsKey($key)) { $headers[$key] = $c }
    }
    if (($headers.ContainsKey((Norm '证件号码')) -or $headers.ContainsKey((Norm '身份证号')) -or $headers.ContainsKey((Norm '身份证'))) -and $headers.ContainsKey((Norm '姓名'))) {
      return @{ Row = $r; Headers = $headers; LastRow = $lastRow; LastCol = $lastCol }
    }
  }
  throw "工资表找不到 姓名/证件号码 表头"
}
function Col($headers, [string[]]$aliases) {
  foreach ($alias in $aliases) {
    $key = Norm $alias
    if ($headers.ContainsKey($key)) { return [int]$headers[$key] }
  }
  return 0
}
function ColNearby($ws, $h, [string[]]$aliases) {
  $c = Col $h.Headers $aliases
  if ($c -gt 0) { return $c }
  for ($r = $h.Row; $r -le [math]::Min($h.LastRow, $h.Row + 2); $r++) {
    for ($col = 1; $col -le $h.LastCol; $col++) {
      $key = Norm (CellText $ws $r $col)
      foreach ($alias in $aliases) {
        if ($key -eq (Norm $alias)) { return [int]$col }
      }
    }
  }
  return 0
}
function FixedPayrollColumn([string]$field) {
  switch ($field) {
    '养老保险缴费' { return 20 }
    '职业年金缴费' { return 21 }
    '医疗保险' { return 22 }
    '失业保险' { return 23 }
    '公积金' { return 24 }
    default { return 0 }
  }
}

$map = @{}
$obj = Get-Content -LiteralPath $DataPath -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($prop in $obj.PSObject.Properties) {
  $inner = @{}
  foreach ($p in $prop.Value.PSObject.Properties) { $inner[$p.Name] = [double]$p.Value }
  $map[$prop.Name] = $inner
}

$xl = $null
$wb = $null
try {
  Copy-Item -LiteralPath $SalaryPath -Destination $OutputPath -Force
  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false
  $wb = $xl.Workbooks.Open($OutputPath, 3, $false)
  $ws = $null
  try { $ws = $wb.Sheets.Item('公办在职') } catch {}
  if ($null -eq $ws) {
    foreach ($s in $wb.Sheets) {
      if (([string]$s.Name -replace '\s+', '') -eq '公办在职') { $ws = $s; break }
    }
  }
  if ($null -eq $ws) { $ws = $wb.Sheets.Item(1) }
  $h = FindHeader $ws
  $idCol = Col $h.Headers @('证件号码','身份证号','身份证')
  $fieldCols = @{
    '公积金' = ColNearby $ws $h @('公积金','住房公积金')
    '养老保险缴费' = ColNearby $ws $h @('养老保险缴费','养老保险')
    '职业年金缴费' = ColNearby $ws $h @('职业年金缴费','职业年金')
    '医疗保险' = ColNearby $ws $h @('医疗保险','医保大病统筹')
    '失业保险' = ColNearby $ws $h @('失业保险')
  }
  foreach ($field in @($fieldCols.Keys)) {
    if ([int]$fieldCols[$field] -le 0) {
      $fieldCols[$field] = FixedPayrollColumn $field
    }
  }
  $appliedPeople = @{}
  for ($r = $h.Row + 1; $r -le $h.LastRow; $r++) {
    $id = ((CellText $ws $r $idCol).ToUpper() -replace '[,\\s]', '')
    if (-not $id -or -not $map.ContainsKey($id)) { continue }
    $person = $map[$id]
    $written = $false
    foreach ($field in $fieldCols.Keys) {
      $c = [int]$fieldCols[$field]
      if ($c -le 0 -or -not $person.ContainsKey($field)) { continue }
      $ws.Cells.Item($r, $c).Value2 = [double]$person[$field]
      $written = $true
    }
    if ($written) { $appliedPeople[$id] = $true }
  }
  $xl.CalculateFull()
  $wb.Save()
  $wb.Close($false)
  $xl.Quit()
  Write-Output ("applied=" + $appliedPeople.Count)
  exit 0
} catch {
  try { if ($wb) { $wb.Close($false) } } catch {}
  try { if ($xl) { $xl.Quit() } } catch {}
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  if ($xl) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
}



export function canFillTemplateViaExcel(templateWorkbookPath: string | undefined): templateWorkbookPath is string {
  return !isIsolatedDevelopment() && process.platform === 'win32' && Boolean(templateWorkbookPath) && existsForRead(templateWorkbookPath as string)
}



// 用 Excel COM 打开模板、只覆盖数据行，保留模板的样式/富文本/数据校验下拉，避免 SheetJS 重写丢格式。
export async function fillTemplateViaExcel(
  buildScript: (dataPath: string) => string,
  data: unknown,
  errorPrefix: string
): Promise<void> {
  const dataDir = getDataPath('临时脚本')
  mkdirSync(dataDir, { recursive: true })
  const dataPath = join(dataDir, `template-fill-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  writeFileSync(dataPath, JSON.stringify(data), 'utf8')
  try {
    await runPowerShellScript(buildScript(dataPath), errorPrefix)
  } finally {
    try {
      unlinkSync(dataPath)
    } catch {
      // best-effort cleanup
    }
  }
}



export function buildWritePersonalTaxTemplateScript(input: {
  templateWorkbookPath: string
  outputPath: string
  dataPath: string
}): string {
  const templatePath = psString(input.templateWorkbookPath)
  assertDevelopmentFilePath(input.outputPath)
  const outputPath = psString(input.outputPath)
  const dataPath = psString(input.dataPath)
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$TemplatePath = ${templatePath}
$OutputPath = ${outputPath}
$DataPath = ${dataPath}

function N([object]$v) {
  if ($null -eq $v) { return '' }
  return ([string]$v).Trim()
}
function Amount([object]$v) {
  $n = 0.0
  if ([double]::TryParse((N $v), [ref]$n)) { return [math]::Round($n, 2) }
  return 0
}

$xl = $null
$wb = $null
try {
  if (-not (Test-Path (Split-Path -Parent $OutputPath))) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $OutputPath) -Force | Out-Null
  }
  Copy-Item -LiteralPath $TemplatePath -Destination $OutputPath -Force
  # PS5.1：先赋值再 @() 包裹；@(管道 | ConvertFrom-Json) 会把整个 JSON 数组折叠成单元素，导致所有行被并到一行
  $parsed = (Get-Content -LiteralPath $DataPath -Raw -Encoding UTF8 | ConvertFrom-Json)
  $rows = @($parsed)

  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false
  $wb = $xl.Workbooks.Open($OutputPath, 3, $false)
  try { $ws = $wb.Sheets.Item('正常工资薪金收入') } catch { $ws = $wb.Sheets.Item(1) }

  $used = $ws.UsedRange
  $lastRow = [int]($used.Row + $used.Rows.Count - 1)
  if ($lastRow -ge 2) {
    $ws.Range($ws.Cells.Item(2, 1), $ws.Cells.Item($lastRow, 28)).ClearContents() | Out-Null
  }

  $count = [int]$rows.Count
  if ($count -gt 0) {
    $data = New-Object 'object[,]' $count, 28
    for ($i = 0; $i -lt $count; $i++) {
      $data[$i, 0] = ''
      $data[$i, 1] = N $rows[$i].name
      $data[$i, 2] = '居民身份证'
      $data[$i, 3] = N $rows[$i].idCard
      $data[$i, 4] = Amount $rows[$i].income
      $data[$i, 5] = 0
      $data[$i, 6] = Amount $rows[$i].pension
      $data[$i, 7] = Amount $rows[$i].medical
      $data[$i, 8] = Amount $rows[$i].unemployment
      $data[$i, 9] = Amount $rows[$i].housing
      $data[$i, 10] = 0
      $data[$i, 11] = 0
      $data[$i, 12] = 0
      $data[$i, 13] = 0
      $data[$i, 14] = 0
      $data[$i, 15] = 0
      $data[$i, 16] = 0
      $data[$i, 17] = Amount $rows[$i].annuity
      $data[$i, 18] = 0
      $data[$i, 19] = 0
      $data[$i, 20] = 0
      $data[$i, 21] = 0
      $data[$i, 22] = 0
      $data[$i, 23] = 0
      $data[$i, 24] = 0
      $data[$i, 25] = 0
      $data[$i, 26] = 0
      $data[$i, 27] = ''
    }
    $target = $ws.Range($ws.Cells.Item(2, 1), $ws.Cells.Item(1 + $count, 28))
    $target.Value2 = $data
  }

  $xl.CalculateFull()
  $wb.Save()
  $wb.Close($false)
  $xl.Quit()
  exit 0
} catch {
  try { if ($wb) { $wb.Close($false) } } catch {}
  try { if ($xl) { $xl.Quit() } } catch {}
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  if ($xl) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
}



export function buildWriteSocialBaseTemplateScript(input: {
  templateWorkbookPath: string
  outputPath: string
  dataPath: string
}): string {
  const templatePath = psString(input.templateWorkbookPath)
  assertDevelopmentFilePath(input.outputPath)
  const outputPath = psString(input.outputPath)
  const dataPath = psString(input.dataPath)
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$TemplatePath = ${templatePath}
$OutputPath = ${outputPath}
$DataPath = ${dataPath}

function N([object]$v) {
  if ($null -eq $v) { return '' }
  return ([string]$v).Trim()
}
function Amount([object]$v) {
  $n = 0.0
  if ([double]::TryParse((N $v), [ref]$n)) { return [math]::Round($n, 2) }
  return 0
}

$xl = $null
$wb = $null
try {
  if (-not (Test-Path (Split-Path -Parent $OutputPath))) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $OutputPath) -Force | Out-Null
  }
  Copy-Item -LiteralPath $TemplatePath -Destination $OutputPath -Force
  # PS5.1：先赋值再 @() 包裹；@(管道 | ConvertFrom-Json) 会把整个 JSON 数组折叠成单元素，导致所有行被并到一行
  $parsed = (Get-Content -LiteralPath $DataPath -Raw -Encoding UTF8 | ConvertFrom-Json)
  $rows = @($parsed)

  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false
  $wb = $xl.Workbooks.Open($OutputPath, 3, $false)
  try { $ws = $wb.Sheets.Item('缴费工资申报数据') } catch { $ws = $wb.Sheets.Item(1) }

  $used = $ws.UsedRange
  $lastRow = [int]($used.Row + $used.Rows.Count - 1)
  if ($lastRow -ge 4) {
    $ws.Range($ws.Cells.Item(4, 1), $ws.Cells.Item($lastRow, 11)).ClearContents() | Out-Null
  }

  $count = [int]$rows.Count
  if ($count -gt 0) {
    $ws.Range($ws.Cells.Item(4, 3), $ws.Cells.Item(3 + $count, 3)).NumberFormat = '@'
    $data = New-Object 'object[,]' $count, 11
    for ($i = 0; $i -lt $count; $i++) {
      $base = Amount $rows[$i].base
      $data[$i, 0] = N $rows[$i].name
      $data[$i, 1] = '201'
      $data[$i, 2] = N $rows[$i].idCard
      $data[$i, 3] = ''
      for ($c = 4; $c -le 10; $c++) { $data[$i, $c] = $base }
    }
    $target = $ws.Range($ws.Cells.Item(4, 1), $ws.Cells.Item(3 + $count, 11))
    $target.Value2 = $data
  }

  $xl.CalculateFull()
  $wb.Save()
  $wb.Close($false)
  $xl.Quit()
  exit 0
} catch {
  try { if ($wb) { $wb.Close($false) } } catch {}
  try { if ($xl) { $xl.Quit() } } catch {}
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  if ($xl) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
}



export function buildWriteHousingDeclarationTemplateScript(input: {
  templateWorkbookPath: string
  outputPath: string
  dataPath: string
}): string {
  const templatePath = psString(input.templateWorkbookPath)
  assertDevelopmentFilePath(input.outputPath)
  const outputPath = psString(input.outputPath)
  const dataPath = psString(input.dataPath)
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$TemplatePath = ${templatePath}
$OutputPath = ${outputPath}
$DataPath = ${dataPath}

function N([object]$v) {
  if ($null -eq $v) { return '' }
  return ([string]$v).Trim()
}
function Amount([object]$v) {
  $n = 0.0
  if ([double]::TryParse((N $v), [ref]$n)) { return [math]::Round($n, 2) }
  return 0
}

$xl = $null
$wb = $null
try {
  if (-not (Test-Path (Split-Path -Parent $OutputPath))) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $OutputPath) -Force | Out-Null
  }
  Copy-Item -LiteralPath $TemplatePath -Destination $OutputPath -Force
  # PS5.1：先赋值再 @() 包裹；@(管道 | ConvertFrom-Json) 会把整个 JSON 数组折叠成单元素，导致所有行被并到一行
  $parsed = (Get-Content -LiteralPath $DataPath -Raw -Encoding UTF8 | ConvertFrom-Json)
  $rows = @($parsed)

  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false
  $wb = $xl.Workbooks.Open($OutputPath, 3, $false)
  $ws = $wb.Sheets.Item(1)

  $used = $ws.UsedRange
  $lastRow = [int]($used.Row + $used.Rows.Count - 1)
  if ($lastRow -ge 3) {
    $ws.Range($ws.Cells.Item(3, 1), $ws.Cells.Item($lastRow, 9)).ClearContents() | Out-Null
  }

  $count = [int]$rows.Count
  if ($count -gt 0) {
    $ws.Range($ws.Cells.Item(3, 1), $ws.Cells.Item(2 + $count, 1)).NumberFormat = '@'
    $ws.Range($ws.Cells.Item(3, 9), $ws.Cells.Item(2 + $count, 9)).NumberFormat = '@'
    $data = New-Object 'object[,]' $count, 9
    for ($i = 0; $i -lt $count; $i++) {
      $data[$i, 0] = N $rows[$i].idCard
      $data[$i, 1] = N $rows[$i].name
      $data[$i, 2] = Amount $rows[$i].beforeBase
      $data[$i, 3] = Amount $rows[$i].afterBase
      $data[$i, 4] = Amount $rows[$i].unitAmount
      $data[$i, 5] = Amount $rows[$i].personalAmount
      $data[$i, 6] = Amount $rows[$i].monthlyAmount
      $data[$i, 7] = Amount $rows[$i].housingAllowance
      $data[$i, 8] = N $rows[$i].account
    }
    $target = $ws.Range($ws.Cells.Item(3, 1), $ws.Cells.Item(2 + $count, 9))
    $target.Value2 = $data
  }

  $xl.CalculateFull()
  $wb.Save()
  $wb.Close($false)
  $xl.Quit()
  exit 0
} catch {
  try { if ($wb) { $wb.Close($false) } } catch {}
  try { if ($xl) { $xl.Quit() } } catch {}
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  if ($xl) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
}



export async function runPowerShellScript(script: string, errorPrefix: string): Promise<string> {
  assertDevelopmentExternalAction('Excel / PowerShell 自动化（工作簿可能包含外部链接）')
  const scriptDir = getDataPath('临时脚本')
  try {
    mkdirSync(scriptDir, { recursive: true })
  } catch {
    mkdirSync(tmpdir(), { recursive: true })
  }
  const scriptPath = join(
    existsForRead(scriptDir) ? scriptDir : tmpdir(),
    `annual-adjustment-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`
  )
  writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8')
  return new Promise<string>((resolve, reject) => {
    const cleanup = (): void => {
      try {
        unlinkSync(scriptPath)
      } catch {
        // best-effort cleanup
      }
    }
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true }
    )
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => {
      cleanup()
      reject(new Error(`无法启动 PowerShell：${error.message}`))
    })
    child.on('close', (code) => {
      cleanup()
      if (code === 0) {
        resolve(stdout)
        return
      }
      reject(new Error(`${errorPrefix}：${stderr.trim() || `PowerShell 退出码 ${code}`}`))
    })
  })
}
