import type { FeedbackKind } from '#shared/feedback'

/** What another part of the panel can start a report with (an error toast, a crash, #411). */
export interface ReportPrefill {
  kind?: FeedbackKind
  title?: string
  text?: string
}

/**
 * The report form (#410): whether it's open, and what it starts with. One form for the whole
 * panel, opened from the sidebar, search, or anywhere that calls `open()`.
 */
export function useReportForm() {
  const isOpen = useState('report-form-open', () => false)
  const prefill = useState<ReportPrefill>('report-form-prefill', () => ({}))
  function open(start: ReportPrefill = {}) {
    prefill.value = start
    isOpen.value = true
  }
  return { isOpen, prefill, open }
}
