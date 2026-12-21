import { fileURLToPath } from 'node:url'

// https://nuxt.com/docs/api/configuration/nuxt-config
// The Flytower website: landing page, docs (from the repo's docs/ folder), changelog and
// sponsor pages. Every page is prerendered at build time; the Cloudflare Worker serves them as
// static assets and is free to grow server routes later.
export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  // The docs collection, link handling and section grouping are shared with the panel.
  extends: ['../../packages/docs-layer'],
  modules: [
    '@nuxt/ui',
    '@nuxt/content',
    // Nuxt SEO (https://nuxtseo.com): robots.txt, sitemap.xml, structured data, social cards,
    // broken-link checks, skew protection, and Markdown copies, llms.txt and an MCP server for
    // AI agents.
    '@nuxtjs/seo',
    '@nuxtjs/mcp-toolkit',
  ],
  // Shared by the SEO modules for canonical addresses, the sitemap and structured data.
  site: {
    url: 'https://flytower.dev',
    name: 'Flytower',
    description: 'Run Minecraft servers on your own VPS, from the browser.',
    defaultLocale: 'en-GB',
    trailingSlash: false,
  },
  // Who publishes the site, for search engines' knowledge panel (Organization in schema.org).
  schemaOrg: {
    identity: {
      type: 'Organization',
      name: 'Flytower',
      logo: '/logo.png',
      email: 'hello@flytower.dev',
      sameAs: ['https://github.com/teamflytower/flytower', 'https://discord.gg/FjYj8btwCe'],
    },
  },
  // Link preview cards, drawn at build time from app/components/OgImage/Card.takumi.vue. Every
  // page is prerendered, so the Worker never renders one.
  ogImage: { zeroRuntime: true, defaults: { width: 1200, height: 630 } },
  // Keeps the scripts of the last few releases (stored between CI runs by site.yml's cache), so
  // a tab opened before a deploy can still load its pages.
  skewProtection: { retentionDays: 30 },
  robots: { disallow: ['/api/'] },
  // Every page is prerendered, so the sitemap is too. The docs home is also at /docs/readme,
  // whose canonical address is /docs.
  sitemap: { zeroRuntime: true, exclude: ['/docs/readme'] },
  aiReady: {
    // Search engines may index pages and AI assistants may read them to answer questions, but
    // they may not be used to train models (Matt, 18 Dec 2026).
    contentSignal: { search: true, aiInput: true, aiTrain: false },
    // Let page requests reach the Worker so agents that ask for text/markdown get it.
    contentNegotiation: true,
    // The page index behind the MCP server and WebMCP tools: D1 database flytower-site
    // (previews bind flytower-site-preview, see site.yml). Each deploy restores it from the
    // build, so it needs no runtime sync.
    database: { type: 'd1', bindingName: 'DB' },
    webmcp: true,
  },
  // The MCP server at /mcp: agents can list, search and read the site's pages.
  mcp: {
    name: 'Flytower',
    description: 'Search and read the Flytower website and documentation.',
  },
  linkChecker: { failOnError: true },
  css: ['~/assets/css/main.css'],
  // Follow the device's light or dark setting; dark when it gives none.
  colorMode: { preference: 'system', fallback: 'dark' },
  app: {
    head: {
      htmlAttrs: { lang: 'en-GB' },
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'apple-touch-icon', href: '/logo.png' },
      ],
    },
  },
  // Fonts come from @fontsource imports in main.css, so the site never calls a font CDN.
  fonts: {
    // Copies of the brand fonts for the preview cards: OG Image only draws with fonts that
    // @nuxt/fonts resolves. The site itself uses the @fontsource ones.
    families: [
      {
        name: 'OG Display',
        src: '/fonts/big-shoulders-display.woff2',
        weights: ['100 900'],
        global: true,
      },
      { name: 'OG Sans', src: '/fonts/ibm-plex-sans.woff2', weights: ['100 700'], global: true },
    ],
    providers: {
      google: false,
      googleicons: false,
      bunny: false,
      fontshare: false,
      fontsource: false,
      adobe: false,
    },
  },
  icon: { provider: 'none', clientBundle: { scan: true } },
  content: {
    build: {
      markdown: {
        highlight: {
          // Every theme is named, or Nuxt UI's own fill the gaps (its light theme's comments are
          // too faint). Code blocks sit on bg-elevated (app.config) so comments reach 4.5:1.
          theme: { default: 'github-light', light: 'github-light', dark: 'github-dark-default' },
          langs: ['sh', 'bash', 'yaml', 'json', 'ts', 'ini'],
        },
      },
    },
    experimental: { sqliteConnector: 'native' },
    // Pages are prerendered, so visitors rarely query this: only a page rendered at request time,
    // such as a 404, does. It shares the site's D1 database with AI Ready's page index.
    database: { type: 'd1', bindingName: 'DB' },
  },
  runtimeConfig: {
    public: {
      /** Cloudflare Web Analytics token; empty means no beacon is added. */
      cfAnalyticsToken: '',
      /**
       * Whether the footer's mailing list sign-up takes addresses. Set at build time by the Website
       * workflow (NEWSLETTER_OPEN), which is how the form is opened or closed on flytower.dev.
       */
      newsletterOpen: process.env.NEWSLETTER_OPEN === 'true',
      /** Cloudflare Turnstile site key (public; covers flytower.dev and *.flytower.workers.dev). */
      turnstileSiteKey: '0x4AAAAAAF-MpaxP4yTaxPyB',
    },
  },
  nitro: {
    preset: 'cloudflare_module',
    // Nitro writes the Worker's deploy config (.output/server/wrangler.json) from wrangler.jsonc
    // plus what the modules add, such as the page routes AI Ready answers with Markdown.
    // `wrangler deploy` in apps/site picks it up through .wrangler/deploy/config.json.
    cloudflare: { deployConfig: true },
    // The docs' labelled screenshots (docs/screens/, taken by `bun run docs:screens`). Only the
    // website serves them; the panel shows Show me instead.
    publicAssets: [
      {
        dir: fileURLToPath(new URL('../../docs/screens', import.meta.url)),
        baseURL: '/screens',
        maxAge: 60 * 60 * 24,
      },
    ],
    prerender: {
      crawlLinks: true,
      routes: ['/', '/404.html', '/robots.txt'],
      failOnError: true,
    },
  },
  routeRules: {
    '/**': {
      headers: {
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
      },
    },
  },
  typescript: { strict: true },
})
