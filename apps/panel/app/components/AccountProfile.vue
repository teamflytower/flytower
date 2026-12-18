<script setup lang="ts">
import type { Clock, DateOrder, DateTimePrefs } from '#shared/date-time'

/** Your name and how the panel looks for you. */
const toast = useToast()
const { state, refresh } = useAuthState()
const name = ref(state.value?.user?.name ?? '')
const saving = ref(false)

async function saveName() {
  saving.value = true
  try {
    await $fetch('/api/account', { method: 'PATCH', body: { name: name.value } })
    await refresh()
    toast.add({ title: 'Name saved', color: 'success' })
  } catch (e) {
    toast.add({ title: errorMessage(e), color: 'error' })
  } finally {
    saving.value = false
  }
}

// How dates and times show (#142): saved as soon as one changes, like Appearance.
const browserZone = browserTimeZone()
const clocks: { label: string; value: Clock }[] = [
  { label: 'Follow my browser', value: 'auto' },
  { label: '24-hour (23:48)', value: '24h' },
  { label: '12-hour (11:48 pm)', value: '12h' },
]
const orders: { label: string; value: DateOrder }[] = [
  { label: 'Follow my browser', value: 'auto' },
  { label: 'Day first (9 Dec 2026)', value: 'dmy' },
  { label: 'Month first (Dec 9, 2026)', value: 'mdy' },
  { label: 'Year first (2026-12-09)', value: 'ymd' },
]
// "" stands for following the browser, since a select can't hold null.
const zones = [
  { label: `Follow my browser (${browserZone})`, value: '' },
  ...(() => {
    try {
      return Intl.supportedValuesOf('timeZone')
    } catch {
      return [browserZone, 'UTC']
    }
  })().map((z) => ({ label: z.replaceAll('_', ' '), value: z })),
]
const prefs = computed(() => state.value?.dateTime ?? dateTimePrefs.value)
const example = computed(() => formatDateTime(Date.now()))

async function saveDateTime(change: Partial<DateTimePrefs>) {
  const before = dateTimePrefs.value
  // Show it straight away; put it back if saving fails.
  dateTimePrefs.value = { ...before, ...change }
  try {
    await $fetch('/api/account', { method: 'PATCH', body: change })
    await refresh()
  } catch (e) {
    dateTimePrefs.value = before
    toast.add({ title: "Couldn't save that", description: errorMessage(e), color: 'error' })
  }
}
</script>

<template>
  <UCard data-e2e="account-profile">
    <template #header>
      <h2 class="text-base font-semibold">Profile</h2>
      <p class="mt-1 text-sm text-muted">How you show in Activity and on Access.</p>
    </template>
    <div class="space-y-6">
      <form class="flex flex-col gap-2 sm:flex-row sm:items-end" @submit.prevent="saveName">
        <UFormField label="Your name" class="w-full sm:max-w-sm">
          <UInput v-model="name" maxlength="60" autocomplete="name" class="w-full" />
        </UFormField>
        <UButton
          type="submit"
          label="Save"
          :loading="saving"
          :disabled="!name.trim() || name.trim() === state?.user?.name"
        />
      </form>
      <UFormField label="Appearance" description="Saved for you, on every device you sign in on.">
        <UColorModeSelect class="mt-2 w-full sm:w-56" data-e2e="appearance" />
      </UFormField>
      <fieldset class="space-y-3" data-e2e="date-time">
        <legend class="text-sm font-medium">Date and time</legend>
        <p class="text-sm text-muted">
          Used everywhere in the panel, also saved for you.
          <span class="text-default" data-e2e="date-time-example">Now: {{ example }}</span>
        </p>
        <div class="grid gap-3 sm:grid-cols-3">
          <UFormField label="Clock">
            <USelect
              :model-value="prefs.clock"
              :items="clocks"
              class="w-full"
              data-e2e="clock"
              @update:model-value="(v: Clock) => saveDateTime({ clock: v })"
            />
          </UFormField>
          <UFormField label="Date order">
            <USelect
              :model-value="prefs.dateOrder"
              :items="orders"
              class="w-full"
              data-e2e="date-order"
              @update:model-value="(v: DateOrder) => saveDateTime({ dateOrder: v })"
            />
          </UFormField>
          <UFormField label="Time zone">
            <USelectMenu
              :model-value="prefs.timeZone ?? ''"
              :items="zones"
              value-key="value"
              class="w-full"
              data-e2e="time-zone"
              @update:model-value="(v: string) => saveDateTime({ timeZone: v || null })"
            />
          </UFormField>
        </div>
      </fieldset>
    </div>
  </UCard>
</template>
