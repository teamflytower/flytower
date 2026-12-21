// Flytower Connect: if this panel is linked, open its session. Runs after db.
export default defineNitroPlugin((nitro) => {
  void useConnect()
    .start()
    .catch((err) => console.error('[flytower] Connect session failed to start', err))
  nitro.hooks.hook('close', () => useConnect().stop())
})
