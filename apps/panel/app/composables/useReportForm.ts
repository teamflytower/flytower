import type { FeedbackKind } from '#shared/feedback'

/** What another part of the panel can start a report with (an error toast, a crash, #411). */
export interface ReportPrefill {
  kind?: FeedbackKind
  title?: string
  text?: string
  /** A server that crashed: the form asks first whether one of its mods looks at fault. */
  crashed?: string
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

/**
 * Who sees Report a problem, and what it's called (#411). People who may send reports see it
 * while reporting is switched on; everyone else always can, to tell an admin. A panel with its
 * own name says it's Flytower being reported on.
 */
export function useReporting() {
  const can = useCan()
  const { state } = useAuthState()
  const brandName = useBrandName()
  const mayReport = computed(() => can('system.feedback'))
  const offered = computed(() => state.value?.reportsOffered !== false)
  return {
    /** Sends to Flytower or GitHub: has the permission, and reporting is on. */
    canReport: computed(() => mayReport.value && offered.value),
    /** Tells an admin instead. */
    canTell: computed(() => !!state.value?.user && !mayReport.value),
    visible: computed(() => (mayReport.value ? offered.value : !!state.value?.user)),
    offered,
    label: computed(() =>
      brandName.value === 'Flytower' ? 'Report a problem' : 'Report a problem with Flytower',
    ),
  }
}
