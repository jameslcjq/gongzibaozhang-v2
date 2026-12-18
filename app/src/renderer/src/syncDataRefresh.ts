import { ref, watch } from 'vue'

const syncDataRevision = ref(0)

/** 分块导入或增量同步即使部分失败，也可能已经提交业务数据。 */
export function notifySyncDataChanged(): void {
  syncDataRevision.value += 1
}

/** 工作台通过 v-show 保留页面：同步后刷新可见页，隐藏页切回时再读库。 */
export function watchSyncDataRefresh(
  active: () => boolean,
  refresh: () => Promise<unknown>,
  onError: (error: unknown) => void
) {
  return watch([active, syncDataRevision], ([visible]) => {
    if (visible) void refresh().catch(onError)
  })
}
