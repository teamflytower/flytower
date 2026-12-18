import { docAnchors } from './anchors'

// A Nuxt layer for the repo's docs/ folder. The panel (at /help) and the website (at /docs)
// both extend it, so the same Markdown renders the same way in each. Each app adds
// @nuxt/content itself and sets `docs.base` in its app.config.

/** Icons the :ui chips can show. They're named in anchors.ts, which the icon scan skips. */
const chipIcons = [
  ...new Set(
    [
      ...Object.values(docAnchors).flatMap((a) => ('icon' in a ? [a.icon] : [])),
      'i-lucide-mouse-pointer-click',
      'i-lucide-text-cursor-input',
      'i-lucide-panel-top',
      'i-lucide-square',
      'i-lucide-locate-fixed',
      'i-lucide-zap',
    ].map((name) => name.replace(/^i-([a-z0-9]+)-/, '$1:')),
  ),
]

export default defineNuxtConfig({
  icon: { clientBundle: { icons: chipIcons } },
  modules: [
    // Nuxt adds vue-router's Volar plugin for `<route>` blocks, which neither app uses. Under
    // Bun's isolated installs vue-tsc can't find it and warns on every typecheck. This hook is
    // added once every module has run, so it runs after the one that adds the plugin.
    (_options, nuxt) => {
      nuxt.hook('modules:done', () => {
        nuxt.hook('prepare:types', ({ tsConfig }) => {
          const vue = (tsConfig as { vueCompilerOptions?: { plugins?: unknown[] } })
            .vueCompilerOptions
          if (vue?.plugins) {
            vue.plugins = vue.plugins.filter((p) => p !== 'vue-router/volar/sfc-route-blocks')
          }
        })
      })
    },
  ],
})
