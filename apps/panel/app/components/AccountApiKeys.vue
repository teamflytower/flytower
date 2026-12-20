<script setup lang="ts">
/** Your own API keys, for scripts and tools acting as you (#127). */
</script>

<template>
  <UCard>
    <ApiKeys>
      <template #intro>
        <div class="min-w-0">
          <h2 class="text-base font-semibold">API keys</h2>
          <p class="mt-1 text-sm text-muted">
            Let a script use Flytower as you. For shared automation, use a service account under
            Access. <HelpLink to="api-keys" />
          </p>
        </div>
      </template>
    </ApiKeys>
  </UCard>
</template>
