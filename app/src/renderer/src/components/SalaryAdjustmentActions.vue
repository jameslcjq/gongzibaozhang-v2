<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'

/**
 * 工资表格工具栏上的调整入口：退休工资「调整房补」。
 * （在职工资「年度调资」已移至工资业务侧栏「乡镇补贴」下方独立入口。）
 */
const RetireeHousingPanel = defineAsyncComponent(() => import('./RetireeHousingPanel.vue'))

const props = defineProps<{ worksheetName: string }>()
const emit = defineEmits<{ changed: [] }>()

const kind = computed(() => (props.worksheetName === '退休工资' ? 'housing' : null))
const label = '调整房补'
const pickTitle = '选择人员明细导出（退休人员待遇明细）'
const pickHint =
  '请选择「人员明细导出」表格（退休人员待遇明细）。选好后右侧列出新的住房补贴核算结果，勾选后再写入。'
const drawerTitle = '调整退休房补'

const hintVisible = ref(false)
const visible = ref(false)
const filePath = ref('')
const picking = ref(false)

async function start(): Promise<void> {
  hintVisible.value = false
  picking.value = true
  try {
    const picked = await window.salaryApi.chooseAnnualAdjustmentFiles({ title: pickTitle, multi: false })
    if (!picked?.length) return
    filePath.value = picked[0].filePath
    visible.value = true
  } finally {
    picking.value = false
  }
}
</script>

<template>
  <template v-if="kind">
    <el-popover v-model:visible="hintVisible" trigger="click" placement="bottom-start" :width="340">
      <template #reference>
        <el-button type="primary" plain :loading="picking">{{ label }}</el-button>
      </template>
      <p class="pick-hint">{{ pickHint }}</p>
      <div class="pick-hint-actions">
        <el-button size="small" @click="hintVisible = false">取消</el-button>
        <el-button size="small" type="primary" @click="start">选择文件</el-button>
      </div>
    </el-popover>
    <el-drawer v-model="visible" :title="drawerTitle" size="72%" append-to-body destroy-on-close>
      <RetireeHousingPanel :file-path="filePath" @changed="emit('changed')" />
    </el-drawer>
  </template>
</template>

<style scoped>
.pick-hint {
  margin: 0 0 10px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
}
.pick-hint-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
