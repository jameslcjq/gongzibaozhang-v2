import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { notifySyncDataChanged, watchSyncDataRefresh } from '../../src/renderer/src/syncDataRefresh'

describe('同步后的发票列表刷新', () => {
  it('工资工作表外壳订阅同步刷新信号', () => {
    const source = readFileSync(resolve('src/renderer/src/App.vue'), 'utf8')
    expect(source).toContain("import { watchSyncDataRefresh } from './syncDataRefresh'")
    expect(source).toMatch(/watchSyncDataRefresh\([\s\S]*showWorksheetGroup\.value[\s\S]*loadRecords\(\)/)
  })

  it('同步报账后更新可见登记列表，已报列表切回时读取同一批状态', async () => {
    const scope = effectScope()
    const invoiceActive = ref(true)
    let database = [{ id: 1, status: '待报销' }]
    let pending = [...database]
    let archived: typeof database = []
    const refreshPending = vi.fn(async () => { pending = database.filter(row => row.status === '待报销') })
    const refreshArchived = vi.fn(async () => { archived = database.filter(row => row.status === '已报销') })
    scope.run(() => {
      watchSyncDataRefresh(() => invoiceActive.value, refreshPending, vi.fn())
      watchSyncDataRefresh(() => !invoiceActive.value, refreshArchived, vi.fn())
    })
    database = [{ id: 1, status: '已报销' }]
    notifySyncDataChanged()
    await nextTick()
    expect(pending).toEqual([])
    expect(refreshArchived).not.toHaveBeenCalled()
    invoiceActive.value = false
    await nextTick()
    expect(archived).toEqual(database)
    // 另一端反报账后，同步会刷新已报列表；切回登记页也必须重读。
    database = [{ id: 1, status: '待报销' }]
    notifySyncDataChanged()
    await nextTick()
    expect(archived).toEqual([])
    invoiceActive.value = true
    await nextTick()
    expect(pending).toEqual(database)
    scope.stop()
    notifySyncDataChanged()
    await nextTick()
    expect(refreshPending).toHaveBeenCalledTimes(2)
  })
  it('刷新失败交给界面提示，后续同步仍能刷新', async () => {
    const scope = effectScope()
    const error = new Error('读取失败')
    const refresh = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(undefined)
    const onError = vi.fn()
    scope.run(() => watchSyncDataRefresh(() => true, refresh, onError))
    notifySyncDataChanged()
    await nextTick()
    expect(onError).toHaveBeenCalledWith(error)
    notifySyncDataChanged()
    await nextTick()
    expect(refresh).toHaveBeenCalledTimes(2)
    scope.stop()
  })
})
