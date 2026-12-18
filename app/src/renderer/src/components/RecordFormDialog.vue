<script setup lang="ts">
import { getLocalWorksheetColumns } from '@shared/worksheetColumns'
import { computed, reactive, watch } from 'vue'
import type { WorksheetField, WorksheetRecord, WorksheetRecordValue } from '@shared/types'

const props = defineProps<{
  modelValue: boolean
  worksheetName: string
  fields: WorksheetField[]
  initialValues?: WorksheetRecord
  mode: 'create' | 'edit'
  saving?: boolean
}>()

const emit = defineEmits<{
  (event: 'update:modelValue', value: boolean): void
  (event: 'submit', values: Record<string, WorksheetRecordValue>): void
}>()

const formState = reactive<{ values: Record<string, WorksheetRecordValue> }>({ values: {} })

const visibleFields = computed(() =>
  props.fields
    .map((field, index) => ({ ...field, displayOrder: field.displayOrder ?? index }))
    .filter((field) => !field.hidden)
    .sort((left, right) => (left.displayOrder ?? 0) - (right.displayOrder ?? 0))
)

const localColumnNames = computed(() => new Map(
  getLocalWorksheetColumns(props.fields).map((column) => [column.field.fieldId, column.columnName])
))

watch(
  () => props.modelValue,
  (visible) => {
    if (!visible) return
    formState.values = {}
    for (const field of props.fields) {
      const columnName = localColumnNames.value.get(field.fieldId) ?? field.fieldId
      const initial = props.initialValues?.[columnName]
      formState.values[columnName] = initial ?? null
    }
  },
  { immediate: true }
)

function close() {
  emit('update:modelValue', false)
}

function submit() {
  const cleaned: Record<string, WorksheetRecordValue> = {}
  for (const [key, value] of Object.entries(formState.values)) {
    cleaned[key] = value === '' ? null : value
  }
  emit('submit', cleaned)
}

function isNumericField(field: WorksheetField): boolean {
  return field.controlType === 6 || field.controlType === 31
}

function isIntegerNumericField(field: WorksheetField): boolean {
  return (
    field.name === '业务年度' ||
    field.name === '年度' ||
    field.name === '月份' ||
    field.name === '乡镇工作年限'
  )
}

function isReadOnlyFormulaField(field: WorksheetField): boolean {
  return field.controlType === 31 || field.controlType === 32 || field.controlType === 37 || field.controlType === 38
}

function fieldOptions(field: WorksheetField): string[] {
  return field.options?.filter((option) => option.trim()) ?? []
}

function hasOptions(field: WorksheetField): boolean {
  return fieldOptions(field).length > 0
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="mode === 'create' ? `新增 ${worksheetName}` : `编辑 ${worksheetName}`"
    width="900px"
    :close-on-click-modal="false"
    @update:model-value="close"
  >
    <el-form label-position="top" class="record-form-grid">
      <el-form-item v-for="field in visibleFields" :key="field.fieldId" :label="field.name">
        <el-select
          v-if="hasOptions(field)"
          v-model="(formState.values[localColumnNames.get(field.fieldId) ?? field.fieldId] as string)"
          clearable
          filterable
          style="width: 100%"
          :placeholder="field.desc || '请选择'"
        >
          <el-option
            v-for="option in fieldOptions(field)"
            :key="option"
            :label="option"
            :value="option"
          />
        </el-select>
        <el-input-number
          v-else-if="isNumericField(field)"
          v-model="(formState.values[localColumnNames.get(field.fieldId) ?? field.fieldId] as number)"
          :controls="false"
          :precision="isIntegerNumericField(field) ? 0 : 2"
          :disabled="isReadOnlyFormulaField(field)"
          style="width: 100%"
          :placeholder="field.desc"
        />
        <el-input
          v-else
          v-model="(formState.values[localColumnNames.get(field.fieldId) ?? field.fieldId] as string)"
          :placeholder="field.desc"
          clearable
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submit">保存</el-button>
    </template>
  </el-dialog>
</template>
