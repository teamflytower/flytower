<script setup lang="ts">
import { serverUpdateCount } from '#shared/updates'
import { vitals } from '#shared/vitals'

useHead({ title: 'Servers' })
const { data: health } = await useFetch<PanelHealth>('/api/health')
const {
  data: servers,
  error,
  refresh,
  status: loadStatus,
} = await useFetch<Server[]>('/api/servers', { default: () => [] })
const live = useLiveStatuses()
const statusOf = (s: Server) => live.value[s.name] ?? s.status
const liveSleep = useLiveSleep()
const asleepOf = (s: Server) => (liveSleep.value ? !!liveSleep.value[s.name] : s.asleep)
const liveHealth = useLiveHealth()
const healthOf = (s: Server) => liveHealth.value[s.name] ?? s.health
const updates = useLiveUpdates()
const updatesOf = (s: Server) => serverUpdateCount(updates.value, s.name)
const when = (iso: string) => formatDateTime(iso)
const can = useCan()
const actionsFor = useServerActions(() => health.value?.agent?.ok ?? true)

/** Live tick time, memory and CPU for running servers, re-read when the clock moves on. */
const metrics = useLiveMetrics()
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
onMounted(() => (clock = setInterval(() => (now.value = Date.now()), 30_000)))
onBeforeUnmount(() => clearInterval(clock))
watch(metrics, () => (now.value = Date.now()))
const vitalsOf = (s: Server) => {
  const m = metrics.value[s.name]
  return m && statusOf(s) === 'active' ? vitals(m.points, m.limitMb, now.value) : null
}

/** Ways to start a first server, from an empty Servers page. */
const ways = [
  {
    title: 'Starter',
    description: 'Ready-made servers.',
    icon: 'i-lucide-package-open',
    to: '/servers/new',
  },
  {
    title: 'Blank',
    description: 'Pick everything yourself.',
    icon: 'i-lucide-pencil-ruler',
    to: '/servers/new/blank',
  },
  {
    title: 'Bring one in',
    description: 'Import a world or a server.',
    icon: 'i-lucide-folder-input',
    to: '/servers/import',
  },
]

/** A server's full charts, in a pop-up while the address has `?metrics=<server>`. */
const route = useRoute()
const router = useRouter()
const charted = computed(() =>
  servers.value.find((s) => s.name === String(route.query.metrics ?? '')),
)
function closeCharts() {
  const query = { ...route.query }
  delete query.metrics
  router.replace({ query })
}
</script>

<template>
  <UDashboardPanel id="servers">
    <template #header>
      <UDashboardNavbar title="Servers">
        <template #right>
          <HelpButton />
          <UButton
            v-if="can('servers.create')"
            icon="i-lucide-plus"
            label="New server"
            to="/servers/new"
            data-doc="servers.new"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UAlert
        v-if="health?.agent && !health.agent.ok"
        class="mb-6"
        color="warning"
        variant="subtle"
        icon="i-lucide-plug-zap"
        :title="
          'problem' in health.agent
            ? 'The system helper can\'t reach systemd'
            : 'The system helper isn\'t running'
        "
        :description="
          'problem' in health.agent
            ? 'Servers can\'t start until D-Bus runs. Run sudo apt install dbus, then restart.'
            : 'Servers can\'t start until it\'s back. Try restarting the machine.'
        "
      />
      <!-- A failed load isn't an empty panel, so it says so and offers another go. -->
      <UEmpty
        v-if="error"
        icon="i-lucide-cloud-alert"
        title="Couldn't load your servers"
        :description="errorMessage(error)"
        :actions="[
          {
            label: 'Try again',
            icon: 'i-lucide-rotate-cw',
            loading: loadStatus === 'pending',
            onClick: () => refresh(),
          },
        ]"
        data-e2e="load-error"
      />
      <div v-else-if="servers.length === 0" class="max-w-4xl space-y-6" data-e2e="welcome">
        <div>
          <h2 class="font-display text-2xl tracking-wide uppercase">Nothing on stage yet</h2>
          <p v-if="can('servers.create')" class="text-sm text-muted">Start your first server.</p>
          <p v-else class="text-sm text-muted">No servers have been shared with you yet.</p>
        </div>
        <div v-if="can('servers.create')" class="grid gap-3 sm:grid-cols-3">
          <NewServerChoice v-for="w in ways" :key="w.to" v-bind="w" />
        </div>
        <GettingStarted />
      </div>
      <template v-else>
        <GettingStarted class="mb-6 max-w-4xl" />
        <MemoryBudget class="mb-6 max-w-md" />
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <!-- The name's link covers the card, so the figures can link to their charts. -->
          <ActionTarget
            v-for="s in servers"
            :key="s.name"
            :items="actionsFor(s)"
            :label="s.displayName"
            class="group relative min-w-0 rounded-lg border border-default bg-elevated/40 p-4 transition-colors hover:border-primary/60"
            data-e2e="server-card"
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h2 class="truncate font-display text-xl tracking-wide uppercase">
                  <NuxtLink
                    :to="`/servers/${s.name}`"
                    class="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-primary"
                    >{{ s.displayName }}</NuxtLink
                  >
                </h2>
                <p class="relative text-xs text-muted"><CopyAddress :server="s" /></p>
              </div>
              <div class="relative flex shrink-0 items-center gap-2">
                <UTooltip v-if="healthOf(s).crash" :text="`Crashed ${when(healthOf(s).crash!.at)}`">
                  <span
                    class="size-2 rounded-full bg-error"
                    role="img"
                    :aria-label="`Crashed ${when(healthOf(s).crash!.at)}`"
                    data-e2e="crash-dot"
                  />
                </UTooltip>
                <UTooltip
                  v-if="updatesOf(s)"
                  :text="`${updatesOf(s)} update${updatesOf(s) === 1 ? '' : 's'} for installed content`"
                >
                  <UBadge
                    color="info"
                    variant="subtle"
                    icon="i-lucide-arrow-up-circle"
                    :label="String(updatesOf(s))"
                    :aria-label="`${updatesOf(s)} update${updatesOf(s) === 1 ? '' : 's'} available`"
                    data-e2e="update-badge"
                  />
                </UTooltip>
                <StatusBadge
                  :status="statusOf(s)"
                  :condition="healthOf(s).condition"
                  :asleep="asleepOf(s)"
                />
                <ActionMenuButton :items="actionsFor(s)" :label="s.displayName" />
              </div>
            </div>
            <ServerVitals
              v-if="vitalsOf(s)"
              class="relative mt-4"
              :vitals="vitalsOf(s)!"
              :to="{ query: { metrics: s.name } }"
            />
            <dl class="mt-4 grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt class="text-xs text-muted">Version</dt>
                <dd>{{ loaderLabel(s) }}</dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Port</dt>
                <dd class="font-mono">{{ s.port }}</dd>
              </div>
              <div>
                <dt class="text-xs text-muted">Memory</dt>
                <dd>{{ formatMemory(s.memoryMb) }}</dd>
              </div>
            </dl>
          </ActionTarget>
        </div>
      </template>
      <UModal
        :open="!!charted"
        :title="charted ? `${charted.displayName}: performance` : 'Performance'"
        description="The last hour, day or week."
        :ui="{ content: 'sm:max-w-4xl' }"
        @update:open="(v) => !v && closeCharts()"
      >
        <template #body>
          <MetricsHistory v-if="charted" :server="charted.name" />
        </template>
      </UModal>
    </template>
  </UDashboardPanel>
</template>
