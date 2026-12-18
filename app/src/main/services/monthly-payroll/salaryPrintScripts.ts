/**
 * 工资表 Excel 打印 · 三个 PowerShell 脚本的构建。
 *
 * 拆出来的直接动机是一个真实故障：**打印和页数统计各自抄了一份纸张解析 + PageSetup**，
 * 两份必须逐字一致，否则"统计出来的页数"和"实际打印的页数"对不上——而附件页数是要
 * 写进报销凭证的。2.5.14 加 130mm、2.5.17 改下边距反算，两次都得改两处；改漏一处
 * 不会报错，只会让页数悄悄错掉。
 *
 * 所以这里把那两块合成**唯一一份** `buildSalaryPaperResolveScript()` + `buildSalaryPageSetupScript()`，
 * 两个脚本共用。以后再动分页口径，只有一个地方可改。
 *
 * 注意：凡改动影响 Excel 分页的东西（页边距、缩放、重复标题行、纸张选择），
 * 必须同步递增 salaryPrintPageCache.ts 的 PAGE_SUMMARY_RULE_VERSION，
 * 否则升级后仍命中旧缓存，等于没改。
 */

import { buildExcelPrinterHelpersScript, psString } from './salaryPrintPowerShell'

/**
 * 工资表默认纸型名。报表打印机上有名字含它的自定义纸型就用（本单位常见 210x130mm），
 * 没有就退回 A4。名字叫「发票」是历史沿用的纸型名，与报账发票业务无关。
 */
export const DEFAULT_SALARY_PAPER_NAME = '发票'

export type SalaryScriptInput = {
  salaryWorkbookPath: string
  printerName: string
  /**
   * 工资表用的纸张名，默认「发票」——**这是业务要的，不是遗留 bug**。
   *
   * 规则：报表打印机上如果定义了名字含「发票」的自定义纸型（本单位常见 210x130mm），
   * 工资表就打在这种纸上；没定义就退回 A4。所以脚本里 `$PaperId` 先置 9（A4），
   * 查到了才覆盖 —— "查不到就 A4"是靠这个初值实现的，别把初值挪走。
   *
   * 曾经因为这个默认值踩过一次坑，但根因不在纸张：下边距原本按 A4 的 297mm 反推
   * 写死 165mm，换到 130mm 的发票纸上算出负值，Excel 钳制后每页装不下一行，
   * 56 行的工资表被统计成 65 页。2.5.17 改成按实际纸高反算后已经解决。
   */
  paperName?: string
  salarySheetNames: string[]
}

/**
 * 纸张解析 + PageSetup —— 打印与页数统计**共用同一份**，这是本文件存在的理由。
 *
 * 纸高要跟着实际纸张走：下边距是按"纸高 − 上边距 − 内容高度"反算的，按 A4 写死的话，
 * 一旦选中的是矮纸就会算出负值，Excel 钳制后每页放不下一行，页数暴涨。
 */
function buildFindWorkbookSheetHelperScript(): string {
  return `
function Find-WorkbookSheet {
  param($Workbook, [string]$TargetName)
  if ([string]::IsNullOrWhiteSpace($TargetName)) { return $null }
  try { return $Workbook.Sheets.Item($TargetName) } catch {}
  $normalizedTarget = ($TargetName -replace '\\s+', '')
  foreach ($s in $Workbook.Sheets) {
    if (([string]$s.Name -replace '\\s+', '') -eq $normalizedTarget) { return $s }
  }
  return $null
}
`
}

function buildSalaryPaperResolveScript(): string {
  return `
# A4 是兜底：报表打印机上没有名字含 $PaperName 的自定义纸型时，就用这两个初值。
$PaperId = 9
$PaperHeightMm = 297.0
try {
  Add-Type -AssemblyName System.Drawing
  if ($PrinterName -and $PrinterName.Length -gt 0) {
    $prSet = New-Object System.Drawing.Printing.PrinterSettings
    $prSet.PrinterName = $PrinterName
    foreach ($p in $prSet.PaperSizes) {
      if ($p.PaperName -match $PaperName -and $p.RawKind -ge 256) {
        $PaperId = [int]$p.RawKind
        # PaperSize.Height 的单位是百分之一英寸。
        $PaperHeightMm = [double]$p.Height * 0.254
        break
      }
    }
  }
} catch {}
`
}

/** 单张工作表的版式设置，打印前和统计页数前都要跑一遍，且必须完全一致。 */
function buildSalaryPageSetupScript(): string {
  return `
    $pageSetup = $ws.PageSetup
    $pageSetup.Orientation = 1
    $pageSetup.Zoom = $false
    $pageSetup.FitToPagesWide = 1
    $pageSetup.FitToPagesTall = $false
    $pageSetup.PrintArea = ''
    try {
      $pageSetup.PaperSize = $PaperId
    } catch {
      $pageSetup.PaperSize = 9
    }
    # 每页内容高度压在 130mm 以内（业务要求，与其它报表版式统一）。
    # 分页点算的是"纸高 - 上边距 - 下边距"，所以下边距按实际纸高反算，上边距不动。
    #
    # 不能按 A4 写死成固定值：纸比 130mm 矮时会算出负的下边距，Excel 钳制后
    # 每页放不下一行，页数会暴涨——曾在 210x130mm 的纸上把 56 行的工资表统计成 65 页，
    # 直接写进报销凭证的附件数。所以算出来不为正就干脆不设，让 Excel 用纸张原样。
    # PageSetup 单位是磅，用 Excel 自带换算，别自己乘 2.8346。
    try {
      $topMm = [double]$pageSetup.TopMargin / 72.0 * 25.4
      $bottomMm = $PaperHeightMm - $topMm - $SalaryPageContentMm
      if ($bottomMm -gt 0) {
        $pageSetup.BottomMargin = $xl.Application.CentimetersToPoints($bottomMm / 10.0)
      }
    } catch {}
    # 表头四行逐页重复，否则第二页起只有数字没有列名。
    try { $pageSetup.PrintTitleRows = '$1:$4' } catch {}
`
}

/** 打开工作簿、遍历目标工作表的公共外壳（打印与统计只有循环体不同）。 */
function buildSalaryScriptHeader(input: SalaryScriptInput, extraVars = ''): string {
  return `
$ErrorActionPreference = 'Stop'
$Path = ${psString(input.salaryWorkbookPath)}
$PrinterName = ${psString(input.printerName)}
$PaperName = ${psString(input.paperName ?? DEFAULT_SALARY_PAPER_NAME)}
$SheetNames = @(${input.salarySheetNames.map(psString).join(', ')})
${extraVars}${buildExcelPrinterHelpersScript()}
${buildFindWorkbookSheetHelperScript()}
${buildSalaryPaperResolveScript()}`
}

export function buildPrintSalaryScript(
  input: SalaryScriptInput & { taxByIdCard: Record<string, number> }
): string {
  return `${buildSalaryScriptHeader(input, `$TaxJson = ${psString(JSON.stringify(input.taxByIdCard))}\n`)}
$TaxMap = @{}
try {
  $obj = $TaxJson | ConvertFrom-Json
  if ($obj) {
    foreach ($prop in $obj.PSObject.Properties) {
      $TaxMap[$prop.Name] = [double]$prop.Value
    }
  }
} catch {}

$xl = $null
$wb = $null
try {
  Select-ExcelDefaultPrinter $PrinterName | Out-Null

  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false
  Assert-ExcelActivePrinter $xl $PrinterName

  $wb = $xl.Workbooks.Open($Path, 3, $false)

  $taxApplied = 0
  if ($TaxMap.Count -gt 0) {
    $wsActive = Find-WorkbookSheet $wb '公办在职'
    if ($null -ne $wsActive) {
      $usedRange = $wsActive.UsedRange
      $lastRow = $usedRange.Row + $usedRange.Rows.Count - 1
      for ($r = 2; $r -le $lastRow; $r++) {
        $idValue = $wsActive.Cells.Item($r, 3).Value2
        if ($null -eq $idValue) { continue }
        $idText = ([string]$idValue).Trim().ToUpper()
        if (-not $idText) { continue }
        if ($TaxMap.ContainsKey($idText)) {
          $taxCell = $wsActive.Cells.Item($r, 25)
          $taxCell.Value2 = [double]$TaxMap[$idText]
          $taxCell.NumberFormat = "0.00"
          $taxApplied += 1
        }
      }
      if ($taxApplied -gt 0) {
        $xl.CalculateFull()
        for ($r = 2; $r -le $lastRow; $r++) {
          $nameText = ([string]$wsActive.Cells.Item($r, 5).Text).Trim()
          if ($nameText -and $nameText.Contains("合计")) {
            $wsActive.Cells.Item($r, 25).NumberFormat = "0.00"
          }
        }
        $wb.Save()
      }
    }
  }

  $printed = 0
  $seenSheets = @{}
  foreach ($name in $SheetNames) {
    $ws = Find-WorkbookSheet $wb $name
    if ($null -eq $ws) { continue }
    if ($seenSheets.ContainsKey($ws.Name)) { continue }
    $seenSheets[$ws.Name] = $true
${buildSalaryPageSetupScript()}
    $ws.PrintOut()
    $printed += 1
  }

  if ($printed -eq 0) {
    throw "工资表中未找到可打印的工作表（公办在职 / 遗补）"
  }

  $wb.Close($false)
  $xl.Quit()
  Write-Output ("printed=$printed taxApplied=$taxApplied paperId=$PaperId")
  exit 0
} catch {
  try { if ($wb) { $wb.Close($false) } } catch {}
  try { if ($xl) { $xl.Quit() } } catch {}
  Write-Error $_.Exception.Message
  exit 1
} finally {
  Restore-ExcelDefaultPrinter $DefaultPrinterToRestore
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  if ($xl) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
}

export function buildSalaryPageSummaryScript(input: SalaryScriptInput): string {
  return `${buildSalaryScriptHeader(input)}
$xl = $null
$wb = $null
try {
  Select-ExcelDefaultPrinter $PrinterName | Out-Null

  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false
  Assert-ExcelActivePrinter $xl $PrinterName

  $wb = $xl.Workbooks.Open($Path, 3, $false)

  $items = New-Object System.Collections.Generic.List[object]
  $seenSheets = @{}
  foreach ($name in $SheetNames) {
    $ws = Find-WorkbookSheet $wb $name
    if ($null -eq $ws) { continue }
    if ($seenSheets.ContainsKey($ws.Name)) { continue }
    $seenSheets[$ws.Name] = $true
${buildSalaryPageSetupScript()}
    $ws.Activate()
    try { $xl.ActiveWindow.View = 2 } catch {}
    try { $ws.DisplayPageBreaks = $true } catch {}
    $pages = [int]($ws.HPageBreaks.Count + 1)
    if ($pages -lt 1) { $pages = 1 }
    $label = if (([string]$ws.Name -replace '\\s+', '') -eq '公办在职') { '工资表' } else { '遗补' }
    $items.Add([pscustomobject]@{
      label = $label
      sheetName = [string]$ws.Name
      pages = $pages
    }) | Out-Null
  }

  $total = 0
  foreach ($item in $items) { $total += [int]$item.pages }
  $result = [pscustomobject]@{
    items = $items
    totalPages = $total
  }

  $wb.Close($false)
  $xl.Quit()
  $result | ConvertTo-Json -Depth 5 -Compress
  exit 0
} catch {
  try { if ($wb) { $wb.Close($false) } } catch {}
  try { if ($xl) { $xl.Quit() } } catch {}
  Write-Error $_.Exception.Message
  exit 1
} finally {
  Restore-ExcelDefaultPrinter $DefaultPrinterToRestore
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  if ($xl) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`
}

/** 只回写个税、不打印：不碰打印机，也不需要版式。 */
export function buildWriteTaxScript(input: {
  salaryWorkbookPath: string
  taxByIdCard: Record<string, number>
}): string {
  return `
$ErrorActionPreference = 'Stop'
$Path = ${psString(input.salaryWorkbookPath)}
$TaxJson = ${psString(JSON.stringify(input.taxByIdCard))}

$TaxMap = @{}
try {
  $obj = $TaxJson | ConvertFrom-Json
  if ($obj) {
    foreach ($prop in $obj.PSObject.Properties) {
      $TaxMap[$prop.Name] = [double]$prop.Value
    }
  }
} catch {}

if ($TaxMap.Count -eq 0) { exit 0 }

${buildFindWorkbookSheetHelperScript()}
$xl = $null
$wb = $null
try {
  $xl = New-Object -ComObject Excel.Application
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $xl.ScreenUpdating = $false

  $wb = $xl.Workbooks.Open($Path, 3, $false)

  $wsActive = Find-WorkbookSheet $wb '公办在职'
  if ($null -eq $wsActive) { throw "工资表中未找到 公办在职 工作表" }

  $usedRange = $wsActive.UsedRange
  $lastRow = $usedRange.Row + $usedRange.Rows.Count - 1
  $applied = 0
  for ($r = 2; $r -le $lastRow; $r++) {
    $idValue = $wsActive.Cells.Item($r, 3).Value2
    if ($null -eq $idValue) { continue }
    $idText = ([string]$idValue).Trim().ToUpper()
    if (-not $idText) { continue }
    if ($TaxMap.ContainsKey($idText)) {
      $taxCell = $wsActive.Cells.Item($r, 25)
      $taxCell.Value2 = [double]$TaxMap[$idText]
      $taxCell.NumberFormat = "0.00"
      $applied += 1
    }
  }

  if ($applied -gt 0) {
    $xl.CalculateFull()
    for ($r = 2; $r -le $lastRow; $r++) {
      $nameText = ([string]$wsActive.Cells.Item($r, 5).Text).Trim()
      if ($nameText -and $nameText.Contains("合计")) {
        $wsActive.Cells.Item($r, 25).NumberFormat = "0.00"
      }
    }
    $wb.Save()
  }

  $wb.Close($false)
  $xl.Quit()
  Write-Output ("taxApplied=$applied")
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
