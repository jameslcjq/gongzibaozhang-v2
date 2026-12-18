' 工资、补发工资 & 奖励性绩效工资计算过渡表 —— 一键生成脚本（不依赖文件名与固定目录路径）
'
' 使用方法：
'   将本脚本与所需 Excel 文件（.xls / .xlsx / .xlsm）放在同一目录，双击运行即可。
'   脚本按表头内容自动识别以下 5 类文件，并按实际放齐的文件自动执行对应任务：
'   【任务一：填写「工资」与「补发工资」两张导入表】（需同时具备 1 + 2 + 3）
'     1. 工资相关数据简表（含：姓名、职务工资、级别工资、义教津贴、义教补贴、任职时间）
'     2. 本年现月工资表（自动只取 工资类别=事业、001 批次）
'     3. 空白工资导入模板（24列，无数据行；复制并保留下拉验证与隐藏表）
'   【任务二：填写《奖励性绩效工资计算过渡表》】（需同时具备 2 + 4 + 5；有 1 时按简表排序并自动算晋级分段月数）
'     4. 上年12月工资条 / 前月工资表（支持重复表头与300元交通费双行工资条，自动取基本工资条）
'     5. 过渡表模板（含标题「奖励性绩效工资计算过渡表」，自动识别空白页并保留样表、签字与说明）
'
' 输出文件（脚本所在目录）：
'   - 工资_YYYYMM.xlsx
'   - 补发工资_YYYYMM.xlsx
'   - 奖励性绩效工资计算过渡表_YYYY.xlsx
'   - 核对差异_YYYYMM.xlsx（汇总：补发计算明细 + 核对差异与提醒）

Option Explicit

Const xlOpenXMLWorkbook = 51
Const xlShiftDown = -4121
Const xlShiftUp = -4162
Const xlPasteFormats = -4122

Dim fso, scriptFolder, excelApp
Dim nonInteractive, argPeriod
Dim mainFailed, fatalNumber, fatalDescription, fatalSource

' 5 类输入文件识别结果
Dim briefPath, briefSheetName, briefHeaderRow
Dim curPath, curSheetName, curHeaderRow
Dim importTplPath, importTplSheetName, importTplHeaderRow
Dim prevPath, prevSheetName, prevIsSlip, prevHeaderRow
Dim transTplPath, transTplSheetName, transSubHeaderRow, transTotalRow

Dim canDoSalary, canDoTrans

' 公共业务参数
Dim targetYear, targetMonth, targetYM, cutoffYM, janYM, fullMonths
Dim detectedUnitName

' 内存数据结构
Dim briefItems, briefCount, briefByName
Dim curHeaders, curColMap, curItems, curCount, curById
Dim prevById, prevOrderList
Dim importTplHeaders, importTplColCount
Dim allPeople, peopleCount
Dim detailLogs, detailCount, diffLogs, diffCount

Set fso = Nothing
Set excelApp = Nothing
Set briefByName = Nothing
Set curColMap = Nothing
Set curById = Nothing
Set prevById = Nothing

mainFailed = False
On Error Resume Next
Main
fatalNumber = Err.Number
fatalDescription = Err.Description
fatalSource = Err.Source
Err.Clear
ShutdownExcel
On Error GoTo 0

If fatalNumber <> 0 Then
  ShowAlert "处理失败，Excel 已尝试关闭。" & vbCrLf & vbCrLf & _
    "错误号：" & CStr(fatalNumber) & vbCrLf & _
    "错误来源：" & fatalSource & vbCrLf & _
    "错误信息：" & fatalDescription, vbCritical, "工资补发与绩效过渡表一键生成"
End If
If mainFailed Or fatalNumber <> 0 Then WScript.Quit 1
WScript.Quit 0

Sub Main()
  On Error GoTo 0
  Set fso = CreateObject("Scripting.FileSystemObject")
  scriptFolder = fso.GetParentFolderName(WScript.ScriptFullName)

  argPeriod = ""
  nonInteractive = False
  If WScript.Arguments.Count >= 1 Then argPeriod = Trim(CStr(WScript.Arguments(0)))
  If WScript.Arguments.Count >= 2 Then
    If UCase(Trim(CStr(WScript.Arguments(1)))) = "AUTO" Then nonInteractive = True
  End If

  detailCount = 0 : diffCount = 0
  ReDim detailLogs(0)
  ReDim diffLogs(0)
  detectedUnitName = ""
  targetYear = 0 : targetMonth = 0

  StartExcel

  ' 1. 动态识别目录内 5 类文件
  DiscoverAllFiles

  canDoSalary = (briefPath <> "" And curPath <> "" And importTplPath <> "")
  canDoTrans = (prevPath <> "" And curPath <> "" And transTplPath <> "")

  If Not canDoSalary And Not canDoTrans Then
    Dim missMsg
    missMsg = "未能在当前目录识别齐任一任务所需的文件：" & vbCrLf & vbCrLf & _
      "当前识别状态：" & vbCrLf & _
      "  1. 工资相关数据简表：" & IIfStr(briefPath <> "", "√ " & fso.GetFileName(briefPath), "× 未找到") & vbCrLf & _
      "  2. 本年现月工资表：" & IIfStr(curPath <> "", "√ " & fso.GetFileName(curPath), "× 未找到") & vbCrLf & _
      "  3. 空白工资导入模板：" & IIfStr(importTplPath <> "", "√ " & fso.GetFileName(importTplPath), "× 未找到") & vbCrLf & _
      "  4. 上年12月工资条：" & IIfStr(prevPath <> "", "√ " & fso.GetFileName(prevPath), "× 未找到") & vbCrLf & _
      "  5. 绩效过渡表模板：" & IIfStr(transTplPath <> "", "√ " & fso.GetFileName(transTplPath), "× 未找到") & vbCrLf & vbCrLf & _
      "说明：" & vbCrLf & _
      "  · 填写「工资+补发工资」需要 1 + 2 + 3" & vbCrLf & _
      "  · 填写「绩效过渡表」需要 2 + 4 + 5（建议同时放 1）" & vbCrLf & _
      "当前目录：" & scriptFolder
    ShowAlert missMsg, vbExclamation, "工资补发与绩效过渡表一键生成"
    mainFailed = True
    Exit Sub
  End If

  ' 2. 读取已识别的源文件
  LoadCurrentSalaryFile
  If curCount = 0 Then
    ShowAlert "现月工资表中未找到符合条件（工资类别=事业）的数据行。", vbExclamation, "工资补发与绩效过渡表一键生成"
    mainFailed = True
    Exit Sub
  End If

  If briefPath <> "" Then
    LoadBriefFile
  Else
    briefCount = 0
    ReDim briefItems(0)
    Set briefByName = CreateObject("Scripting.Dictionary")
  End If

  If importTplPath <> "" Then LoadImportTemplateHeaders

  If prevPath <> "" Then
    LoadPrevSalaryFile
  Else
    Set prevById = CreateObject("Scripting.Dictionary")
    ReDim prevOrderList(0)
  End If

  ' 3. 确认本次调资年月（同时确定过渡表年度）
  If Not ConfirmTargetPeriod() Then Exit Sub

  targetYM = targetYear * 12 + targetMonth
  cutoffYM = targetYM - 1
  janYM = targetYear * 12 + 1
  fullMonths = targetMonth - 1
  If fullMonths < 0 Then fullMonths = 0

  ' 4. 统一人员合并与简表匹配（手动对应只弹一次，两项任务共用结果）
  BuildUnifiedPeople
  If briefCount > 0 Then
    MatchBriefUnified
  End If

  ' 5. 执行任务一：工资 & 补发工资
  Dim periodTag, salaryOutPath, retroOutPath, transOutPath, diffOutPath
  Dim salaryOutRows, salaryOutCount, retroOutRows, retroOutCount
  periodTag = CStr(targetYear) & Right("0" & CStr(targetMonth), 2)
  salaryOutCount = 0 : retroOutCount = 0

  If canDoSalary Then
    ComputeSalaryAndRetro salaryOutRows, salaryOutCount, retroOutRows, retroOutCount
    salaryOutPath = fso.BuildPath(scriptFolder, "工资_" & periodTag & ".xlsx")
    retroOutPath = fso.BuildPath(scriptFolder, "补发工资_" & periodTag & ".xlsx")
    WriteImportTemplateOutput salaryOutPath, salaryOutRows, salaryOutCount
    WriteImportTemplateOutput retroOutPath, retroOutRows, retroOutCount
  End If

  ' 6. 执行任务二：奖励性绩效工资计算过渡表
  Dim transRows, transCount, normalCnt, promoCnt, newHireCnt, leaveCnt
  transCount = 0 : normalCnt = 0 : promoCnt = 0 : newHireCnt = 0 : leaveCnt = 0

  If canDoTrans Then
    SortUnifiedPeople
    BuildTransitionRows transRows, transCount, normalCnt, promoCnt, newHireCnt, leaveCnt
    transOutPath = fso.BuildPath(scriptFolder, "奖励性绩效工资计算过渡表_" & CStr(targetYear) & ".xlsx")
    WriteTransitionWorkbook transOutPath, transRows, transCount
  End If

  ' 7. 输出统一核对差异表
  diffOutPath = fso.BuildPath(scriptFolder, "核对差异_" & periodTag & ".xlsx")
  WriteUnifiedDiffWorkbook diffOutPath

  If Not nonInteractive Then
    Dim doneMsg
    doneMsg = "全部处理完成！（" & periodTag & "，当年满月数 " & CStr(fullMonths) & " 个月）" & vbCrLf & vbCrLf & "已输出文件：" & vbCrLf
    If canDoSalary Then
      doneMsg = doneMsg & "  √ " & fso.GetFileName(salaryOutPath) & "（正常工资 " & CStr(salaryOutCount) & " 人）" & vbCrLf
      doneMsg = doneMsg & "  √ " & fso.GetFileName(retroOutPath) & "（补发工资 " & CStr(retroOutCount) & " 人）" & vbCrLf
    Else
      doneMsg = doneMsg & "  - 跳过工资/补发工资（缺少简表或空白导入模板）" & vbCrLf
    End If
    If canDoTrans Then
      doneMsg = doneMsg & "  √ " & fso.GetFileName(transOutPath) & "（共 " & CStr(peopleCount) & " 人 / " & CStr(transCount) & " 行：" & _
        "正常 " & CStr(normalCnt) & "，晋级分段 " & CStr(promoCnt) & "，新进 " & CStr(newHireCnt) & "，退休/调出 " & CStr(leaveCnt) & "）" & vbCrLf
    Else
      doneMsg = doneMsg & "  - 跳过绩效过渡表（缺少上年工资条或过渡表模板）" & vbCrLf
    End If
    doneMsg = doneMsg & "  √ " & fso.GetFileName(diffOutPath) & "（核对差异与提醒 " & CStr(diffCount) & " 条）"
    ShowAlert doneMsg, vbInformation, "工资补发与绩效过渡表一键生成"
  End If
End Sub

' ==================== Excel 启动与关闭 ====================

Sub StartExcel()
  Set excelApp = CreateObject("Excel.Application")
  excelApp.Visible = False
  excelApp.DisplayAlerts = False
  excelApp.ScreenUpdating = False
  excelApp.AskToUpdateLinks = False
End Sub

Sub ShutdownExcel()
  On Error Resume Next
  If Not (excelApp Is Nothing) Then
    excelApp.ScreenUpdating = True
    excelApp.DisplayAlerts = True
    excelApp.Quit
    Set excelApp = Nothing
  End If
  On Error GoTo 0
End Sub

' ==================== 1. 动态识别目录内 5 类文件 ====================

Sub DiscoverAllFiles()
  Dim folder, file, ext, fileName
  Dim wb, ws, arr, maxR, maxC, r, colMap
  Dim subHRow, totRow, isBlankTrans, isSlip, hasData
  Dim fallbackCurPath, fallbackCurSheet, fallbackCurHeader

  briefPath = "" : curPath = "" : importTplPath = "" : prevPath = "" : transTplPath = ""
  fallbackCurPath = ""

  Set folder = fso.GetFolder(scriptFolder)
  For Each file In folder.Files
    fileName = file.Name
    If Left(fileName, 2) <> "~$" Then
      ext = LCase(fso.GetExtensionName(fileName))
      If ext = "xlsx" Or ext = "xls" Or ext = "xlsm" Then
        If Not IsSelfOutputFile(fileName) Then
          Set wb = Nothing
          On Error Resume Next
          Set wb = excelApp.Workbooks.Open(file.Path, 0, True)
          On Error GoTo 0
          If Not (wb Is Nothing) Then
            For Each ws In wb.Worksheets
              arr = ReadSheetTopArray(ws, 40)
              If IsArray(arr) Then
                maxR = UBound(arr, 1)
                maxC = UBound(arr, 2)

                ' A) 过渡表模板
                If DetectTransitionTemplateSheet(arr, maxR, maxC, subHRow, totRow, isBlankTrans) Then
                  If isBlankTrans And transTplPath = "" Then
                    transTplPath = file.Path
                    transTplSheetName = ws.Name
                    transSubHeaderRow = subHRow
                    transTotalRow = totRow
                    ExtractYearFromTransitionTitle arr, maxR, maxC
                  End If
                Else
                  ' B) 工资条（前月）
                  isSlip = DetectSalarySlipSheet(arr, maxR, maxC, r)
                  If isSlip Then
                    If prevPath = "" Then
                      prevPath = file.Path
                      prevSheetName = ws.Name
                      prevIsSlip = True
                      prevHeaderRow = r
                    End If
                  Else
                    ' C) 简表 / 现月工资表 / 空白工资导入模板
                    For r = 1 To MinInt(15, maxR)
                      Set colMap = BuildRowHeaderMap(arr, r, maxC)
                      If IsBriefHeaderMap(colMap) Then
                        If briefPath = "" Then
                          briefPath = file.Path
                          briefSheetName = ws.Name
                          briefHeaderRow = r
                        End If
                        Exit For
                      ElseIf IsSalaryHeaderMap(colMap) Then
                        hasData = HasSalaryDataRows(arr, r, maxR, colMap)
                        If Not hasData Then
                          If importTplPath = "" And IsImportTemplateHeaderMap(colMap) Then
                            importTplPath = file.Path
                            importTplSheetName = ws.Name
                            importTplHeaderRow = r
                          End If
                        Else
                          If IsGeneratedSalaryFile(fileName) Then
                            If fallbackCurPath = "" Then
                              fallbackCurPath = file.Path
                              fallbackCurSheet = ws.Name
                              fallbackCurHeader = r
                            End If
                          Else
                            If curPath = "" Then
                              curPath = file.Path
                              curSheetName = ws.Name
                              curHeaderRow = r
                            ElseIf colMap.Exists("单位编码") Or colMap.Exists("工资类别名称") Or colMap.Exists("部门内序号") Then
                              If prevPath = "" Then
                                prevPath = curPath
                                prevSheetName = curSheetName
                                prevIsSlip = False
                                prevHeaderRow = curHeaderRow
                              End If
                              curPath = file.Path
                              curSheetName = ws.Name
                              curHeaderRow = r
                            ElseIf prevPath = "" Then
                              prevPath = file.Path
                              prevSheetName = ws.Name
                              prevIsSlip = False
                              prevHeaderRow = r
                            End If
                          End If
                        End If
                        Exit For
                      End If
                    Next
                  End If
                End If
              End If
            Next
            wb.Close False
            Set wb = Nothing
          End If
        End If
      End If
    End If
  Next

  If curPath = "" And fallbackCurPath <> "" Then
    curPath = fallbackCurPath
    curSheetName = fallbackCurSheet
    curHeaderRow = fallbackCurHeader
  End If
End Sub

Function IsSelfOutputFile(ByVal fileName)
  Dim b
  b = fso.GetBaseName(fileName)
  If Left(b, 5) = "补发工资_" Or Left(b, 5) = "核对差异_" _
     Or Left(b, 12) = "奖励性绩效工资计算过渡表" Or Left(b, 10) = "绩效过渡表核对说明_" Then
    IsSelfOutputFile = True
  Else
    IsSelfOutputFile = False
  End If
End Function

Function IsGeneratedSalaryFile(ByVal fileName)
  Dim b, suffix
  b = fso.GetBaseName(fileName)
  If Left(b, 3) = "工资_" And Len(b) = 9 Then
    suffix = Mid(b, 4, 6)
    If IsNumeric(suffix) Then
      IsGeneratedSalaryFile = True
      Exit Function
    End If
  End If
  IsGeneratedSalaryFile = False
End Function

Function DetectTransitionTemplateSheet(ByVal arr, ByVal maxR, ByVal maxC, ByRef outSubRow, ByRef outTotRow, ByRef outIsBlank)
  Dim r, c, colMap, hasTitle, nameFilled, cellTxt
  DetectTransitionTemplateSheet = False
  outSubRow = 0 : outTotRow = 0 : outIsBlank = False
  hasTitle = False

  For r = 1 To MinInt(6, maxR)
    For c = 1 To MinInt(8, maxC)
      cellTxt = CleanText(arr(r, c))
      If InStr(cellTxt, "奖励性绩效工资计算过渡表") > 0 Then
        hasTitle = True
        Exit For
      End If
    Next
    If hasTitle Then Exit For
  Next
  If Not hasTitle Then Exit Function

  For r = 2 To MinInt(12, maxR)
    Set colMap = BuildRowHeaderMap(arr, r, maxC)
    If colMap.Exists("岗位工资") And colMap.Exists("薪级工资") And colMap.Exists("小计") _
       And colMap.Exists("月标准小计") And colMap.Exists("计发月份") And colMap.Exists("全年金额") Then
      outSubRow = r
      Exit For
    End If
  Next
  If outSubRow = 0 Then Exit Function

  nameFilled = False
  For r = outSubRow + 1 To maxR
    If InStr(CleanText(arr(r, 1)), "合计") > 0 Or InStr(CleanText(arr(r, 2)), "合计") > 0 Then
      outTotRow = r
      Exit For
    End If
    If CleanName(arr(r, 2)) <> "" Then nameFilled = True
  Next

  If outTotRow > outSubRow Then
    DetectTransitionTemplateSheet = True
    outIsBlank = (Not nameFilled)
  End If
End Function

Sub ExtractYearFromTransitionTitle(ByVal arr, ByVal maxR, ByVal maxC)
  Dim r, c, s, re, m
  Set re = CreateObject("VBScript.RegExp")
  re.Pattern = "((?:19|20)\d{2})年度"
  For r = 1 To MinInt(5, maxR)
    For c = 1 To MinInt(6, maxC)
      s = CleanText(arr(r, c))
      Set m = re.Execute(s)
      If m.Count > 0 Then
        If targetYear = 0 Then targetYear = CInt(m(0).SubMatches(0))
        Exit Sub
      End If
    Next
  Next
End Sub

Function DetectSalarySlipSheet(ByVal arr, ByVal maxR, ByVal maxC, ByRef outFirstHeaderRow)
  Dim r, c, colMap, headerHits, titleHasSlip
  DetectSalarySlipSheet = False
  outFirstHeaderRow = 0 : headerHits = 0 : titleHasSlip = False

  For r = 1 To MinInt(3, maxR)
    For c = 1 To MinInt(5, maxC)
      If InStr(CleanText(arr(r, c)), "工资条") > 0 Then
        titleHasSlip = True
        Exit For
      End If
    Next
  Next

  For r = 1 To maxR
    Set colMap = BuildRowHeaderMap(arr, r, maxC)
    If colMap.Exists("内设科室") And colMap.Exists("姓名") And HasIdCardCol(colMap) _
       And colMap.Exists("岗位工资") And colMap.Exists("薪级工资") Then
      If outFirstHeaderRow = 0 Then outFirstHeaderRow = r
      headerHits = headerHits + 1
    End If
  Next

  If outFirstHeaderRow > 0 And (titleHasSlip Or headerHits >= 2) Then DetectSalarySlipSheet = True
End Function

Function IsBriefHeaderMap(ByVal colMap)
  IsBriefHeaderMap = (colMap.Exists("姓名") And colMap.Exists("职务工资") And colMap.Exists("级别工资") _
    And colMap.Exists("任职时间") And (colMap.Exists("义教津贴") Or colMap.Exists("岗位津贴")))
End Function

Function IsSalaryHeaderMap(ByVal colMap)
  IsSalaryHeaderMap = (colMap.Exists("姓名") And HasIdCardCol(colMap) And colMap.Exists("岗位工资") _
    And colMap.Exists("薪级工资") And colMap.Exists("岗位津贴") And colMap.Exists("生活补贴"))
End Function

Function IsImportTemplateHeaderMap(ByVal colMap)
  IsImportTemplateHeaderMap = (HasIdCardCol(colMap) And colMap.Exists("月份") And colMap.Exists("姓名") _
    And (colMap.Exists("工资类别") Or colMap.Exists("工资类别名称")) And colMap.Exists("业务年度") _
    And colMap.Exists("岗位工资") And colMap.Exists("薪级工资"))
End Function

Function HasIdCardCol(ByVal colMap)
  HasIdCardCol = (colMap.Exists("证件号码") Or colMap.Exists("身份证号") Or colMap.Exists("身份证号码"))
End Function

Function GetIdCardCol(ByVal colMap)
  If colMap.Exists("证件号码") Then
    GetIdCardCol = colMap("证件号码")
  ElseIf colMap.Exists("身份证号") Then
    GetIdCardCol = colMap("身份证号")
  ElseIf colMap.Exists("身份证号码") Then
    GetIdCardCol = colMap("身份证号码")
  Else
    GetIdCardCol = 0
  End If
End Function

Function HasSalaryDataRows(ByVal arr, ByVal headerRow, ByVal maxR, ByVal colMap)
  Dim r, idCol, nameCol, idVal, nameVal
  HasSalaryDataRows = False
  idCol = GetIdCardCol(colMap)
  nameCol = colMap("姓名")
  For r = headerRow + 1 To maxR
    idVal = CleanIdCard(arr(r, idCol))
    nameVal = CleanName(arr(r, nameCol))
    If IsValidIdCard(idVal) And nameVal <> "" And InStr(nameVal, "合计") = 0 And InStr(nameVal, "小计") = 0 Then
      HasSalaryDataRows = True
      Exit Function
    End If
  Next
End Function

' ==================== 2. 读取源文件 ====================

Sub LoadCurrentSalaryFile()
  Dim wb, ws, arr, maxR, maxC
  Dim cId, cName, cCat, cBatch, cYear, cMonth, cUnit
  Dim cJob, cLevel, cPost, cLiving
  Dim r, c, idVal, nameVal, catVal, batchVal, rec, rawRow, yVal, mVal

  Set wb = excelApp.Workbooks.Open(curPath, 0, True)
  Set ws = wb.Worksheets(curSheetName)
  arr = ws.UsedRange.Value
  wb.Close False
  Set wb = Nothing

  maxR = UBound(arr, 1)
  maxC = UBound(arr, 2)
  Set curColMap = BuildRowHeaderMap(arr, curHeaderRow, maxC)
  ReDim curHeaders(maxC)
  For c = 1 To maxC
    curHeaders(c) = NormalizeHeader(arr(curHeaderRow, c))
  Next

  cId = GetIdCardCol(curColMap)
  cName = curColMap("姓名")
  cCat = GetFirstColOpt(curColMap, Array("工资类别名称", "工资类别"))
  cBatch = GetColOpt(curColMap, "工资批次编码")
  cYear = GetColOpt(curColMap, "业务年度")
  cMonth = GetColOpt(curColMap, "月份")
  cUnit = GetColOpt(curColMap, "单位名称")
  cJob = curColMap("岗位工资")
  cLevel = curColMap("薪级工资")
  cPost = curColMap("岗位津贴")
  cLiving = curColMap("生活补贴")

  curCount = 0
  ReDim curItems(0)
  Set curById = CreateObject("Scripting.Dictionary")

  For r = curHeaderRow + 1 To maxR
    idVal = CleanIdCard(arr(r, cId))
    nameVal = CleanName(arr(r, cName))
    If IsValidIdCard(idVal) And nameVal <> "" And InStr(nameVal, "合计") = 0 And InStr(nameVal, "小计") = 0 Then
      catVal = ReadOptText(arr, r, cCat)
      batchVal = ReadOptText(arr, r, cBatch)
      If IsEligibleCareerRow(catVal, batchVal) Then
        If cUnit > 0 And CleanText(arr(r, cUnit)) <> "" Then detectedUnitName = CleanText(arr(r, cUnit))
        If targetYear = 0 And cYear > 0 Then
          yVal = SafeInt(arr(r, cYear))
          If yVal >= 2000 And yVal <= 2100 Then targetYear = yVal
        End If
        If targetMonth = 0 And cMonth > 0 Then
          mVal = SafeInt(arr(r, cMonth))
          If mVal >= 1 And mVal <= 12 Then targetMonth = mVal
        End If

        If Not curById.Exists(idVal) Then
          ReDim rawRow(maxC)
          For c = 1 To maxC
            rawRow(c) = arr(r, c)
          Next

          Set rec = CreateObject("Scripting.Dictionary")
          rec("idx") = curCount
          rec("idCard") = idVal
          rec("name") = nameVal
          If catVal = "" Then catVal = "事业"
          rec("category") = catVal
          rec("jobSalary") = RoundMoney(SafeNum(arr(r, cJob)))
          rec("levelSalary") = RoundMoney(SafeNum(arr(r, cLevel)))
          rec("postAllowance") = RoundMoney(SafeNum(arr(r, cPost)))
          rec("livingAllowance") = RoundMoney(SafeNum(arr(r, cLiving)))
          rec("rawRow") = rawRow
          rec("briefIdx") = -1
          rec("matchNote") = ""

          ReDim Preserve curItems(curCount)
          Set curItems(curCount) = rec
          curById.Add idVal, rec
          curCount = curCount + 1
        End If
      End If
    End If
  Next
End Sub

Sub LoadBriefFile()
  Dim wb, ws, arr, maxR, maxC, colMap, r
  Dim cName, cJob, cLevel, cPost, cLiving, cHire, cSeq, cEmpNo, cTitle, cUnit
  Dim nameVal, seqVal, hireRaw, hYear, hMonth, rec

  Set wb = excelApp.Workbooks.Open(briefPath, 0, True)
  Set ws = wb.Worksheets(briefSheetName)
  arr = ws.UsedRange.Value
  wb.Close False
  Set wb = Nothing

  maxR = UBound(arr, 1)
  maxC = UBound(arr, 2)
  Set colMap = BuildRowHeaderMap(arr, briefHeaderRow, maxC)

  cName = colMap("姓名")
  cJob = colMap("职务工资")
  cLevel = colMap("级别工资")
  cPost = GetFirstColOpt(colMap, Array("义教津贴", "岗位津贴"))
  cLiving = GetFirstColOpt(colMap, Array("义教补贴", "生活补贴"))
  cHire = colMap("任职时间")
  cSeq = GetColOpt(colMap, "序号")
  cEmpNo = GetColOpt(colMap, "人员编号")
  cTitle = GetColOpt(colMap, "工资职级")
  cUnit = GetColOpt(colMap, "单位名称")

  briefCount = 0
  ReDim briefItems(0)
  Set briefByName = CreateObject("Scripting.Dictionary")

  For r = briefHeaderRow + 1 To maxR
    nameVal = CleanName(arr(r, cName))
    seqVal = ReadOptText(arr, r, cSeq)
    If nameVal <> "" And InStr(nameVal, "合计") = 0 And InStr(nameVal, "小计") = 0 _
       And InStr(seqVal, "合计") = 0 And InStr(seqVal, "小计") = 0 Then
      If detectedUnitName = "" And cUnit > 0 Then detectedUnitName = CleanText(arr(r, cUnit))
      hireRaw = CleanText(arr(r, cHire))
      ParseYearMonth arr(r, cHire), hYear, hMonth

      Set rec = CreateObject("Scripting.Dictionary")
      rec("idx") = briefCount
      rec("seq") = seqVal
      rec("empNo") = ReadOptText(arr, r, cEmpNo)
      rec("name") = nameVal
      rec("title") = ReadOptText(arr, r, cTitle)
      rec("hireRaw") = hireRaw
      rec("hireYear") = hYear
      rec("hireMonth") = hMonth
      rec("jobSalary") = RoundMoney(SafeNum(arr(r, cJob)))
      rec("levelSalary") = RoundMoney(SafeNum(arr(r, cLevel)))
      rec("postAllowance") = RoundMoney(SafeNum(arr(r, cPost)))
      If cLiving > 0 Then rec("livingAllowance") = RoundMoney(SafeNum(arr(r, cLiving))) Else rec("livingAllowance") = 0
      rec("matched") = False
      rec("matchedTo") = ""

      ReDim Preserve briefItems(briefCount)
      Set briefItems(briefCount) = rec

      If Not briefByName.Exists(nameVal) Then
        briefByName.Add nameVal, CStr(briefCount)
      Else
        briefByName(nameVal) = briefByName(nameVal) & "," & CStr(briefCount)
      End If
      briefCount = briefCount + 1
    End If
  Next
End Sub

Sub LoadImportTemplateHeaders()
  Dim wb, ws, arr, maxC, c
  Set wb = excelApp.Workbooks.Open(importTplPath, 0, True)
  Set ws = wb.Worksheets(importTplSheetName)
  arr = ReadSheetTopArray(ws, importTplHeaderRow)
  wb.Close False
  Set wb = Nothing

  maxC = UBound(arr, 2)
  importTplColCount = 0
  For c = maxC To 1 Step -1
    If NormalizeHeader(arr(importTplHeaderRow, c)) <> "" Then
      importTplColCount = c
      Exit For
    End If
  Next
  ReDim importTplHeaders(importTplColCount)
  For c = 1 To importTplColCount
    importTplHeaders(c) = NormalizeHeader(arr(importTplHeaderRow, c))
  Next
End Sub

Sub LoadPrevSalaryFile()
  Dim wb, ws, arr, maxR, maxC, r, colMap, activeMap
  Dim cId, cName, cJob, cLevel, cPost, cLiving, cCat, cBatch, cUnit
  Dim idVal, nameVal, jobV, levelV, postV, livingV, rec, existingRec, orderCnt

  Set prevById = CreateObject("Scripting.Dictionary")
  orderCnt = 0
  ReDim prevOrderList(0)

  Set wb = excelApp.Workbooks.Open(prevPath, 0, True)
  Set ws = wb.Worksheets(prevSheetName)
  arr = ws.UsedRange.Value
  wb.Close False
  Set wb = Nothing

  maxR = UBound(arr, 1)
  maxC = UBound(arr, 2)
  If detectedUnitName = "" And prevIsSlip Then detectedUnitName = ExtractUnitFromSlipTitle(CleanText(arr(1, 1)))
  Set activeMap = BuildRowHeaderMap(arr, prevHeaderRow, maxC)

  For r = prevHeaderRow + 1 To maxR
    If prevIsSlip Then
      Set colMap = BuildRowHeaderMap(arr, r, maxC)
      If colMap.Exists("姓名") And HasIdCardCol(colMap) And colMap.Exists("岗位工资") And colMap.Exists("薪级工资") Then
        Set activeMap = colMap
      Else
        cId = GetIdCardCol(activeMap) : cName = activeMap("姓名")
        cJob = activeMap("岗位工资") : cLevel = activeMap("薪级工资")
        cPost = activeMap("岗位津贴") : cLiving = activeMap("生活补贴")
        idVal = CleanIdCard(arr(r, cId))
        nameVal = CleanName(arr(r, cName))
        If IsValidIdCard(idVal) And nameVal <> "" And InStr(nameVal, "合计") = 0 Then
          jobV = RoundMoney(SafeNum(arr(r, cJob)))
          levelV = RoundMoney(SafeNum(arr(r, cLevel)))
          postV = RoundMoney(SafeNum(arr(r, cPost)))
          livingV = RoundMoney(SafeNum(arr(r, cLiving)))
          If Not prevById.Exists(idVal) Then
            Set rec = CreatePrevDict(idVal, nameVal, jobV, levelV, postV, livingV)
            prevById.Add idVal, rec
            ReDim Preserve prevOrderList(orderCnt)
            prevOrderList(orderCnt) = idVal
            orderCnt = orderCnt + 1
          Else
            Set existingRec = prevById(idVal)
            If (existingRec("jobSalary") + existingRec("levelSalary") <= 0) And (jobV + levelV > 0) Then
              existingRec("jobSalary") = jobV
              existingRec("levelSalary") = levelV
              existingRec("postAllowance") = postV
              existingRec("livingAllowance") = livingV
              existingRec("name") = nameVal
            End If
          End If
        End If
      End If
    Else
      cId = GetIdCardCol(activeMap) : cName = activeMap("姓名")
      cJob = activeMap("岗位工资") : cLevel = activeMap("薪级工资")
      cPost = activeMap("岗位津贴") : cLiving = activeMap("生活补贴")
      cCat = GetFirstColOpt(activeMap, Array("工资类别名称", "工资类别"))
      cBatch = GetColOpt(activeMap, "工资批次编码")
      cUnit = GetColOpt(activeMap, "单位名称")
      idVal = CleanIdCard(arr(r, cId))
      nameVal = CleanName(arr(r, cName))
      If IsValidIdCard(idVal) And nameVal <> "" And InStr(nameVal, "合计") = 0 Then
        If IsEligibleCareerRow(ReadOptText(arr, r, cCat), ReadOptText(arr, r, cBatch)) Then
          If detectedUnitName = "" And cUnit > 0 Then detectedUnitName = CleanText(arr(r, cUnit))
          If Not prevById.Exists(idVal) Then
            Set rec = CreatePrevDict(idVal, nameVal, _
              RoundMoney(SafeNum(arr(r, cJob))), RoundMoney(SafeNum(arr(r, cLevel))), _
              RoundMoney(SafeNum(arr(r, cPost))), RoundMoney(SafeNum(arr(r, cLiving))))
            prevById.Add idVal, rec
            ReDim Preserve prevOrderList(orderCnt)
            prevOrderList(orderCnt) = idVal
            orderCnt = orderCnt + 1
          End If
        End If
      End If
    End If
  Next
End Sub

Function CreatePrevDict(ByVal idCard, ByVal nm, ByVal jobV, ByVal levelV, ByVal postV, ByVal livingV)
  Dim d
  Set d = CreateObject("Scripting.Dictionary")
  d("idCard") = idCard : d("name") = nm
  d("jobSalary") = jobV : d("levelSalary") = levelV
  d("postAllowance") = postV : d("livingAllowance") = livingV
  Set CreatePrevDict = d
End Function

' ==================== 3. 确认调资年月 ====================

Function ConfirmTargetPeriod()
  Dim defPeriod, inputVal, y, m, summary
  If targetYear = 0 Then targetYear = Year(Date)
  If targetMonth = 0 Then targetMonth = Month(Date)
  defPeriod = CStr(targetYear) & Right("0" & CStr(targetMonth), 2)

  If argPeriod <> "" Then
    inputVal = argPeriod
  ElseIf nonInteractive Then
    inputVal = defPeriod
  Else
    summary = "已自动识别目录内文件：" & vbCrLf & _
      "  · 简表：" & IIfStr(briefPath <> "", fso.GetFileName(briefPath) & "（" & CStr(briefCount) & " 人）", "无") & vbCrLf & _
      "  · 现月工资：" & fso.GetFileName(curPath) & "（事业 " & CStr(curCount) & " 人）" & vbCrLf & _
      "  · 工资导入模板：" & IIfStr(importTplPath <> "", fso.GetFileName(importTplPath), "无") & vbCrLf & _
      "  · 上年工资条：" & IIfStr(prevPath <> "", fso.GetFileName(prevPath) & "（" & CStr(prevById.Count) & " 人）", "无") & vbCrLf & _
      "  · 绩效过渡表模板：" & IIfStr(transTplPath <> "", fso.GetFileName(transTplPath) & " [" & transTplSheetName & "]", "无") & vbCrLf & vbCrLf & _
      "本次将执行：" & IIfStr(canDoSalary, "【工资+补发工资】", "") & IIfStr(canDoTrans, "【绩效过渡表】", "") & vbCrLf & vbCrLf & _
      "请确认本次调资月份（6位年月，如 202612；补发算到上月，过渡表按该年度生成）："
    inputVal = InputBox(summary, "工资补发与绩效过渡表一键生成", defPeriod)
  End If

  inputVal = Replace(Replace(Replace(Trim(inputVal), ".", ""), "-", ""), "/", "")
  If inputVal = "" Then
    ConfirmTargetPeriod = False
    Exit Function
  End If
  If Len(inputVal) <> 6 Or Not IsNumeric(inputVal) Then
    ShowAlert "月份格式不正确，请输入 6 位年月（如 202612）。", vbExclamation, "工资补发与绩效过渡表一键生成"
    mainFailed = True
    ConfirmTargetPeriod = False
    Exit Function
  End If
  y = CInt(Left(inputVal, 4))
  m = CInt(Right(inputVal, 2))
  If y < 2000 Or y > 2100 Or m < 1 Or m > 12 Then
    ShowAlert "月份范围不正确：" & inputVal, vbExclamation, "工资补发与绩效过渡表一键生成"
    mainFailed = True
    ConfirmTargetPeriod = False
    Exit Function
  End If

  targetYear = y : targetMonth = m
  ConfirmTargetPeriod = True
End Function

' ==================== 4. 统一人员合并与简表匹配（只手动选择一次） ====================

Sub BuildUnifiedPeople()
  Dim seen, i, idVal, pRec, fallbackOrd
  Set seen = CreateObject("Scripting.Dictionary")
  peopleCount = 0 : fallbackOrd = 0
  ReDim allPeople(0)

  ' 先加前月工资条人员
  If prevById.Count > 0 Then
    For i = 0 To UBound(prevOrderList)
      idVal = prevOrderList(i)
      If idVal <> "" And Not seen.Exists(idVal) Then
        seen.Add idVal, True
        Set pRec = CreateObject("Scripting.Dictionary")
        pRec("idCard") = idVal
        pRec("inPrev") = True
        Set pRec("prev") = prevById(idVal)
        If curById.Exists(idVal) Then
          pRec("inCur") = True
          Set pRec("cur") = curById(idVal)
          pRec("name") = curById(idVal)("name")
        Else
          pRec("inCur") = False
          Set pRec("cur") = Nothing
          pRec("name") = prevById(idVal)("name")
        End If
        pRec("briefIdx") = -1
        pRec("matchNote") = ""
        pRec("sortKey") = 900000 + fallbackOrd
        fallbackOrd = fallbackOrd + 1

        ReDim Preserve allPeople(peopleCount)
        Set allPeople(peopleCount) = pRec
        peopleCount = peopleCount + 1
      End If
    Next
  End If

  ' 再加现月工资表人员（含新进人员，或未提供前月工资条时的全部现月人员）
  For i = 0 To curCount - 1
    idVal = curItems(i)("idCard")
    If Not seen.Exists(idVal) Then
      seen.Add idVal, True
      Set pRec = CreateObject("Scripting.Dictionary")
      pRec("idCard") = idVal
      pRec("inPrev") = False
      Set pRec("prev") = Nothing
      pRec("inCur") = True
      Set pRec("cur") = curItems(i)
      pRec("name") = curItems(i)("name")
      pRec("briefIdx") = -1
      pRec("matchNote") = ""
      pRec("sortKey") = 950000 + fallbackOrd
      fallbackOrd = fallbackOrd + 1

      ReDim Preserve allPeople(peopleCount)
      Set allPeople(peopleCount) = pRec
      peopleCount = peopleCount + 1
    End If
  Next
End Sub

Sub MatchBriefUnified()
  Dim nameCnt, peopleByName, i, pRec, nm, parts, bIdx, deferred(), defCnt, d, idx, reasonType, chosenIdx
  Dim k, bParts, chosenPIdx
  Set nameCnt = CreateObject("Scripting.Dictionary")
  Set peopleByName = CreateObject("Scripting.Dictionary")

  For i = 0 To peopleCount - 1
    nm = allPeople(i)("name")
    If Not nameCnt.Exists(nm) Then
      nameCnt.Add nm, 1
      peopleByName.Add nm, CStr(i)
    Else
      nameCnt(nm) = nameCnt(nm) + 1
      peopleByName(nm) = peopleByName(nm) & "," & CStr(i)
    End If
  Next

  defCnt = 0
  ReDim deferred(0)

  ' 第一轮：姓名唯一精确匹配
  For i = 0 To peopleCount - 1
    Set pRec = allPeople(i)
    nm = pRec("name")
    If nameCnt(nm) = 1 And briefByName.Exists(nm) Then
      parts = Split(briefByName(nm), ",")
      If UBound(parts) = 0 Then
        bIdx = CLng(parts(0))
        If Not briefItems(bIdx)("matched") Then
          BindPersonToBrief pRec, bIdx, "自动匹配"
        Else
          ReDim Preserve deferred(defCnt) : deferred(defCnt) = i : defCnt = defCnt + 1
        End If
      Else
        ReDim Preserve deferred(defCnt) : deferred(defCnt) = i : defCnt = defCnt + 1
      End If
    Else
      ReDim Preserve deferred(defCnt) : deferred(defCnt) = i : defCnt = defCnt + 1
    End If
  Next

  ' 第 1.5 轮：工资表有多位同名、简表只有 1 位同名时，反过来一次列出工资表全部同名人供选择
  If Not nonInteractive Then
    For Each k In peopleByName.Keys
      If nameCnt(k) > 1 And briefByName.Exists(k) Then
        bParts = Split(briefByName(k), ",")
        If UBound(bParts) = 0 Then
          bIdx = CLng(bParts(0))
          If Not briefItems(bIdx)("matched") Then
            chosenPIdx = PromptPickPersonForBrief(bIdx, peopleByName(k))
            If chosenPIdx >= 0 Then
              Set pRec = allPeople(chosenPIdx)
              BindPersonToBrief pRec, bIdx, "同名手动选择"
              AddDiffLog "同名手动选择", pRec("name"), pRec("idCard"), briefItems(bIdx)("name"), briefItems(bIdx)("hireRaw"), _
                "工资表有" & CStr(nameCnt(k)) & "位同名、简表有1位，已手动对应简表序号 " & briefItems(bIdx)("seq") & _
                "（人员编号:" & briefItems(bIdx)("empNo") & "，职级:" & briefItems(bIdx)("title") & "）"
            End If
          End If
        End If
      End If
    Next
  End If

  ' 第二轮：其余未匹配或简表有多个同名人员手动选择（只弹一次，工资/补发/过渡表共用）
  For d = 0 To defCnt - 1
    idx = deferred(d)
    Set pRec = allPeople(idx)
    If pRec("briefIdx") < 0 Then
      nm = pRec("name")
      If nameCnt(nm) > 1 Or (briefByName.Exists(nm) And InStr(briefByName(nm), ",") > 0) Then
        reasonType = "同名同姓"
      Else
        reasonType = "简表未找到同名"
      End If

      If nonInteractive Then
        SetPersonUnmatched pRec, "未匹配(" & reasonType & ")"
        AddDiffLog reasonType, pRec("name"), pRec("idCard"), "", "", "自动模式未做手动匹配，工资沿用原标准、不计算补发"
      Else
        chosenIdx = PromptManualMatch(pRec, reasonType)
        If chosenIdx >= 0 Then
          If reasonType = "同名同姓" Then
            BindPersonToBrief pRec, chosenIdx, "同名手动选择"
            AddDiffLog "同名手动选择", pRec("name"), pRec("idCard"), briefItems(chosenIdx)("name"), briefItems(chosenIdx)("hireRaw"), _
              "手动对应简表序号 " & briefItems(chosenIdx)("seq") & "（人员编号:" & briefItems(chosenIdx)("empNo") & "，职级:" & briefItems(chosenIdx)("title") & "）"
          Else
            BindPersonToBrief pRec, chosenIdx, "手动对应"
            AddDiffLog "手动对应", pRec("name"), pRec("idCard"), briefItems(chosenIdx)("name"), briefItems(chosenIdx)("hireRaw"), _
              "「" & pRec("name") & "」手动对应到简表「" & briefItems(chosenIdx)("name") & "」（人员编号:" & briefItems(chosenIdx)("empNo") & "）"
          End If
        Else
          SetPersonUnmatched pRec, "未匹配(" & reasonType & ")"
          AddDiffLog "未匹配跳过", pRec("name"), pRec("idCard"), "", "", _
            reasonType & "，已跳过未匹配；工资沿用原标准、不计算补发"
        End If
      End If
    End If
  Next

  ' 简表多余人员
  For i = 0 To briefCount - 1
    If Not briefItems(i)("matched") Then
      AddDiffLog "简表多余人员", "", "", briefItems(i)("name"), briefItems(i)("hireRaw"), _
        "简表有此人但工资表未匹配到（序号:" & briefItems(i)("seq") & "，职级:" & briefItems(i)("title") & "，职务工资:" & FormatMoney(briefItems(i)("jobSalary")) & "）"
    End If
  Next
End Sub

Sub BindPersonToBrief(ByVal pRec, ByVal bIdx, ByVal noteStr)
  pRec("briefIdx") = bIdx
  pRec("matchNote") = noteStr
  pRec("sortKey") = bIdx
  briefItems(bIdx)("matched") = True
  briefItems(bIdx)("matchedTo") = pRec("name") & "(后4位" & Right(pRec("idCard"), 4) & ")"
  If pRec("inCur") Then
    pRec("cur")("briefIdx") = bIdx
    pRec("cur")("matchNote") = noteStr
  End If
End Sub

Sub SetPersonUnmatched(ByVal pRec, ByVal noteStr)
  pRec("briefIdx") = -1
  pRec("matchNote") = noteStr
  If pRec("inCur") Then
    pRec("cur")("briefIdx") = -1
    pRec("cur")("matchNote") = noteStr
  End If
End Sub

Function BuildPersonSalHint(ByVal pRec)
  If pRec("inCur") Then
    BuildPersonSalHint = "现月 岗位 " & FormatMoney(pRec("cur")("jobSalary")) & _
      " / 薪级 " & FormatMoney(pRec("cur")("levelSalary")) & _
      " / 岗津 " & FormatMoney(pRec("cur")("postAllowance"))
  ElseIf pRec("inPrev") Then
    BuildPersonSalHint = "前月 岗位 " & FormatMoney(pRec("prev")("jobSalary")) & _
      " / 薪级 " & FormatMoney(pRec("prev")("levelSalary")) & _
      " / 岗津 " & FormatMoney(pRec("prev")("postAllowance"))
  Else
    BuildPersonSalHint = ""
  End If
End Function

Function PromptPickPersonForBrief(ByVal bIdx, ByVal pIdxListStr)
  Dim pParts, candP(), candCount, i, pRec, bRec
  Dim promptText, userIn, pickNum

  PromptPickPersonForBrief = -1
  Set bRec = briefItems(bIdx)
  pParts = Split(pIdxListStr, ",")
  candCount = 0
  ReDim candP(0)

  For i = 0 To UBound(pParts)
    Set pRec = allPeople(CLng(pParts(i)))
    If pRec("briefIdx") < 0 Then
      ReDim Preserve candP(candCount)
      candP(candCount) = CLng(pParts(i))
      candCount = candCount + 1
    End If
  Next
  If candCount = 0 Then Exit Function

  Do
    promptText = "【同名同姓】工资表有 " & CStr(candCount) & " 位「" & bRec("name") & "」，简表只有 1 位：" & vbCrLf & _
      "简表人员：" & bRec("name") & " | 职级:" & bRec("title") & " | 任职:" & bRec("hireRaw") & _
      " | 职务:" & FormatMoney(bRec("jobSalary")) & " 级别:" & FormatMoney(bRec("levelSalary")) & vbCrLf & vbCrLf & _
      "请选择该简表记录对应的工资表人员（输入编号选择，输入 0 或留空跳过）：" & vbCrLf

    For i = 0 To candCount - 1
      Set pRec = allPeople(candP(i))
      promptText = promptText & CStr(i + 1) & ". " & pRec("name") & "（证件:" & pRec("idCard") & "）| " & BuildPersonSalHint(pRec) & vbCrLf
    Next

    userIn = Trim(InputBox(promptText, "同名同姓选择 - " & bRec("name"), "0"))
    If userIn = "" Or userIn = "0" Then
      PromptPickPersonForBrief = -1
      Exit Function
    End If
    If IsNumeric(userIn) Then
      pickNum = CInt(userIn)
      If pickNum >= 1 And pickNum <= candCount Then
        PromptPickPersonForBrief = candP(pickNum - 1)
        Exit Function
      End If
    End If
    ShowAlert "请输入 1 到 " & CStr(candCount) & " 之间的编号，或输入 0 跳过。", vbExclamation, "输入无效"
  Loop
End Function

Function PromptManualMatch(ByVal pRec, ByVal reasonType)
  Dim candIndices(), candCount, i, bRec, nm, parts, hasUnmatchedSameName
  Dim promptText, userIn, pickNum, maxShow, salHint, statusTag

  PromptManualMatch = -1
  candCount = 0
  ReDim candIndices(0)
  nm = pRec("name")

  ' 若简表存在同名且至少有 1 条未匹配，则把简表全部同名记录都显示出来（已选的标注去向，方便核对）
  If reasonType = "同名同姓" And briefByName.Exists(nm) Then
    parts = Split(briefByName(nm), ",")
    hasUnmatchedSameName = False
    For i = 0 To UBound(parts)
      If Not briefItems(CLng(parts(i)))("matched") Then hasUnmatchedSameName = True
    Next
    If hasUnmatchedSameName Then
      For i = 0 To UBound(parts)
        ReDim Preserve candIndices(candCount)
        candIndices(candCount) = CLng(parts(i))
        candCount = candCount + 1
      Next
    End If
  End If

  If candCount = 0 Then
    For i = 0 To briefCount - 1
      If Not briefItems(i)("matched") Then
        ReDim Preserve candIndices(candCount)
        candIndices(candCount) = i
        candCount = candCount + 1
      End If
    Next
  End If
  If candCount = 0 Then Exit Function

  maxShow = MinInt(25, candCount)
  salHint = BuildPersonSalHint(pRec)

  Do
    promptText = "【" & reasonType & "】请手动选择简表对应人（工资/补发/过渡表共用此对应）：" & vbCrLf & _
      "人员：" & pRec("name") & "（证件:" & pRec("idCard") & "）" & vbCrLf & _
      salHint & vbCrLf & vbCrLf & _
      "简表候选列表（输入编号选择，输入 0 或留空跳过）：" & vbCrLf

    For i = 0 To maxShow - 1
      Set bRec = briefItems(candIndices(i))
      If bRec("matched") Then
        statusTag = " 【已选给:" & bRec("matchedTo") & "】"
      Else
        statusTag = ""
      End If
      promptText = promptText & CStr(i + 1) & ". " & bRec("name") & _
        " | 职级:" & bRec("title") & " | 任职:" & bRec("hireRaw") & _
        " | 职务:" & FormatMoney(bRec("jobSalary")) & " 级别:" & FormatMoney(bRec("levelSalary")) & statusTag & vbCrLf
    Next
    If candCount > maxShow Then
      promptText = promptText & "（其余 " & CStr(candCount - maxShow) & " 人未展开）" & vbCrLf
    End If

    userIn = Trim(InputBox(promptText, "手动匹配人员 - " & pRec("name"), "0"))
    If userIn = "" Or userIn = "0" Then
      PromptManualMatch = -1
      Exit Function
    End If
    If IsNumeric(userIn) Then
      pickNum = CInt(userIn)
      If pickNum >= 1 And pickNum <= maxShow Then
        If briefItems(candIndices(pickNum - 1))("matched") Then
          ShowAlert "第 " & CStr(pickNum) & " 项已分配给 " & briefItems(candIndices(pickNum - 1))("matchedTo") & "，不能重复对应，请选其他编号或输入 0 跳过。", vbExclamation, "已分配"
        Else
          PromptManualMatch = candIndices(pickNum - 1)
          Exit Function
        End If
      Else
        ShowAlert "请输入 1 到 " & CStr(maxShow) & " 之间的编号，或输入 0 跳过。", vbExclamation, "输入无效"
      End If
    Else
      ShowAlert "请输入 1 到 " & CStr(maxShow) & " 之间的编号，或输入 0 跳过。", vbExclamation, "输入无效"
    End If
  Loop
End Function
' ==================== 5. 任务一：计算并输出「工资」与「补发工资」 ====================

Sub ComputeSalaryAndRetro(ByRef salaryOutRows, ByRef salaryOutCount, ByRef retroOutRows, ByRef retroOutCount)
  Dim i, rec, bRec, bIdx
  Dim oldJob, oldLevel, oldPost, oldLiving
  Dim newJob, newLevel, newPost, newLiving
  Dim outJob, outLevel, outPost, outLiving
  Dim diffJob, diffLevel, diffPost, diffLiving
  Dim jobMonths, levelMonths, postMonths, livingMonths
  Dim retroJob, retroLevel, retroPost, retroLiving, retroTotal
  Dim effYM, startYM, noteText, sRow, rRow

  salaryOutCount = 0 : retroOutCount = 0
  ReDim salaryOutRows(0)
  ReDim retroOutRows(0)

  For i = 0 To curCount - 1
    Set rec = curItems(i)
    bIdx = rec("briefIdx")

    oldJob = rec("jobSalary") : oldLevel = rec("levelSalary")
    oldPost = rec("postAllowance") : oldLiving = rec("livingAllowance")
    outJob = oldJob : outLevel = oldLevel : outPost = oldPost : outLiving = oldLiving

    diffJob = 0 : diffLevel = 0 : diffPost = 0 : diffLiving = 0
    jobMonths = 0 : levelMonths = 0 : postMonths = 0 : livingMonths = 0
    retroJob = 0 : retroLevel = 0 : retroPost = 0 : retroLiving = 0
    noteText = ""

    If bIdx >= 0 Then
      Set bRec = briefItems(bIdx)
      newJob = bRec("jobSalary") : newLevel = bRec("levelSalary")
      newPost = bRec("postAllowance") : newLiving = bRec("livingAllowance")

      diffJob = RoundMoney(newJob - oldJob)
      diffLevel = RoundMoney(newLevel - oldLevel)
      diffPost = RoundMoney(newPost - oldPost)
      diffLiving = RoundMoney(newLiving - oldLiving)

      If diffJob <> 0 Then
        If bRec("hireYear") = 0 Or bRec("hireMonth") = 0 Then
          outJob = newJob : outPost = newPost
          jobMonths = 0 : postMonths = 0
          noteText = AppendNote(noteText, "岗位工资有变化但任职时间无法解析(" & bRec("hireRaw") & ")，未算岗位/岗津补发")
          AddDiffLog "任职时间异常", rec("name"), rec("idCard"), bRec("name"), bRec("hireRaw"), _
            "岗位工资变化(" & FormatMoney(oldJob) & "->" & FormatMoney(newJob) & ")但任职时间无法解析"
        Else
          effYM = bRec("hireYear") * 12 + bRec("hireMonth") + 1
          If effYM > targetYM Then
            outJob = oldJob : outPost = oldPost
            jobMonths = 0 : postMonths = 0
            noteText = AppendNote(noteText, "次月生效(" & FormatYM(effYM) & ")，本月岗位/岗津沿用原标准，不补发")
            AddDiffLog "次月生效暂缓", rec("name"), rec("idCard"), bRec("name"), bRec("hireRaw"), _
              "任职时间 " & bRec("hireRaw") & "，次月(" & FormatYM(effYM) & ")生效；本月岗位工资(" & FormatMoney(oldJob) & ")与岗位津贴(" & FormatMoney(oldPost) & ")保持原标准，不补发"
          ElseIf effYM = targetYM Then
            outJob = newJob : outPost = newPost
            jobMonths = 0 : postMonths = 0
            noteText = AppendNote(noteText, "本月起执行新岗位标准，补发0个月")
          Else
            outJob = newJob : outPost = newPost
            startYM = effYM
            If startYM < janYM Then startYM = janYM
            jobMonths = cutoffYM - startYM + 1
            If jobMonths < 0 Then jobMonths = 0
            If diffPost <> 0 Then postMonths = jobMonths Else postMonths = 0
          End If
        End If
      Else
        outJob = oldJob : outPost = newPost : jobMonths = 0
        If diffPost <> 0 Then
          postMonths = fullMonths
          noteText = AppendNote(noteText, "岗位未变、岗津提档补" & CStr(fullMonths) & "个月")
        Else
          postMonths = 0
        End If
      End If

      outLevel = newLevel
      If diffLevel <> 0 Then levelMonths = fullMonths Else levelMonths = 0

      outLiving = newLiving
      If diffLiving <> 0 Then livingMonths = fullMonths Else livingMonths = 0

      If jobMonths > 0 Then retroJob = RoundMoney(diffJob * jobMonths)
      If levelMonths > 0 Then retroLevel = RoundMoney(diffLevel * levelMonths)
      If postMonths > 0 Then retroPost = RoundMoney(diffPost * postMonths)
      If livingMonths > 0 Then retroLiving = RoundMoney(diffLiving * livingMonths)

      If (jobMonths > 0 And diffJob < 0) Or diffLevel < 0 Or (postMonths > 0 And diffPost < 0) Or diffLiving < 0 Then
        Dim negInfo
        negInfo = ""
        If jobMonths > 0 And diffJob < 0 Then negInfo = AppendNote(negInfo, "岗位 " & FormatMoney(diffJob) & "×" & CStr(jobMonths) & "=" & FormatMoney(retroJob))
        If diffLevel < 0 Then negInfo = AppendNote(negInfo, "薪级 " & FormatMoney(diffLevel) & "×" & CStr(levelMonths) & "=" & FormatMoney(retroLevel))
        If postMonths > 0 And diffPost < 0 Then negInfo = AppendNote(negInfo, "岗津 " & FormatMoney(diffPost) & "×" & CStr(postMonths) & "=" & FormatMoney(retroPost))
        If diffLiving < 0 Then negInfo = AppendNote(negInfo, "生补 " & FormatMoney(diffLiving) & "×" & CStr(livingMonths) & "=" & FormatMoney(retroLiving))
        noteText = AppendNote(noteText, "负差额(" & negInfo & ")")
        AddDiffLog "负差额提醒", rec("name"), rec("idCard"), bRec("name"), bRec("hireRaw"), "已按负数写入补发工资表：" & negInfo
      End If
    Else
      noteText = rec("matchNote")
    End If

    retroTotal = RoundMoney(retroJob + retroLevel + retroPost + retroLiving)

    sRow = BuildSalaryTemplateRow(rec, outJob, outLevel, outPost, outLiving)
    ReDim Preserve salaryOutRows(salaryOutCount)
    salaryOutRows(salaryOutCount) = sRow
    salaryOutCount = salaryOutCount + 1

    If retroJob <> 0 Or retroLevel <> 0 Or retroPost <> 0 Or retroLiving <> 0 Then
      rRow = BuildRetroTemplateRow(rec, retroJob, retroLevel, retroPost, retroLiving)
      ReDim Preserve retroOutRows(retroOutCount)
      retroOutRows(retroOutCount) = rRow
      retroOutCount = retroOutCount + 1
    End If

    Dim bNameOut, bHireOut
    If bIdx >= 0 Then
      bNameOut = briefItems(bIdx)("name") : bHireOut = briefItems(bIdx)("hireRaw")
    Else
      bNameOut = "" : bHireOut = ""
    End If
    AddDetailLog Array( _
      i + 1, rec("name"), rec("idCard"), rec("matchNote"), bNameOut, bHireOut, _
      oldJob, outJob, diffJob, jobMonths, retroJob, _
      oldLevel, outLevel, diffLevel, levelMonths, retroLevel, _
      oldPost, outPost, diffPost, postMonths, retroPost, _
      oldLiving, outLiving, diffLiving, livingMonths, retroLiving, _
      retroTotal, noteText)
  Next
End Sub

Function BuildSalaryTemplateRow(ByVal rec, ByVal outJob, ByVal outLevel, ByVal outPost, ByVal outLiving)
  Dim rowArr(), c, h, srcCol, rawRow
  ReDim rowArr(importTplColCount - 1)
  rawRow = rec("rawRow")

  For c = 1 To importTplColCount
    h = importTplHeaders(c)
    Select Case h
      Case "证件号码", "身份证号", "身份证号码": rowArr(c - 1) = rec("idCard")
      Case "月份": rowArr(c - 1) = targetMonth
      Case "业务年度": rowArr(c - 1) = targetYear
      Case "姓名": rowArr(c - 1) = rec("name")
      Case "工资类别", "工资类别名称": rowArr(c - 1) = rec("category")
      Case "岗位工资": rowArr(c - 1) = outJob
      Case "薪级工资": rowArr(c - 1) = outLevel
      Case "岗位津贴": rowArr(c - 1) = outPost
      Case "生活补贴": rowArr(c - 1) = outLiving
      Case Else
        srcCol = FindSourceColForTemplate(h)
        If srcCol > 0 Then rowArr(c - 1) = CleanCellForOutput(rawRow(srcCol)) Else rowArr(c - 1) = Empty
    End Select
  Next
  BuildSalaryTemplateRow = rowArr
End Function

Function BuildRetroTemplateRow(ByVal rec, ByVal retroJob, ByVal retroLevel, ByVal retroPost, ByVal retroLiving)
  Dim rowArr(), c, h
  ReDim rowArr(importTplColCount - 1)

  For c = 1 To importTplColCount
    h = importTplHeaders(c)
    Select Case h
      Case "证件号码", "身份证号", "身份证号码": rowArr(c - 1) = rec("idCard")
      Case "月份": rowArr(c - 1) = targetMonth
      Case "业务年度": rowArr(c - 1) = targetYear
      Case "姓名": rowArr(c - 1) = rec("name")
      Case "工资类别", "工资类别名称": rowArr(c - 1) = rec("category")
      Case "岗位工资": If retroJob <> 0 Then rowArr(c - 1) = retroJob Else rowArr(c - 1) = Empty
      Case "薪级工资": If retroLevel <> 0 Then rowArr(c - 1) = retroLevel Else rowArr(c - 1) = Empty
      Case "岗位津贴": If retroPost <> 0 Then rowArr(c - 1) = retroPost Else rowArr(c - 1) = Empty
      Case "生活补贴": If retroLiving <> 0 Then rowArr(c - 1) = retroLiving Else rowArr(c - 1) = Empty
      Case Else: rowArr(c - 1) = Empty
    End Select
  Next
  BuildRetroTemplateRow = rowArr
End Function

Function FindSourceColForTemplate(ByVal tplHeader)
  FindSourceColForTemplate = 0
  If tplHeader = "" Then Exit Function
  If curColMap.Exists(tplHeader) Then
    FindSourceColForTemplate = curColMap(tplHeader)
    Exit Function
  End If
  If tplHeader = "工资类别" And curColMap.Exists("工资类别名称") Then
    FindSourceColForTemplate = curColMap("工资类别名称")
    Exit Function
  End If
  If tplHeader = "教(工)龄补贴" And curColMap.Exists("教工龄补贴") Then
    FindSourceColForTemplate = curColMap("教工龄补贴")
    Exit Function
  End If
End Function

Sub WriteImportTemplateOutput(ByVal outPath, ByVal rowsArr, ByVal rowCount)
  Dim wb, ws, out2D(), r, c, startRow, rng
  If fso.FileExists(outPath) Then fso.DeleteFile outPath, True

  Set wb = excelApp.Workbooks.Open(importTplPath, 0, True)
  wb.SaveAs outPath, xlOpenXMLWorkbook
  Set ws = wb.Worksheets(importTplSheetName)

  If rowCount > 0 Then
    startRow = importTplHeaderRow + 1
    ReDim out2D(rowCount - 1, importTplColCount - 1)
    For r = 0 To rowCount - 1
      For c = 0 To importTplColCount - 1
        out2D(r, c) = rowsArr(r)(c)
      Next
    Next

    For c = 1 To importTplColCount
      If importTplHeaders(c) = "证件号码" Or importTplHeaders(c) = "身份证号" Or importTplHeaders(c) = "身份证号码" Then
        ws.Range(ws.Cells(startRow, c), ws.Cells(startRow + rowCount - 1, c)).NumberFormatLocal = "@"
      End If
    Next

    Set rng = ws.Range(ws.Cells(startRow, 1), ws.Cells(startRow + rowCount - 1, importTplColCount))
    rng.Value = out2D
  End If

  wb.Save
  wb.Close False
  Set wb = Nothing
End Sub

' ==================== 6. 任务二：计算并输出《奖励性绩效工资计算过渡表》 ====================

Sub SortUnifiedPeople()
  Dim i, j, tmp
  For i = 0 To peopleCount - 2
    For j = i + 1 To peopleCount - 1
      If allPeople(j)("sortKey") < allPeople(i)("sortKey") Then
        Set tmp = allPeople(i)
        Set allPeople(i) = allPeople(j)
        Set allPeople(j) = tmp
      End If
    Next
  Next
End Sub

Sub BuildTransitionRows(ByRef outRows, ByRef outCount, ByRef normalCount, ByRef promoCount, ByRef newHireCount, ByRef leaveCount)
  Dim i, pRec, prevRec, curRec, bRec, bIdx
  Dim yearStartYM, yearEndYM, effYM, oldMonths, newMonths
  Dim seqNo, rowObj, rowObj2, postOld, livingOld, postNew, livingNew, remark1

  outCount = 0 : normalCount = 0 : promoCount = 0 : newHireCount = 0 : leaveCount = 0
  ReDim outRows(0)

  yearStartYM = targetYear * 12 + 1
  yearEndYM = targetYear * 12 + 12
  seqNo = 0

  For i = 0 To peopleCount - 1
    Set pRec = allPeople(i)
    seqNo = seqNo + 1
    bIdx = pRec("briefIdx")
    If bIdx >= 0 Then Set bRec = briefItems(bIdx) Else Set bRec = Nothing

    If pRec("inPrev") And pRec("inCur") Then
      Set prevRec = pRec("prev")
      Set curRec = pRec("cur")

      If Not (bRec Is Nothing) Then
        postOld = prevRec("postAllowance") : livingOld = prevRec("livingAllowance")
        postNew = bRec("postAllowance") : livingNew = bRec("livingAllowance")

        If RoundMoney(bRec("jobSalary") - prevRec("jobSalary")) <> 0 And bRec("hireYear") > 0 Then
          effYM = bRec("hireYear") * 12 + bRec("hireMonth") + 1
          If effYM > yearEndYM Then
            normalCount = normalCount + 1
            remark1 = bRec("hireRaw") & "任职，次月(" & FormatYM(effYM) & ")起执行新标准，本年按原标准"
            Set rowObj = MakeTransRow("SINGLE", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), postOld, livingNew, 12, remark1)
            AppendTransRow outRows, outCount, rowObj
            AddDiffLog "过渡表-次年执行", pRec("name"), pRec("idCard"), bRec("name"), bRec("hireRaw"), remark1
          ElseIf effYM <= yearStartYM Then
            normalCount = normalCount + 1
            Set rowObj = MakeTransRow("SINGLE", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), postNew, livingNew, 12, "")
            AppendTransRow outRows, outCount, rowObj
          Else
            promoCount = promoCount + 1
            oldMonths = effYM - yearStartYM
            newMonths = 12 - oldMonths
            remark1 = bRec("hireRaw") & "任职，" & FormatMonthRange(1, oldMonths) & "按原标准，" & FormatMonthRange(oldMonths + 1, 12) & "按新标准"
            Set rowObj = MakeTransRow("PROMO_1", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), postOld, livingOld, oldMonths, remark1)
            Set rowObj2 = MakeTransRow("PROMO_2", Empty, "", Empty, Empty, postNew, livingNew, newMonths, "")
            AppendTransRow outRows, outCount, rowObj
            AppendTransRow outRows, outCount, rowObj2
            AddDiffLog "过渡表-年中晋级", pRec("name"), pRec("idCard"), bRec("name"), bRec("hireRaw"), remark1 & "（义教津贴:" & FormatMoney(postOld) & "->" & FormatMoney(postNew) & "）"
          End If
        Else
          normalCount = normalCount + 1
          Set rowObj = MakeTransRow("SINGLE", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), postNew, livingNew, 12, "")
          AppendTransRow outRows, outCount, rowObj
        End If
      Else
        If RoundMoney(curRec("jobSalary") - prevRec("jobSalary")) <> 0 Then
          promoCount = promoCount + 1
          Set rowObj = MakeTransRow("PROMO_1", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), prevRec("postAllowance"), prevRec("livingAllowance"), Empty, "晋级/小档（未关联简表，请补填分段月数）")
          Set rowObj2 = MakeTransRow("PROMO_2", Empty, "", Empty, Empty, curRec("postAllowance"), curRec("livingAllowance"), Empty, "")
          AppendTransRow outRows, outCount, rowObj
          AppendTransRow outRows, outCount, rowObj2
          AddDiffLog "过渡表-晋级待填", pRec("name"), pRec("idCard"), "", "", "前后月岗位工资有变化但未关联简表，已拆2行待手工填月数"
        Else
          normalCount = normalCount + 1
          Set rowObj = MakeTransRow("SINGLE", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), curRec("postAllowance"), curRec("livingAllowance"), 12, "")
          AppendTransRow outRows, outCount, rowObj
        End If
      End If

    ElseIf pRec("inPrev") And Not pRec("inCur") Then
      leaveCount = leaveCount + 1
      Set prevRec = pRec("prev")
      If Not (bRec Is Nothing) Then
        postNew = bRec("postAllowance") : livingNew = bRec("livingAllowance")
      Else
        postNew = prevRec("postAllowance") : livingNew = prevRec("livingAllowance")
      End If
      Set rowObj = MakeTransRow("LEAVE", seqNo, pRec("name"), prevRec("jobSalary"), prevRec("levelSalary"), postNew, livingNew, Empty, "退休/调出（待填计发月份）")
      AppendTransRow outRows, outCount, rowObj
      AddDiffLog "过渡表-退休/调出", pRec("name"), pRec("idCard"), GetBriefNameOpt(bRec), GetBriefHireOpt(bRec), _
        "前月工资条有此人但本年12月事业工资表无此人，计发月份已留空，填上月数后公式将自动计算小计与全年金额"

    Else
      newHireCount = newHireCount + 1
      Set curRec = pRec("cur")
      If Not (bRec Is Nothing) Then
        postNew = bRec("postAllowance") : livingNew = bRec("livingAllowance")
      Else
        postNew = curRec("postAllowance") : livingNew = curRec("livingAllowance")
      End If
      Set rowObj = MakeTransRow("NEWHIRE", seqNo, pRec("name"), 0, 0, postNew, livingNew, 4, "新进/调入")
      AppendTransRow outRows, outCount, rowObj
      AddDiffLog "过渡表-新进/调入", pRec("name"), pRec("idCard"), GetBriefNameOpt(bRec), GetBriefHireOpt(bRec), _
        "前月工资条无此人，基本工资填0，计发月份默认填4，请核对实际参加工作/调入月份"
    End If
  Next
End Sub

Function MakeTransRow(ByVal kind, ByVal seqNo, ByVal nm, ByVal baseJob, ByVal baseLevel, ByVal postV, ByVal livingV, ByVal monthsVal, ByVal remark)
  Dim d
  Set d = CreateObject("Scripting.Dictionary")
  d("kind") = kind : d("seq") = seqNo : d("name") = nm
  d("baseJob") = baseJob : d("baseLevel") = baseLevel
  d("post") = postV : d("living") = livingV
  d("months") = monthsVal : d("remark") = remark
  Set MakeTransRow = d
End Function

Sub AppendTransRow(ByRef arr, ByRef cnt, ByVal itemObj)
  ReDim Preserve arr(cnt)
  Set arr(cnt) = itemObj
  cnt = cnt + 1
End Sub

Sub WriteTransitionWorkbook(ByVal outPath, ByVal outRows, ByVal outCount)
  Dim wb, ws, dataStartRow, placeholderCnt, extraRows, newTotalRow, lastDataRow
  Dim i, r, rowObj, c, cellTxt

  If fso.FileExists(outPath) Then fso.DeleteFile outPath, True

  Set wb = excelApp.Workbooks.Open(transTplPath, 0, True)
  wb.SaveAs outPath, xlOpenXMLWorkbook
  Set ws = wb.Worksheets(transTplSheetName)

  If detectedUnitName <> "" Then
    For r = 1 To transSubHeaderRow - 1
      For c = 1 To 5
        cellTxt = CleanText(ws.Cells(r, c).Value)
        If Left(cellTxt, 6) = "单位（盖章）" Or Left(cellTxt, 6) = "单位(盖章)" Then
          If Len(cellTxt) <= 7 Then ws.Cells(r, c).Value = "单位（盖章）：" & detectedUnitName
          Exit For
        End If
      Next
    Next
  End If

  dataStartRow = transSubHeaderRow + 1
  placeholderCnt = transTotalRow - dataStartRow

  If outCount > placeholderCnt Then
    extraRows = outCount - placeholderCnt
    ws.Rows(CStr(transTotalRow) & ":" & CStr(transTotalRow + extraRows - 1)).Insert xlShiftDown
    ws.Rows(dataStartRow).Copy
    ws.Rows(CStr(dataStartRow) & ":" & CStr(dataStartRow + outCount - 1)).PasteSpecial xlPasteFormats
    excelApp.CutCopyMode = False
  ElseIf outCount < placeholderCnt And outCount > 0 Then
    ws.Rows(CStr(dataStartRow + outCount) & ":" & CStr(transTotalRow - 1)).Delete xlShiftUp
  End If

  newTotalRow = dataStartRow + outCount
  lastDataRow = newTotalRow - 1

  For i = 0 To outCount - 1
    r = dataStartRow + i
    Set rowObj = outRows(i)
    ws.Range(ws.Cells(r, 1), ws.Cells(r, 16)).ClearContents

    If rowObj("kind") = "PROMO_2" Then
      ws.Cells(r, 6).Value = rowObj("post")
      ws.Cells(r, 7).Value = rowObj("living")
      ws.Cells(r, 9).Formula = "=SUM(F" & r & ":H" & r & ")"
      If Not IsEmpty(rowObj("months")) Then ws.Cells(r, 10).Value = rowObj("months")
      ws.Cells(r, 11).Formula = "=IF(J" & r & "="""","""",ROUND(I" & r & "*J" & r & ",2))"
      If rowObj("remark") <> "" Then ws.Cells(r, 16).Value = rowObj("remark")
    Else
      ws.Cells(r, 1).Value = rowObj("seq")
      ws.Cells(r, 2).Value = rowObj("name")
      ws.Cells(r, 3).Value = rowObj("baseJob")
      ws.Cells(r, 4).Value = rowObj("baseLevel")
      If rowObj("kind") = "PROMO_1" Then
        ws.Cells(r, 5).Formula = "=IF(AND(J" & r & "="""",J" & (r + 1) & "=""""),"""",ROUNDUP((C" & r & "+D" & r & ")/12*(N(J" & r & ")+N(J" & (r + 1) & ")),0))"
      Else
        ws.Cells(r, 5).Formula = "=IF(J" & r & "="""","""",ROUNDUP((C" & r & "+D" & r & ")/12*J" & r & ",0))"
      End If
      ws.Cells(r, 6).Value = rowObj("post")
      ws.Cells(r, 7).Value = rowObj("living")
      ws.Cells(r, 9).Formula = "=SUM(F" & r & ":H" & r & ")"
      If Not IsEmpty(rowObj("months")) Then ws.Cells(r, 10).Value = rowObj("months")
      ws.Cells(r, 11).Formula = "=IF(J" & r & "="""","""",ROUND(I" & r & "*J" & r & ",2))"
      If rowObj("remark") <> "" Then ws.Cells(r, 16).Value = rowObj("remark")
    End If
  Next

  If outCount > 0 Then
    ws.Cells(newTotalRow, 5).Formula = "=SUM(E" & dataStartRow & ":E" & lastDataRow & ")"
    ws.Cells(newTotalRow, 11).Formula = "=SUM(K" & dataStartRow & ":K" & lastDataRow & ")"
  End If

  wb.Save
  wb.Close False
  Set wb = Nothing
End Sub

' ==================== 7. 统一输出《核对差异》 ====================

Sub WriteUnifiedDiffWorkbook(ByVal outPath)
  Dim wb, wsDiff, wsDetail, hDetail, hDiff, r, c, out2D()

  If fso.FileExists(outPath) Then fso.DeleteFile outPath, True

  Set wb = excelApp.Workbooks.Add
  Set wsDiff = wb.Worksheets(1)
  wsDiff.Name = "核对差异与提醒"

  If canDoSalary Then
    If wb.Worksheets.Count >= 2 Then
      Set wsDetail = wb.Worksheets(2)
    Else
      Set wsDetail = wb.Worksheets.Add(, wsDiff)
    End If
    wsDetail.Name = "补发计算明细"
    Do While wb.Worksheets.Count > 2
      wb.Worksheets(wb.Worksheets.Count).Delete
    Loop
  Else
    Do While wb.Worksheets.Count > 1
      wb.Worksheets(wb.Worksheets.Count).Delete
    Loop
  End If

  ' 写「核对差异与提醒」
  hDiff = Array("类别", "工资表姓名", "证件号码", "简表姓名", "任职时间", "详细说明")
  wsDiff.Range(wsDiff.Cells(1, 1), wsDiff.Cells(1, 6)).Value = hDiff
  StyleHeaderRow wsDiff, 6
  If diffCount > 0 Then
    ReDim out2D(diffCount - 1, 5)
    For r = 0 To diffCount - 1
      For c = 0 To 5
        out2D(r, c) = diffLogs(r)(c)
      Next
    Next
    wsDiff.Range(wsDiff.Cells(2, 3), wsDiff.Cells(diffCount + 1, 3)).NumberFormatLocal = "@"
    wsDiff.Range(wsDiff.Cells(2, 5), wsDiff.Cells(diffCount + 1, 5)).NumberFormatLocal = "@"
    wsDiff.Range(wsDiff.Cells(2, 1), wsDiff.Cells(diffCount + 1, 6)).Value = out2D
  Else
    wsDiff.Cells(2, 1).Value = "无异常差异"
  End If
  wsDiff.Columns.AutoFit

  ' 写「补发计算明细」
  If canDoSalary Then
    hDetail = Array( _
      "序号", "姓名", "证件号码", "匹配状态", "简表姓名", "任职时间", _
      "原岗位工资", "本月岗位工资", "岗位差额", "岗位补月", "岗位补发", _
      "原薪级工资", "本月薪级工资", "薪级差额", "薪级补月", "薪级补发", _
      "原岗位津贴", "本月岗位津贴", "岗津差额", "岗津补月", "岗津补发", _
      "原生活补贴", "本月生活补贴", "生补差额", "生补补月", "生补补发", _
      "补发小计(核对用)", "说明")
    wsDetail.Range(wsDetail.Cells(1, 1), wsDetail.Cells(1, UBound(hDetail) + 1)).Value = hDetail
    StyleHeaderRow wsDetail, UBound(hDetail) + 1
    If detailCount > 0 Then
      ReDim out2D(detailCount - 1, UBound(hDetail))
      For r = 0 To detailCount - 1
        For c = 0 To UBound(hDetail)
          out2D(r, c) = detailLogs(r)(c)
        Next
      Next
      wsDetail.Range(wsDetail.Cells(2, 3), wsDetail.Cells(detailCount + 1, 3)).NumberFormatLocal = "@"
      wsDetail.Range(wsDetail.Cells(2, 6), wsDetail.Cells(detailCount + 1, 6)).NumberFormatLocal = "@"
      wsDetail.Range(wsDetail.Cells(2, 1), wsDetail.Cells(detailCount + 1, UBound(hDetail) + 1)).Value = out2D
    End If
    wsDetail.Columns.AutoFit
  End If

  wb.SaveAs outPath, xlOpenXMLWorkbook
  wb.Close False
  Set wb = Nothing
End Sub

Sub StyleHeaderRow(ByVal ws, ByVal colCount)
  Dim rng
  Set rng = ws.Range(ws.Cells(1, 1), ws.Cells(1, colCount))
  rng.Font.Bold = True
  rng.Interior.Color = RGB(235, 241, 248)
End Sub

' ==================== 工具函数 ====================

Sub AddDiffLog(ByVal cat, ByVal curName, ByVal idCard, ByVal brfName, ByVal hireRaw, ByVal desc)
  ReDim Preserve diffLogs(diffCount)
  diffLogs(diffCount) = Array(cat, curName, idCard, brfName, hireRaw, desc)
  diffCount = diffCount + 1
End Sub

Sub AddDetailLog(ByVal rowArr)
  ReDim Preserve detailLogs(detailCount)
  detailLogs(detailCount) = rowArr
  detailCount = detailCount + 1
End Sub

Function ReadSheetTopArray(ByVal ws, ByVal maxRowsToRead)
  Dim usedRng, rCount, cCount, subRng
  On Error Resume Next
  Set usedRng = ws.UsedRange
  If Err.Number <> 0 Or (usedRng Is Nothing) Then
    Err.Clear
    ReadSheetTopArray = Empty
    Exit Function
  End If
  rCount = usedRng.Rows.Count : cCount = usedRng.Columns.Count
  If rCount <= 0 Or cCount <= 0 Then
    ReadSheetTopArray = Empty
    Exit Function
  End If
  If rCount > maxRowsToRead Then rCount = maxRowsToRead
  Set subRng = ws.Range(usedRng.Cells(1, 1), usedRng.Cells(rCount, cCount))
  ReadSheetTopArray = subRng.Value
  On Error GoTo 0
End Function

Function BuildRowHeaderMap(ByVal arr, ByVal rowIdx, ByVal maxC)
  Dim dict, c, h
  Set dict = CreateObject("Scripting.Dictionary")
  For c = 1 To maxC
    h = NormalizeHeader(arr(rowIdx, c))
    If h <> "" Then
      If Not dict.Exists(h) Then dict.Add h, c
    End If
  Next
  Set BuildRowHeaderMap = dict
End Function

Function IsEligibleCareerRow(ByVal catVal, ByVal batchVal)
  Dim cleanCat, cleanBatch, re
  cleanCat = Replace(Trim(catVal), " ", "")
  If cleanCat <> "" Then
    Set re = CreateObject("VBScript.RegExp")
    re.Pattern = "^(?:\d+)?事业$"
    If Not re.Test(cleanCat) Then
      IsEligibleCareerRow = False
      Exit Function
    End If
  End If
  cleanBatch = Trim(batchVal)
  If cleanBatch <> "" And cleanBatch <> "001" And cleanBatch <> "1" Then
    IsEligibleCareerRow = False
    Exit Function
  End If
  IsEligibleCareerRow = True
End Function

Function ExtractUnitFromSlipTitle(ByVal title)
  Dim re, m
  ExtractUnitFromSlipTitle = ""
  Set re = CreateObject("VBScript.RegExp")
  re.Pattern = "^(?:\d+\s+)?(.+?)(?:\d{1,2}月)?工资条$"
  Set m = re.Execute(Trim(title))
  If m.Count > 0 Then ExtractUnitFromSlipTitle = Trim(m(0).SubMatches(0))
End Function

Function NormalizeHeader(ByVal v)
  Dim s
  s = CleanText(v)
  s = Replace(s, vbCr, "") : s = Replace(s, vbLf, "") : s = Replace(s, vbTab, "")
  s = Replace(s, " ", "") : s = Replace(s, ChrW(&H3000), "")
  s = Replace(s, "（", "(") : s = Replace(s, "）", ")")
  NormalizeHeader = s
End Function

Function CleanText(ByVal v)
  If IsEmpty(v) Or IsNull(v) Or (VarType(v) = vbError) Then CleanText = "" Else CleanText = Trim(CStr(v))
End Function

Function CleanName(ByVal v)
  Dim s
  s = CleanText(v)
  s = Replace(s, " ", "") : s = Replace(s, ChrW(&H3000), "")
  s = Replace(s, vbCr, "") : s = Replace(s, vbLf, "")
  CleanName = s
End Function

Function CleanIdCard(ByVal v)
  Dim s
  s = UCase(CleanText(v))
  s = Replace(s, " ", "") : s = Replace(s, "'", "")
  CleanIdCard = s
End Function

Function CleanCellForOutput(ByVal v)
  If IsEmpty(v) Or IsNull(v) Or (VarType(v) = vbError) Then
    CleanCellForOutput = Empty
  ElseIf VarType(v) = vbString Then
    If Trim(v) = "" Then CleanCellForOutput = Empty Else CleanCellForOutput = Trim(v)
  Else
    CleanCellForOutput = v
  End If
End Function

Function IsValidIdCard(ByVal s)
  Dim re
  Set re = CreateObject("VBScript.RegExp")
  re.Pattern = "^[0-9]{15,17}[0-9X]$"
  IsValidIdCard = re.Test(s)
End Function

Function SafeNum(ByVal v)
  Dim s
  If IsEmpty(v) Or IsNull(v) Or (VarType(v) = vbError) Then
    SafeNum = 0
  ElseIf IsNumeric(v) Then
    SafeNum = CDbl(v)
  Else
    s = Replace(CleanText(v), ",", "")
    If IsNumeric(s) Then SafeNum = CDbl(s) Else SafeNum = 0
  End If
End Function

Function SafeInt(ByVal v)
  SafeInt = CLng(Fix(SafeNum(v)))
End Function

Function RoundMoney(ByVal v)
  If Abs(v) < 0.0000001 Then RoundMoney = 0 Else RoundMoney = Sgn(v) * Int(Abs(v) * 100 + 0.5000001) / 100
End Function

Function FormatMoney(ByVal v)
  Dim r
  r = RoundMoney(v)
  If r = Fix(r) Then FormatMoney = CStr(CLng(r)) Else FormatMoney = FormatNumber(r, 2, -1, 0, 0)
End Function

Sub ParseYearMonth(ByVal v, ByRef outYear, ByRef outMonth)
  Dim s, re, matches
  outYear = 0 : outMonth = 0
  If IsEmpty(v) Or IsNull(v) Or (VarType(v) = vbError) Then Exit Sub
  If IsDate(v) Then
    outYear = Year(CDate(v)) : outMonth = Month(CDate(v))
    Exit Sub
  End If
  s = CleanText(v)
  If s = "" Then Exit Sub
  Set re = CreateObject("VBScript.RegExp")
  re.Pattern = "((?:19|20)\d{2})\s*[\.\-/年]\s*(\d{1,2})"
  Set matches = re.Execute(s)
  If matches.Count > 0 Then
    outYear = CInt(matches(0).SubMatches(0)) : outMonth = CInt(matches(0).SubMatches(1))
    If outMonth < 1 Or outMonth > 12 Then outYear = 0 : outMonth = 0
    Exit Sub
  End If
  re.Pattern = "^((?:19|20)\d{2})(\d{2})$"
  Set matches = re.Execute(s)
  If matches.Count > 0 Then
    outYear = CInt(matches(0).SubMatches(0)) : outMonth = CInt(matches(0).SubMatches(1))
    If outMonth < 1 Or outMonth > 12 Then outYear = 0 : outMonth = 0
  End If
End Sub

Function FormatYM(ByVal ym)
  Dim y, m
  y = (ym - 1) \ 12 : m = ym - y * 12
  FormatYM = CStr(y) & "." & Right("0" & CStr(m), 2)
End Function

Function FormatMonthRange(ByVal m1, ByVal m2)
  If m1 = m2 Then FormatMonthRange = CStr(m1) & "月" Else FormatMonthRange = CStr(m1) & "-" & CStr(m2) & "月"
End Function

Function GetColOpt(ByVal colMap, ByVal key)
  If colMap.Exists(key) Then GetColOpt = colMap(key) Else GetColOpt = 0
End Function

Function GetFirstColOpt(ByVal colMap, ByVal keys)
  Dim k
  GetFirstColOpt = 0
  For Each k In keys
    If colMap.Exists(k) Then
      GetFirstColOpt = colMap(k)
      Exit Function
    End If
  Next
End Function

Function ReadOptText(ByVal arr, ByVal r, ByVal colIdx)
  If colIdx > 0 Then ReadOptText = CleanText(arr(r, colIdx)) Else ReadOptText = ""
End Function

Function GetBriefNameOpt(ByVal bRec)
  If bRec Is Nothing Then GetBriefNameOpt = "" Else GetBriefNameOpt = bRec("name")
End Function

Function GetBriefHireOpt(ByVal bRec)
  If bRec Is Nothing Then GetBriefHireOpt = "" Else GetBriefHireOpt = bRec("hireRaw")
End Function

Function AppendNote(ByVal existing, ByVal piece)
  If existing = "" Then AppendNote = piece Else AppendNote = existing & "；" & piece
End Function

Function IIfStr(ByVal cond, ByVal a, ByVal b)
  If cond Then IIfStr = a Else IIfStr = b
End Function

Function MinInt(ByVal a, ByVal b)
  If a < b Then MinInt = a Else MinInt = b
End Function

Sub ShowAlert(ByVal msg, ByVal style, ByVal title)
  If nonInteractive Then
    WScript.Echo "[" & title & "] " & msg
  Else
    MsgBox msg, style, title
  End If
End Sub
