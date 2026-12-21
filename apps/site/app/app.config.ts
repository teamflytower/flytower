// Flytower website settings. The domain and contact addresses live here and nowhere else.
export default defineAppConfig({
  site: {
    name: 'Flytower',
    url: 'https://flytower.dev',
    email: { hello: 'hello@flytower.dev', privacy: 'privacy@flytower.dev' },
    tagline: 'Run Minecraft servers on your own VPS, from the browser.',
    repo: 'https://github.com/teamflytower/flytower',
    releases: 'https://github.com/teamflytower/flytower/releases',
    sponsors: 'https://github.com/sponsors/MattA-Official',
    kofi: '', // set once the Ko-fi page exists
    discord: 'https://discord.gg/FjYj8btwCe',
    /** The pill above the home page heading. Update it with each minor release. */
    announcement: {
      label: 'New in 1.4',
      text: 'Roles and permissions, Discord chat',
      to: '/changelog',
    },
    /** The optional paid and free services, and where people join their waitlist. */
    services: {
      name: 'Flytower Connect',
      /** In the header, where Flytower is already named. */
      shortName: 'Connect',
      signIn: 'https://account.flytower.dev/sign-in',
    },
    install:
      'curl -fsSL https://flytower.dev/install.sh | sudo bash -s -- --domain panel.example.com',
  },
  /** Docs are served at /docs; the sidebar groups pages by their `section` frontmatter. */
  docs: { base: '/docs' },
  ui: {
    // Code blocks on the raised surface, where highlighted comments have enough contrast.
    prose: { pre: { slots: { base: 'bg-elevated' } } },
    colors: {
      primary: 'tungsten',
      neutral: 'steel',
      success: 'emerald',
      warning: 'tungsten',
      error: 'red',
      info: 'blue',
    },
  },
})
