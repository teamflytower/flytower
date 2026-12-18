<script setup lang="ts">
useHead({ title: 'Your account' })
</script>

<template>
  <UDashboardPanel id="account">
    <template #header>
      <UDashboardNavbar title="Your account">
        <template #right><HelpButton /></template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <div class="mx-auto w-full max-w-5xl space-y-6">
        <AccountProfile />
        <AccountSecurity />
        <div id="notifications" data-doc="account.notifications">
          <NotifyChannels personal />
        </div>
        <AccountSessions />
        <AccountApiKeys />
        <AccountBrowser />
      </div>
    </template>
  </UDashboardPanel>
</template>
