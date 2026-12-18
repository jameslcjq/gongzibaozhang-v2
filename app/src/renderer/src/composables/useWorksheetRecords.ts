import type { ComputedRef, Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { WorksheetMeta, WorksheetRecord, WorksheetRecordValue } from '@shared/types'

export function useWorksheetRecords(deps: {
  selectedWorksheet: ComputedRef<WorksheetMeta | null | undefined>
  selectedWorksheetId: Ref<string>
  activeView: Ref<string>
  recordDialogMode: Ref<'create' | 'edit'>
  recordDialogInitial: Ref<WorksheetRecord | undefined>
  editingRecordId: Ref<number | null>
  recordDialogVisible: Ref<boolean>
  recordSaving: Ref<boolean>
  activeRetirementTransferRunning: Ref<boolean>
  monthlyPayrollRefreshKey: Ref<number>
  displayWorksheetName: (name: string) => string
  loadRecords: () => Promise<void>
}) {
  function openCreateDialog() {
    if (!deps.selectedWorksheet.value) return
    deps.recordDialogMode.value = 'create'
    deps.recordDialogInitial.value = undefined
    deps.editingRecordId.value = null
    deps.recordDialogVisible.value = true
  }

  function changeView(viewName: string) {
    deps.activeView.value = viewName
  }

  function openEditDialog(record: WorksheetRecord) {
    if (!deps.selectedWorksheet.value) return
    deps.recordDialogMode.value = 'edit'
    deps.recordDialogInitial.value = record
    deps.editingRecordId.value = typeof record.id === 'number' ? record.id : Number(record.id)
    deps.recordDialogVisible.value = true
  }

  function notifyLocalSalaryWorksheetChanged() {
    deps.monthlyPayrollRefreshKey.value += 1
  }

  async function onWorksheetRefresh() {
    notifyLocalSalaryWorksheetChanged()
    await deps.loadRecords()
  }

  async function submitRecord(values: Record<string, WorksheetRecordValue>) {
    if (!deps.selectedWorksheetId.value) return
    deps.recordSaving.value = true
    try {
      if (deps.recordDialogMode.value === 'create') {
        await window.salaryApi.createWorksheetRecord(deps.selectedWorksheetId.value, values)
        ElMessage.success('已新增')
      } else if (deps.editingRecordId.value !== null) {
        await window.salaryApi.updateWorksheetRecord(
          deps.selectedWorksheetId.value,
          deps.editingRecordId.value,
          values
        )
        ElMessage.success('已更新')
      }
      deps.recordDialogVisible.value = false
      notifyLocalSalaryWorksheetChanged()
      await deps.loadRecords()
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      deps.recordSaving.value = false
    }
  }

  async function deleteRecord(record: WorksheetRecord) {
    if (!deps.selectedWorksheetId.value) return
    const recordId = typeof record.id === 'number' ? record.id : Number(record.id)
    if (!recordId) return

    try {
      await ElMessageBox.confirm('确定删除该条记录吗？', '删除确认', {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消'
      })
    } catch {
      return
    }

    try {
      await window.salaryApi.deleteWorksheetRecord(deps.selectedWorksheetId.value, recordId)
      ElMessage.success('已删除')
      notifyLocalSalaryWorksheetChanged()
      await deps.loadRecords()
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '删除失败')
    }
  }

  async function deleteRecords(recordIds: number[]) {
    if (!deps.selectedWorksheetId.value || recordIds.length === 0) return

    try {
      await ElMessageBox.confirm(`确定删除选中的 ${recordIds.length} 条记录吗？`, '批量删除', {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消'
      })
    } catch {
      return
    }

    try {
      const result = await window.salaryApi.deleteWorksheetRecords(
        deps.selectedWorksheetId.value,
        recordIds
      )
      ElMessage.success(`已删除 ${result.affectedRows} 条`)
      notifyLocalSalaryWorksheetChanged()
      await deps.loadRecords()
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '批量删除失败')
    }
  }

  async function batchUpdateRecords(payload: { recordIds: number[]; column: string; value: string }) {
    const worksheetId = deps.selectedWorksheetId.value
    if (!worksheetId || payload.recordIds.length === 0 || !payload.column) return
    let updated = 0
    let failed = false
    try {
      for (const recordId of payload.recordIds) {
        await window.salaryApi.updateWorksheetRecord(worksheetId, recordId, {
          [payload.column]: payload.value
        })
        updated += 1
      }
      ElMessage.success(`已批量更新 ${updated} 行的「${payload.column}」`)
    } catch (err) {
      failed = true
      const detail = err instanceof Error ? err.message : '批量更新失败'
      ElMessage.error(
        updated > 0
          ? `批量更新中断（已更新 ${updated}/${payload.recordIds.length} 行）：${detail}`
          : detail
      )
    } finally {
      if (updated > 0) {
        notifyLocalSalaryWorksheetChanged()
      }
      if (updated > 0 || failed) {
        await deps.loadRecords()
      }
    }
  }

  async function retireActiveEmployee(record: WorksheetRecord) {
    if (deps.activeRetirementTransferRunning.value) return
    if (deps.selectedWorksheet.value?.name !== '在职工资') return
    const recordId = typeof record.id === 'number' ? record.id : Number(record.id)
    if (!recordId) return

    deps.activeRetirementTransferRunning.value = true
    try {
      const preview = await window.salaryApi.previewActiveRetirementTransfer(recordId)
      if (!preview.canApply) {
        ElMessage.error(preview.message || '该人员暂不能转入退休工资')
        return
      }

      const personLabel = preview.name ? `${preview.name}（${preview.idCard}）` : preview.idCard
      const batchText = preview.batches.length > 0 ? preview.batches.join('、') : '未记录批次'
      try {
        await ElMessageBox.confirm(
          `确定将 ${personLabel} 转入退休工资吗？\n将转移在职工资全部 ${preview.activeRowCount} 条批次记录：${batchText}。\n转入退休工资前会把退休工资金额字段清零，原在职工资记录将删除。`,
          '转入退休工资',
          {
            type: 'warning',
            confirmButtonText: '转入退休',
            cancelButtonText: '取消'
          }
        )
      } catch {
        return
      }

      const result = await window.salaryApi.retireActiveEmployee(recordId)
      ElMessage.success(
        `已转入退休工资 ${result.insertedRows} 条，删除在职工资 ${result.deletedRows} 条，更新人员状态 ${result.statusUpdatedRows} 行`
      )
      notifyLocalSalaryWorksheetChanged()
      await deps.loadRecords()
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '转入退休工资失败')
    } finally {
      deps.activeRetirementTransferRunning.value = false
    }
  }

  async function clearCurrentWorksheet() {
    if (!deps.selectedWorksheet.value) return
    const name = deps.displayWorksheetName(deps.selectedWorksheet.value.name)

    try {
      await ElMessageBox.confirm(
        `确定清空「${name}」表的所有数据吗？此操作不可撤销。`,
        '清空本表',
        { type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消' }
      )
    } catch {
      return
    }

    try {
      const result = await window.salaryApi.clearWorksheet(deps.selectedWorksheet.value.worksheetId)
      ElMessage.success(`已清空 ${result.affectedRows} 行`)
      notifyLocalSalaryWorksheetChanged()
      await deps.loadRecords()
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '清空失败')
    }
  }

  async function exportCurrentWorksheet() {
    if (!deps.selectedWorksheet.value) return
    try {
      const result = await window.salaryApi.exportWorksheet(
        deps.selectedWorksheet.value.worksheetId,
        deps.activeView.value
      )
      if (!result) return
      ElMessage.success(`已导出 ${result.rowCount} 行：${result.filePath}`)
    } catch (err) {
      ElMessage.error(err instanceof Error ? err.message : '导出失败')
    }
  }

  return {
    openCreateDialog,
    changeView,
    openEditDialog,
    notifyLocalSalaryWorksheetChanged,
    onWorksheetRefresh,
    submitRecord,
    deleteRecord,
    deleteRecords,
    batchUpdateRecords,
    retireActiveEmployee,
    clearCurrentWorksheet,
    exportCurrentWorksheet
  }
}
