<script setup lang="ts">
// The waitlist for the optional services. The page is prerendered; whether the form shows is
// asked from the browser, because the platform decides when the waitlist is open.
import {
  WAITLIST_CONSENT,
  WAITLIST_CONSENT_VERSION,
  WAITLIST_SERVICES,
  type WaitlistService,
} from '~~/server/utils/waitlist'

const services = useAppConfig().site.services
usePageSeo({
  title: `${services.name} waitlist`,
  description:
    'Optional services for Flytower panels. Join the waitlist to hear first and get an invite.',
})

const { data, status } = useFetch('/api/waitlist/open', { server: false, lazy: true })
// Unknown until the browser has asked, which is also what the prerendered page shows.
const checking = computed(() => status.value === 'idle' || status.value === 'pending')
const open = computed(() => data.value?.open === true)

const serviceItems = Object.entries(WAITLIST_SERVICES).map(([value, label]) => ({ value, label }))
const email = ref('')
const interests = ref<WaitlistService[]>([])
const website = ref('') // honeypot: hidden from people, bots fill it in
const state = ref<'idle' | 'sending' | 'done'>('idle')
const error = ref('')
const widget = useTemplateRef<HTMLElement>('widget')
let waiting = false
const turnstile = useTurnstile(widget, () => {
  // Someone who pressed Join and then had to tick the box doesn't press it twice.
  if (waiting) join()
})

const messages: Record<string, string> = {
  bad_email: 'That doesn’t look like an email address.',
  bot_check: 'We couldn’t check you’re not a bot. Please try again.',
  slow_down: 'Too many tries. Please wait a minute and try again.',
  closed: 'The waitlist has closed for now.',
}

async function join() {
  if (state.value === 'sending') return
  error.value = ''
  if (!(await turnstile.tokenWithin(4000))) {
    waiting = true
    error.value = 'Tick the box above to finish.'
    return
  }
  waiting = false
  state.value = 'sending'
  try {
    await $fetch('/api/waitlist/join', {
      method: 'POST',
      body: {
        email: email.value,
        interests: interests.value,
        website: website.value,
        turnstile: turnstile.token.value,
      },
    })
    state.value = 'done'
    // Tokens work once; get a fresh one ready in case they sign up another address.
    turnstile.reset()
  } catch (e) {
    const code = (e as { data?: { data?: { code?: string } } }).data?.data?.code ?? ''
    state.value = 'idle'
    error.value = messages[code] ?? 'Something went wrong. Please try again later.'
    turnstile.reset()
  }
}
</script>

<template>
  <UContainer class="py-12">
    <UPageHeader
      :title="services.name"
      description="Optional extras for your Flytower panel. The panel stays free, and your servers keep running on your own machine."
    />

    <div class="mt-10 grid gap-8 lg:grid-cols-3">
      <UCard class="lg:col-span-2">
        <template #header>
          <h2 class="font-display text-2xl">Join the waitlist</h2>
        </template>

        <USkeleton v-if="checking" class="h-40 w-full" />

        <div v-else-if="!open" class="space-y-2">
          <p class="font-medium">The waitlist opens soon.</p>
          <p class="text-sm text-muted">Join the mailing list below to hear when it does.</p>
        </div>

        <div v-else-if="state === 'done'" class="space-y-3" role="status">
          <p class="font-medium">Check your email.</p>
          <p class="text-sm text-muted">Open the link we sent to {{ email }} to confirm.</p>
          <UButton
            variant="link"
            class="px-0"
            label="Use another address"
            @click="state = 'idle'"
          />
        </div>

        <!-- Kept mounted after a sign-up so the bot check's widget survives "Use another address". -->
        <form
          v-if="open && !checking"
          v-show="state !== 'done'"
          class="space-y-5"
          novalidate
          @submit.prevent="join"
        >
          <UFormField label="Email address" name="email">
            <UInput
              v-model="email"
              type="email"
              autocomplete="email"
              placeholder="you@example.com"
              required
              maxlength="254"
              class="w-full"
              @focus="turnstile.load"
            />
          </UFormField>
          <UFormField label="What interests you?" name="interests" hint="Optional">
            <UCheckboxGroup v-model="interests" :items="serviceItems" />
          </UFormField>
          <div class="absolute -left-[9999px]" aria-hidden="true">
            <label for="waitlist-website">Leave this empty</label>
            <input
              id="waitlist-website"
              v-model="website"
              type="text"
              name="website"
              tabindex="-1"
              autocomplete="off"
            />
          </div>
          <div ref="widget" class="empty:hidden" />
          <p class="text-xs text-muted">
            {{ WAITLIST_CONSENT[WAITLIST_CONSENT_VERSION] }} See the
            <ULink to="/legal/privacy" class="underline hover:text-default">privacy policy</ULink>.
          </p>
          <p v-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
          <UButton
            type="submit"
            size="lg"
            label="Join the waitlist"
            :loading="state === 'sending'"
            :disabled="!email"
          />
        </form>
      </UCard>

      <UCard variant="subtle" class="self-start">
        <template #header>
          <h2 class="font-display text-2xl">Got an invite?</h2>
        </template>
        <p class="text-sm text-muted">Sign in with the address we invited.</p>
        <template #footer>
          <UButton
            :to="services.signIn"
            label="Sign in"
            icon="i-lucide-log-in"
            variant="soft"
            block
          />
        </template>
      </UCard>
    </div>
  </UContainer>
</template>
