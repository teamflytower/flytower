<script setup lang="ts">
// The mailing list sign-up in the footer. The address is stored as unconfirmed and a confirmation
// email goes out (see server/api/newsletter). Closed (shown but disabled) unless `newsletterOpen` is set.
import { CONSENT, CONSENT_VERSION } from '~~/server/utils/newsletter'

const open = useRuntimeConfig().public.newsletterOpen

const email = ref('')
const website = ref('') // honeypot: hidden from people, bots fill it in
const state = ref<'idle' | 'sending' | 'done' | 'error'>('idle')
const error = ref('')
const widget = useTemplateRef<HTMLElement>('widget')
let waiting = false
const turnstile = useTurnstile(widget, () => {
  // Someone who pressed Subscribe and then had to tick the box doesn't press it twice.
  if (waiting) subscribe()
})

function loadTurnstile() {
  if (open) turnstile.load()
}

const messages: Record<string, string> = {
  bad_email: 'That doesn’t look like an email address.',
  bot_check: 'We couldn’t check you’re not a bot. Please try again.',
  slow_down: 'Too many tries. Please wait a minute and try again.',
}

async function subscribe() {
  if (!open || state.value === 'sending') return
  error.value = ''
  if (!(await turnstile.tokenWithin(4000))) {
    // Turnstile wants a tick; its callback sends the form once that's done.
    waiting = true
    error.value = 'Please tick the box above to finish signing up.'
    return
  }
  waiting = false
  state.value = 'sending'
  try {
    await $fetch('/api/newsletter/subscribe', {
      method: 'POST',
      body: { email: email.value, website: website.value, turnstile: turnstile.token.value },
    })
    state.value = 'done'
  } catch (e) {
    const code = (e as { data?: { data?: { code?: string } } }).data?.data?.code ?? ''
    state.value = 'error'
    error.value = messages[code] ?? 'Something went wrong. Please try again later.'
    turnstile.reset()
  }
}
</script>

<template>
  <section aria-labelledby="newsletter-heading" class="max-w-sm">
    <h2 id="newsletter-heading" class="text-sm font-semibold">Mailing list</h2>
    <p class="mt-2 text-sm text-muted">{{ CONSENT[CONSENT_VERSION] }}</p>

    <p v-if="state === 'done'" class="mt-4 text-sm" role="status">
      Thanks. Check your email to confirm.
    </p>

    <form v-else class="mt-4" novalidate @submit.prevent="subscribe">
      <div class="flex gap-2">
        <label for="newsletter-email" class="sr-only">Email address</label>
        <UInput
          id="newsletter-email"
          v-model="email"
          type="email"
          name="email"
          autocomplete="email"
          placeholder="you@example.com"
          required
          maxlength="254"
          :disabled="!open"
          class="min-w-0 flex-1"
          @focus="loadTurnstile"
        />
        <UButton type="submit" label="Subscribe" :disabled="!open" :loading="state === 'sending'" />
      </div>
      <div class="absolute -left-[9999px]" aria-hidden="true">
        <label for="newsletter-website">Leave this empty</label>
        <input
          id="newsletter-website"
          v-model="website"
          type="text"
          name="website"
          tabindex="-1"
          autocomplete="off"
        />
      </div>
      <div ref="widget" class="mt-2 empty:hidden" />
      <p v-if="error" class="mt-2 text-xs text-error" role="alert">{{ error }}</p>
    </form>

    <p v-if="state !== 'done'" class="mt-3 text-xs text-dimmed">
      <template v-if="open">
        We only keep your email address. See the
        <ULink to="/legal/privacy" class="underline hover:text-default">privacy policy</ULink>.
      </template>
      <template v-else>Sign-ups open soon.</template>
    </p>
  </section>
</template>
