<script setup lang="ts">
import { computed } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import { getPageTip } from './pageTips'

const props = defineProps<{
  /** pageTips.ts 里的键。取不到内容时整个按钮不渲染，不会留下点开是空的入口。 */
  tipKey: string
  /** 按钮文字，默认「操作流程」。 */
  label?: string
}>()

const tip = computed(() => getPageTip(props.tipKey))
</script>

<template>
  <el-popover
    v-if="tip"
    placement="bottom-start"
    trigger="click"
    :width="460"
    popper-class="page-tips-popover"
  >
    <template #reference>
      <button class="page-tips-btn" type="button">
        <el-icon><QuestionFilled /></el-icon>
        <span>{{ label || '操作流程' }}</span>
      </button>
    </template>

    <div class="page-tips">
      <strong class="page-tips__title">{{ tip.title }}</strong>
      <dl class="page-tips__list">
        <div v-for="item in tip.items" :key="item.heading" class="page-tips__item">
          <dt>{{ item.heading }}</dt>
          <dd v-if="item.body">{{ item.body }}</dd>
        </div>
      </dl>
    </div>
  </el-popover>
</template>

<style scoped>
.page-tips-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-3);
  font: inherit;
  font-size: 12.5px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.12s, border-color 0.12s, background 0.12s;
}

.page-tips-btn:hover {
  color: var(--primary-text);
  border-color: var(--primary);
  background: var(--primary-soft);
}

.page-tips-btn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

.page-tips-btn .el-icon {
  font-size: 14px;
}
</style>

<style>
/* 把按钮放在工具栏/标题栏中间的一层包裹。父级都是 justify-content: space-between
   的 flex（monthly-header / watch-bar / travel-toolbar），这一层吃掉中间的剩余空间
   并把按钮居中。样式写在这里而不是各页，三处才不会各抄一份。 */
.page-tips-slot {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  align-self: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
}

/* popover 内容挂在 body 上，不能用 scoped。 */
.page-tips-popover .page-tips__title {
  display: block;
  font-size: 13.5px;
  color: var(--text);
  margin-bottom: 8px;
}

.page-tips-popover .page-tips__list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.page-tips-popover .page-tips__item dt {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
}

.page-tips-popover .page-tips__item dd {
  margin: 2px 0 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-3);
  /* md 里的空行分段在这里显示为换行。 */
  white-space: pre-line;
}
</style>
