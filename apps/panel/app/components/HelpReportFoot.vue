<script setup lang="ts">
/** The foot of each help page (#411): a way to report what the page didn't solve. */
const props = defineProps<{ page: string }>()
const report = useReportForm()
const reporting = useReporting()
</script>

<template>
  <div
    v-if="reporting.visible.value"
    class="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-default pt-4 text-sm text-muted"
    data-e2e="help-report"
  >
    <span>Still stuck, or is something on this page wrong?</span>
    <UButton
      :label="reporting.label.value"
      icon="i-lucide-message-square-warning"
      color="neutral"
      variant="outline"
      size="sm"
      @click="report.open({ kind: 'bug', text: `On the help page “${props.page}”: ` })"
    />
  </div>
</template>
