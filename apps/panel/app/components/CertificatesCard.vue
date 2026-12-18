<script setup lang="ts">
/** System, Addresses: how this machine gets its HTTPS certificates (#281). */
interface Certificates {
  domain: string | null
  method: 'http' | 'dns'
  provider: string | null
  providerLabel: string | null
  wildcard: string | null
  certificate: { issuer: string; expires: string; names: string[] } | null
  command: string | null
}

const { data, error } = await useFetch<Certificates>('/api/system/certificates')
const copy = useCopy()

const daysLeft = computed(() => {
  const c = data.value?.certificate
  if (!c) return null
  return Math.floor((new Date(c.expires).getTime() - Date.now()) / 86_400_000)
})
</script>

<template>
  <UCard>
    <template #header>
      <h2 class="font-semibold">Certificates</h2>
    </template>
    <UAlert
      v-if="error"
      color="error"
      variant="subtle"
      title="Couldn't load the certificate settings"
      :description="errorMessage(error)"
    />
    <div v-else-if="data" class="space-y-4 text-sm">
      <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
        <dt class="text-muted">Proved by</dt>
        <dd v-if="data.method === 'dns'">
          A DNS record at {{ data.providerLabel ?? data.provider }}. Ports 80 and 443 don't need to
          be reachable from the internet.
        </dd>
        <dd v-else>The web: ports 80 and 443 must be reachable from the internet.</dd>

        <template v-if="data.wildcard">
          <dt class="text-muted">Wildcard</dt>
          <dd>
            <span class="font-mono">*.{{ data.wildcard }}</span
            >: server addresses under it share one certificate.
          </dd>
        </template>

        <dt class="text-muted">Now serving</dt>
        <dd v-if="data.certificate">
          From {{ data.certificate.issuer }}, until {{ formatDate(data.certificate.expires) }}
          <UBadge
            v-if="daysLeft !== null && daysLeft < 14"
            color="warning"
            variant="subtle"
            class="ml-1"
          >
            {{ daysLeft < 0 ? 'Expired' : `${daysLeft} days left` }}
          </UBadge>
          <span class="block text-muted">
            Renewed automatically about a month before it runs out.
          </span>
        </dd>
        <dd v-else class="text-muted">
          Caddy isn't serving a certificate for {{ data.domain ?? 'the panel' }} on this machine
          yet. If you've just installed, give it a minute; if you use your own HTTPS proxy, this is
          expected.
        </dd>
      </dl>
      <div v-if="data.command" class="space-y-2">
        <p class="text-muted">
          To change how certificates are got, or to give a new DNS token, run the installer again
          with the options you want. It keeps your version, servers and settings.
          <HelpLink to="install#behind-nat-or-on-a-private-network" />
        </p>
        <div class="flex items-start gap-2">
          <code class="flex-1 rounded bg-elevated px-2 py-1.5 font-mono text-xs break-all">{{
            data.command
          }}</code>
          <UButton
            icon="i-lucide-copy"
            color="neutral"
            variant="ghost"
            aria-label="Copy the command"
            @click="copy(data.command, 'Command')"
          />
        </div>
      </div>
    </div>
  </UCard>
</template>
