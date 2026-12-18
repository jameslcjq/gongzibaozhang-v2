<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { SystemPrintFont } from '../../../shared/types'
import { PRINT_FONT_SAMPLE, reportFontCss } from '../../../shared/reportPrintSettings'
import { loadSystemPrintFonts } from '../printing/systemPrintFonts'

const props = defineProps<{ modelValue: string; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; change: [value: string] }>()
const fonts = ref<SystemPrintFont[]>([])
const loading = ref(false)
const loaded = ref(false)
const error = ref('')
const missing = computed(() => loaded.value && Boolean(props.modelValue) && !fonts.value.some((font) => font.family.toLocaleLowerCase('en-US') === props.modelValue.toLocaleLowerCase('en-US')))
const sampleStyle = computed(() => props.modelValue ? { fontFamily: reportFontCss(props.modelValue) } : {})

async function refresh(forceRefresh = true): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    fonts.value = await loadSystemPrintFonts(forceRefresh)
    loaded.value = true
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally { loading.value = false }
}

function selectFont(value: string): void {
  emit('update:modelValue', value)
  emit('change', value)
}

onMounted(() => { void refresh(false) })
</script>

<template>
  <div class="system-print-font">
    <div class="font-controls">
      <el-select :model-value="modelValue" :disabled="disabled" :loading="loading" filterable placeholder="模板默认字体" aria-label="中文打印字体" @update:model-value="selectFont">
        <el-option label="模板默认字体" value="" />
        <el-option v-if="missing" :label="`${modelValue}（本机不可用）`" :value="modelValue" disabled />
        <el-option v-for="font in fonts" :key="font.family" :label="font.displayName === font.family ? font.displayName : `${font.displayName} · ${font.family}`" :value="font.family" />
      </el-select>
      <el-button :disabled="disabled" :loading="loading" size="small" @click="refresh()">刷新字体</el-button>
    </div>
    <span v-if="error" class="font-error" role="alert">{{ error }}</span>
    <span v-else-if="missing" class="font-error" role="alert">所选字体在本机不可用，设置已保留；请重新选择后打印。</span>
    <span v-else-if="loaded && !fonts.length" class="font-note">本机未检测到支持常用中文的字体；可保持模板默认，或安装字体后刷新。</span>
    <span v-else class="font-sample" :style="sampleStyle">{{ PRINT_FONT_SAMPLE }}</span>
  </div>
</template>

<style scoped>
.system-print-font { display: inline-flex; flex-direction: column; gap: 3px; min-width: 260px; max-width: 460px; vertical-align: top; }
.font-controls { display: flex; align-items: center; gap: 6px; }
.font-controls .el-select { width: 245px; }
.font-sample { font-size: 13px; color: var(--el-text-color-regular); line-height: 1.4; }
.font-error { color: var(--el-color-danger); font-size: 12px; line-height: 1.4; white-space: normal; }
.font-note { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; white-space: normal; }
@media print { .system-print-font { display: none !important; } }
</style>
