<script setup lang="ts">
/**
 * Report a problem or an idea (#410). People who may send reports choose where it goes: to
 * Flytower (private, with diagnostics and screenshots), a pre-filled GitHub issue, or the
 * clipboard. Everyone else tells an admin, who can take it further.
 */
import {
  FEEDBACK_KINDS,
  SCREENSHOT_BYTES,
  SCREENSHOT_MAX,
  SCREENSHOT_TYPES,
  TEXT_MAX,
  TITLE_MAX,
  githubIssueUrl,
  joinDiagnostics,
  reportText,
  type Diagnostics,
  type FeedbackKind,
  type SimilarIssue,
} from '#shared/feedback'

const { isOpen, prefill } = useReportForm()
const can = useCan()
const route = useRoute()
const toast = useToast()
const copy = useCopy()
const config = useRuntimeConfig().public
const repo = String(config.reportRepo)
const reporting = useReporting()
const toFlytower = computed(() => !!config.feedbackUrl && reporting.canReport.value)
const mayReport = computed(() => can('system.feedback'))
const heading = computed(() =>
  reporting.label.value === 'Report a problem'
    ? 'Report a problem or an idea'
    : 'Report a problem or an idea for Flytower',
)

const { data: health } = useFetch<PanelHealth>('/api/health', {
  key: 'palette-health',
  server: false,
})
const version = computed(() => health.value?.version ?? 'unknown')

const kind = ref<FeedbackKind>('bug')
const title = ref('')
const text = ref('')
const replyTo = ref('')
const screenshots = ref<File[]>([])
const reference = ref<string | null>(null)
const told = ref<number | null>(null)
const busy = ref(false)
/** Bumped whenever the similar issues are cleared, so a late answer can't bring them back. */
let searchSeq = 0
/** The page it's about: where the form was opened from. */
const page = ref('')

const kindItems = [
  { value: 'bug', label: FEEDBACK_KINDS.bug, description: 'An error, or something not working.' },
  { value: 'idea', label: FEEDBACK_KINDS.idea, description: 'Something Flytower could do.' },
]

// Start afresh each time it opens, from whatever opened it.
// What someone has written is kept in this browser until they send it or clear it, so closing
// the form (or the tab) loses nothing. Screenshots and diagnostics are gathered afresh.
const { state: auth } = useAuthState()
const draftKey = computed(() => `flytower:report-draft:${auth.value?.user?.id ?? 'anyone'}`)
interface SavedDraft {
  kind: FeedbackKind
  title: string
  text: string
  replyTo: string
  page: string
}
function readDraft(): SavedDraft | null {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey.value) ?? 'null') as SavedDraft | null
    return d && (d.kind === 'bug' || d.kind === 'idea') ? d : null
  } catch {
    return null
  }
}
function forgetDraft() {
  try {
    localStorage.removeItem(draftKey.value)
  } catch {
    // Storage refused (private window): nothing was kept.
  }
}
const hasContent = computed(
  () => !!(title.value.trim() || text.value.trim() || replyTo.value.trim()),
)
watch([kind, title, text, replyTo], () => {
  if (!isOpen.value) return
  // Once sent, the form is empty for the next one (FB-1002). Writing again starts a new
  // report, so the "sent" message goes and the buttons come back.
  if (reference.value || told.value !== null) {
    if (!hasContent.value) return
    reference.value = null
    told.value = null
  }
  try {
    if (!hasContent.value) localStorage.removeItem(draftKey.value)
    else {
      const d: SavedDraft = {
        kind: kind.value,
        title: title.value,
        text: text.value,
        replyTo: replyTo.value,
        page: page.value,
      }
      localStorage.setItem(draftKey.value, JSON.stringify(d))
    }
  } catch {
    // Storage refused or full: the form still works, it just won't be kept.
  }
})

watch(isOpen, (open) => {
  if (!open) return
  reference.value = null
  told.value = null
  screenshots.value = []
  similar.value = []
  searchSeq++
  const start = prefill.value
  // Opened from an error or a crash, it starts from that; otherwise from the saved draft.
  const saved = start.title || start.text ? null : readDraft()
  kind.value = start.kind ?? saved?.kind ?? 'bug'
  title.value = start.title ?? saved?.title ?? ''
  text.value = start.text ?? saved?.text ?? ''
  replyTo.value = saved?.replyTo ?? ''
  page.value = saved?.page || (route.fullPath.split('#')[0] ?? '')
  void loadDiagnostics()
  void loadMods(prefill.value.crashed)
})

/** Empties the fields for a fresh report, leaving any "sent" message on screen. */
function emptyFields() {
  kind.value = 'bug'
  title.value = ''
  text.value = ''
  replyTo.value = ''
  screenshots.value = []
  similar.value = []
  searchSeq++
  page.value = route.fullPath.split('#')[0] ?? ''
  forgetDraft()
  void loadDiagnostics()
  // A fresh start, so not about the crash any more: the question and its picker go together.
  prefill.value = {}
  void loadMods()
}

/** Empties the form and forgets the saved draft. */
function clearForm() {
  reference.value = null
  told.value = null
  emptyFields()
}

// ------------------------------------------------------------------ after a crash

/** The crashed server's mods and plugins that have a page to report on. */
const mods = ref<{ label: string; value: string }[]>([])
const suspect = ref<string | undefined>()
async function loadMods(server?: string) {
  mods.value = []
  suspect.value = undefined
  if (!server) return
  const listing = await $fetch<{
    items: { title: string; kind: string; page: string | null }[]
  }>(`/api/servers/${encodeURIComponent(server)}/content`).catch(() => null)
  mods.value = (listing?.items ?? [])
    .filter((i) => i.kind !== 'datapack')
    .map((i) => ({ label: i.title, value: i.page ?? '' }))
    .filter((i) => i.value)
    .sort((a, b) => a.label.localeCompare(b.label))
}

// ------------------------------------------------------------------ diagnostics

interface Section {
  id: string
  title: string
  text: string
  on: boolean
}
const sections = ref<Section[]>([])
const diagnosticsState = ref<'idle' | 'loading' | 'ready' | 'missing'>('idle')

async function loadDiagnostics() {
  if (!mayReport.value) return
  diagnosticsState.value = 'loading'
  const server = route.path.startsWith('/servers/') ? String(route.params.name ?? '') : ''
  try {
    const d = await $fetch<Diagnostics>('/api/feedback/diagnostics', {
      query: diagnosticsQuery({
        kind: kind.value,
        server,
        page: page.value,
      }),
    })
    sections.value = d.sections.map((s) => ({
      id: s.id,
      title: s.title,
      text: s.text,
      on: s.defaultOn,
    }))
    diagnosticsState.value = 'ready'
  } catch {
    sections.value = []
    diagnosticsState.value = 'missing'
  }
}
watch(kind, () => {
  if (isOpen.value && !sections.value.length) {
    void loadDiagnostics()
  }
})

const diagnostics = computed(() => (mayReport.value ? joinDiagnostics(sections.value) : ''))

// ------------------------------------------------------------------ similar issues

const similar = ref<SimilarIssue[]>([])
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(title, (q) => {
  clearTimeout(searchTimer)
  if (q.trim().length < 4) {
    similar.value = []
    searchSeq++
    return
  }
  // Only once typing pauses: each search may go to GitHub.
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq
    const res = await $fetch<{ issues: SimilarIssue[] }>('/api/feedback/similar', {
      query: { q },
    }).catch(() => ({ issues: [] }))
    if (seq === searchSeq) similar.value = res.issues
  }, 700)
})
onScopeDispose(() => clearTimeout(searchTimer))

// ------------------------------------------------------------------ sending

const draft = computed(() => ({
  kind: kind.value,
  title: title.value,
  text: text.value,
  page: page.value,
  version: version.value,
  diagnostics: diagnostics.value,
}))
const ready = computed(() => !!title.value.trim() && !!text.value.trim())

function onReject(files: File[]) {
  toast.add({
    title: `Only PNG or JPEG screenshots, up to ${SCREENSHOT_MAX}`,
    description: files.map((f) => f.name).join(', '),
    color: 'warning',
  })
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

async function sendToFlytower() {
  const shots = screenshots.value.slice(0, SCREENSHOT_MAX)
  const tooBig = shots.find((f) => f.size > SCREENSHOT_BYTES)
  if (tooBig) {
    toast.add({ title: `${tooBig.name} is over 2 MB`, color: 'error' })
    return
  }
  if (shots.some((f) => !(SCREENSHOT_TYPES as readonly string[]).includes(f.type))) {
    onReject(shots)
    return
  }
  busy.value = true
  try {
    const res = await $fetch<{ reference: string }>('/api/feedback/send', {
      method: 'POST',
      body: {
        kind: draft.value.kind,
        title: draft.value.title,
        text: draft.value.text,
        page: draft.value.page,
        diagnostics: draft.value.diagnostics,
        replyTo: replyTo.value.trim(),
        screenshots: await Promise.all(
          shots.map(async (f) => ({ type: f.type, data: await base64(f) })),
        ),
      },
    })
    reference.value = res.reference
    emptyFields()
  } catch (err) {
    toast.add({
      title: "Couldn't send the report",
      description: errorMessage(err),
      color: 'error',
    })
  } finally {
    busy.value = false
  }
}

async function tellAdmin() {
  busy.value = true
  try {
    const res = await $fetch<{ reached: number }>('/api/feedback/tell', {
      method: 'POST',
      body: {
        kind: draft.value.kind,
        title: draft.value.title,
        text: draft.value.text,
        page: draft.value.page,
      },
    })
    told.value = res.reached
    emptyFields()
  } catch (err) {
    toast.add({ title: "Couldn't tell an admin", description: errorMessage(err), color: 'error' })
  } finally {
    busy.value = false
  }
}

async function openOnGitHub() {
  const { url, clipboard } = githubIssueUrl(repo, draft.value)
  if (clipboard) {
    // Copy first: the new tab takes focus, and the clipboard needs this one to have it.
    const diagnosticsOnly = clipboard.what === 'diagnostics'
    await copy(clipboard.text, diagnosticsOnly ? 'Diagnostics' : 'Report')
    toast.add({
      title: diagnosticsOnly
        ? 'Paste the diagnostics into the issue'
        : 'Paste the report into the issue',
      description: diagnosticsOnly
        ? 'They were too long for the link, so they’re on your clipboard.'
        : 'It was too long for the link, so it’s on your clipboard.',
      icon: 'i-lucide-clipboard',
    })
  }
  window.open(url, '_blank', 'noopener')
}

function copyText() {
  void copy(reportText(draft.value), 'Report')
}

function errorMessage(err: unknown) {
  const e = err as { data?: { statusMessage?: string; message?: string } }
  return e.data?.statusMessage ?? e.data?.message ?? 'Try again in a moment.'
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :title="heading"
    :description="
      mayReport
        ? 'Choose where it goes once you’ve written it. Nothing is sent until you press a button.'
        : 'Tell the people who look after this panel. They can pass it on to Flytower.'
    "
    :ui="{ content: 'sm:max-w-2xl' }"
    data-e2e="report-form"
  >
    <template #body>
      <div class="space-y-5">
        <URadioGroup
          v-model="kind"
          :items="kindItems"
          :disabled="busy"
          variant="card"
          orientation="horizontal"
          :ui="{ fieldset: 'grid gap-2 sm:grid-cols-2' }"
          data-e2e="report-kind"
        />

        <UAlert
          v-if="prefill.crashed && kind === 'bug' && !reference && told === null"
          color="info"
          variant="subtle"
          icon="i-lucide-puzzle"
          title="Does a mod or plugin look at fault?"
          description="If the crash report names one, its makers are the ones who can fix it: report it on their page first. Report it here if it looks like Flytower’s doing, or you can’t tell."
          data-e2e="report-crash-mods"
        >
          <template v-if="mods.length" #actions>
            <USelectMenu
              v-model="suspect"
              :items="mods"
              value-key="value"
              placeholder="Pick the mod or plugin"
              class="w-60"
            />
            <UButton
              v-if="suspect"
              :to="suspect"
              target="_blank"
              label="Open its page"
              icon="i-lucide-external-link"
              color="info"
              variant="outline"
            />
          </template>
        </UAlert>
        <UAlert
          v-if="reference"
          color="success"
          variant="subtle"
          icon="i-lucide-circle-check"
          :title="`Sent. Your reference is ${reference}.`"
          description="Flytower’s maintainers read every report. It’s in Activity too, with its reference."
          data-e2e="report-sent"
        />
        <UAlert
          v-else-if="told !== null"
          :color="told ? 'success' : 'warning'"
          variant="subtle"
          :icon="told ? 'i-lucide-circle-check' : 'i-lucide-bell-off'"
          :title="told ? 'Sent to the admins' : 'No admin will be notified'"
          :description="
            told
              ? 'It went to their notifications. They may come back to you to ask more.'
              : 'It’s in Activity, but no admin has their own notifications set up for this yet, so tell one directly too.'
          "
          data-e2e="report-told"
        />

        <UFormField label="Title" required>
          <UInput
            v-model="title"
            :maxlength="TITLE_MAX"
            :disabled="busy"
            class="w-full"
            :placeholder="
              kind === 'bug' ? 'Backups page won’t load' : 'Let me pick a backup time per server'
            "
            data-e2e="report-title"
          />
        </UFormField>

        <div v-if="similar.length" class="rounded-md border border-default p-3">
          <p class="mb-2 text-sm text-muted">
            These open issues might be the same thing. Adding to one helps more than a new one.
          </p>
          <ul class="space-y-1 text-sm" data-e2e="report-similar">
            <li v-for="i in similar" :key="i.number">
              <ULink :to="i.url" target="_blank" class="text-primary hover:underline">
                #{{ i.number }} {{ i.title }}
              </ULink>
            </li>
          </ul>
        </div>

        <UFormField
          :label="kind === 'bug' ? 'What happened' : 'Your idea'"
          :description="
            kind === 'bug'
              ? 'What you did, what you saw, and what you expected instead.'
              : 'The problem it solves, and who it helps.'
          "
          required
        >
          <UTextarea
            v-model="text"
            :maxlength="TEXT_MAX"
            :disabled="busy"
            :rows="5"
            autoresize
            class="w-full"
            data-e2e="report-text"
          />
        </UFormField>

        <section v-if="mayReport" class="space-y-3" data-e2e="report-diagnostics">
          <div>
            <h3 class="text-sm font-semibold">Diagnostics</h3>
            <p class="text-sm text-muted">
              Scrubbed on this server first: addresses, emails, secrets, players and server names
              are replaced. Read them, edit anything, and switch off what you’d rather keep.
            </p>
          </div>
          <p v-if="diagnosticsState === 'loading'" class="text-sm text-muted">
            Gathering diagnostics…
          </p>
          <p v-else-if="diagnosticsState === 'missing'" class="text-sm text-muted">
            No diagnostics are available right now. You can still send the report.
          </p>
          <div v-for="s in sections" :key="s.id" class="space-y-2">
            <USwitch v-model="s.on" :label="s.title" :data-e2e="`report-section-${s.id}`" />
            <UTextarea
              v-if="s.on"
              v-model="s.text"
              :rows="4"
              autoresize
              :maxrows="12"
              class="w-full font-mono text-xs"
            />
          </div>
        </section>

        <template v-if="toFlytower && !reference">
          <UFormField
            label="Screenshots"
            :description="`Up to ${SCREENSHOT_MAX}, PNG or JPEG, 2 MB each. Only sent to Flytower, not to GitHub.`"
          >
            <UFileUpload
              v-model="screenshots"
              :disabled="busy"
              multiple
              accept="image/png,image/jpeg"
              layout="list"
              label="Drop screenshots here"
              class="w-full"
              @reject="onReject"
            />
          </UFormField>
          <UFormField
            label="Email for a reply"
            description="Optional. Only Flytower’s maintainers see it, to ask you more."
          >
            <UInput
              v-model="replyTo"
              type="email"
              class="w-full"
              autocomplete="email"
              :disabled="busy"
            />
          </UFormField>
        </template>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-end gap-2">
        <UTooltip text="Clear form" :content="{ side: 'top' }" class="me-auto">
          <UButton
            icon="i-lucide-eraser"
            color="neutral"
            variant="ghost"
            aria-label="Clear the form"
            :disabled="!hasContent && !screenshots.length"
            data-e2e="report-clear"
            @click="clearForm"
          />
        </UTooltip>
        <UButton
          label="Copy as text"
          icon="i-lucide-copy"
          color="neutral"
          variant="ghost"
          :disabled="!ready"
          data-e2e="report-copy"
          @click="copyText"
        />
        <UButton
          v-if="reporting.offered.value"
          label="Open on GitHub"
          icon="i-lucide-external-link"
          color="neutral"
          variant="outline"
          :disabled="!ready"
          data-e2e="report-github"
          @click="openOnGitHub"
        />
        <UButton
          v-if="toFlytower"
          label="Send to Flytower"
          icon="i-lucide-send"
          :loading="busy"
          :disabled="!ready || !!reference"
          data-e2e="report-send"
          @click="sendToFlytower"
        />
        <UButton
          v-else-if="!mayReport"
          label="Tell an admin"
          icon="i-lucide-bell"
          :loading="busy"
          :disabled="!ready || told !== null"
          data-e2e="report-tell"
          @click="tellAdmin"
        />
      </div>
    </template>
  </UModal>
</template>
