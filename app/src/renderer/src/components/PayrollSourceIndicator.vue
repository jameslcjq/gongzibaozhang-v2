<script setup lang="ts">
import { computed } from 'vue'
import { payrollSourceStatus, type PayrollSourceState } from './payrollSourceStatus'

const props = defineProps<PayrollSourceState>()
const status = computed(() => payrollSourceStatus(props))
</script>

<template>
  <span v-if="status" class="source-dot" :class="status.color" role="img"
    :aria-label="status.text" :title="status.text" />
</template>

<style scoped>
.source-dot {
  display: inline-block;
  vertical-align: middle;
  width: 8px;
  height: 8px;
  margin: 0 4px 2px 12px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 16%, transparent);
}
.green { color: #16a34a; }
.orange { color: #f59e0b; }
</style>
