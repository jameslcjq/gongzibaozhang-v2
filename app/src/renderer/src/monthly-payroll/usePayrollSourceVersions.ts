import type { ComputedRef, Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { MonthlyPayrollSourceKind, MonthlyPayrollSourceVersion } from '@shared/types'
import { formatMoney, sourceKindText } from '../components/monthlyPayrollPageHelpers'
import { resolveMonthlyPayrollSourceVersion } from './sourceVersionSelection'

export function usePayrollSourceVersions(deps: {
  sourceVersions: Ref<MonthlyPayrollSourceVersion[]>
  switchingSourceVersionId: Ref<number | null>
  manuallySelectedSourceVersionIds: Ref<Partial<Record<MonthlyPayrollSourceKind, number>>>
  isSelectedMonthCurrent: ComputedRef<boolean>
  isSelectedMonthArchived: ComputedRef<boolean>
  refreshHistory: () => Promise<unknown>
}) {
  function currentSourceVersion(kind: MonthlyPayrollSourceKind): MonthlyPayrollSourceVersion | null {
    return deps.sourceVersions.value.find((item) => item.kind === kind && item.status === 'current') ?? null
  }

  function sourceVersionPath(version: MonthlyPayrollSourceVersion): string {
    return version.archivePath || version.filePath
  }

  function selectedSourceVersion(kind: MonthlyPayrollSourceKind): MonthlyPayrollSourceVersion | null {
    const selectedId = deps.manuallySelectedSourceVersionIds.value[kind]
    if (!selectedId) return null
    return deps.sourceVersions.value.find((item) => item.id === selectedId && item.kind === kind) ?? null
  }

  function isDetectedSourceReplaced(kind: MonthlyPayrollSourceKind, detectedPath?: string, detectedName?: string): boolean {
    const normalizedPath = detectedPath?.trim().toLowerCase() ?? ''
    const normalizedName = detectedName?.trim().toLowerCase() ?? ''
    if (!normalizedPath && !normalizedName) return false
    return deps.sourceVersions.value.some(
      (item) =>
        item.kind === kind &&
        item.status === 'replaced' &&
        ((normalizedPath && item.filePath.trim().toLowerCase() === normalizedPath) ||
          (!normalizedPath && normalizedName && item.fileName.trim().toLowerCase() === normalizedName))
    )
  }

  function effectiveSourcePath(kind: MonthlyPayrollSourceKind, detectedPath?: string): string | undefined {
    return resolveMonthlyPayrollSourceVersion({
      detectedValue: detectedPath,
      detectedReplaced: isDetectedSourceReplaced(kind, detectedPath),
      selectedVersion: selectedSourceVersion(kind),
      currentVersion: currentSourceVersion(kind),
      versionValue: sourceVersionPath
    })
  }

  function effectiveSourceName(kind: MonthlyPayrollSourceKind, detectedName?: string, detectedPath?: string): string | undefined {
    return resolveMonthlyPayrollSourceVersion({
      detectedValue: detectedName,
      detectedReplaced: isDetectedSourceReplaced(kind, detectedPath, detectedName),
      selectedVersion: selectedSourceVersion(kind),
      currentVersion: currentSourceVersion(kind),
      versionValue: (version) => version.fileName
    })
  }

  function sourceVersionHint(kind: MonthlyPayrollSourceKind, fallback: string, detectedPath?: string): string {
    const selectedVersion = selectedSourceVersion(kind)
    if (detectedPath && !selectedVersion && !isDetectedSourceReplaced(kind, detectedPath)) return fallback
    const version = selectedVersion ?? currentSourceVersion(kind)
    if (!version) return fallback
    return `当前有效版本：${version.fileName}，${version.rowCount} 行，合计 ${formatMoney(version.totalAmount)}`
  }

  function canSwitchSourceVersion(version: MonthlyPayrollSourceVersion): boolean {
    return version.status === 'replaced' && deps.isSelectedMonthCurrent.value && !deps.isSelectedMonthArchived.value
  }

  async function switchSourceVersion(version: MonthlyPayrollSourceVersion): Promise<void> {
    if (!canSwitchSourceVersion(version)) return
    try {
      await ElMessageBox.confirm(
        `切回 ${sourceKindText(version.kind)} 的历史版本后，本月已生成的工资报账记录会标记为过期，需要重新生成并重新推送。`,
        '切回源文件版本',
        {
          type: 'warning',
          confirmButtonText: '切回',
          cancelButtonText: '取消'
        }
      )
    } catch {
      return
    }

    deps.switchingSourceVersionId.value = version.id
    try {
      await window.salaryApi.setMonthlyPayrollSourceVersionCurrent(version.id)
      deps.manuallySelectedSourceVersionIds.value = {
        ...deps.manuallySelectedSourceVersionIds.value,
        [version.kind]: version.id
      }
      ElMessage.success('已切回源文件版本')
      await deps.refreshHistory()
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '切回失败')
    } finally {
      deps.switchingSourceVersionId.value = null
    }
  }

  return {
    currentSourceVersion,
    sourceVersionPath,
    selectedSourceVersion,
    isDetectedSourceReplaced,
    effectiveSourcePath,
    effectiveSourceName,
    sourceVersionHint,
    canSwitchSourceVersion,
    switchSourceVersion
  }
}
