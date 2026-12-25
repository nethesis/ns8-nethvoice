import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { compile, optimize } from '@tailwindcss/node'

const BASE = '/pbx/'
const PROXIED_PATHS = [
  '/freepbx/rest',
  '/freepbx/admin',
  '/freepbx/visualplan',
  '/api',
  '/tancredi',
]
const PHONE_ISLAND_RUNTIME = /^@\/lib\/adminPhone\/phoneIslandRuntime$/
const PHONE_ISLAND_E2E_STUB = fileURLToPath(
  new URL('./e2e/fixtures/phoneIslandStub.ts', import.meta.url),
)

const devRuntimeConfig = (): Plugin => ({
  name: 'nethvoice-ui-dev-runtime-config',
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const path = request.url?.split('?')[0]

      if (path === `${BASE}config.json`) {
        response.setHeader('Content-Type', 'application/json')
        response.end(
          JSON.stringify({
            BRAND_NAME: 'NethVoice',
            BRAND_SITE: 'https://www.nethesis.it/soluzioni/nethvoice',
            BRAND_DOCS: 'https://docs.nethvoice.com/',
            NAVBAR_LOGO_URL: '',
            LOGIN_LOGO_URL: '',
            LOGIN_BACKGROUND_URL: '',
            FAVICON_URL: '',
          }),
        )
      } else if (path === '/' || path === '/pbx') {
        response.statusCode = 302
        response.setHeader('Location', BASE)
        response.end()
      } else {
        next()
      }
    })
  },
})

// The messages of the interface are a chunk of their own, imported once the entry
// chunk has run. A small script in index.html asks for the chunk of the likely
// language while the entry chunk downloads: the same choice as getBrowserLocale
// in src/i18n, and a wrong guess only costs the request it would make anyway.
const LOCALE_CHUNK = /\/src\/i18n\/([a-z]{2})\/translation\.json$/

const localePreload = (): Plugin => ({
  name: 'nethvoice-ui-locale-preload',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(_html, context) {
      const chunks: Record<string, string> = {}

      for (const output of Object.values(context.bundle ?? {})) {
        const locale =
          output.type === 'chunk' ? output.facadeModuleId?.match(LOCALE_CHUNK)?.[1] : undefined

        if (output.type === 'chunk' && locale) {
          chunks[locale] = `${BASE}${output.fileName}`
        }
      }
      if (!chunks.en) {
        return []
      }
      const script = `(function(){var c=${JSON.stringify(chunks)},l='';try{var u=localStorage.getItem('lastUser');if(u){l=(JSON.parse(localStorage.getItem('preferences-'+u)||'{}')||{}).locale||''}}catch(e){}if(!c[l]){l=((navigator.languages&&navigator.languages[0])||navigator.language||'').split('-')[0].toLowerCase()}var k=document.createElement('link');k.rel='modulepreload';k.crossOrigin='';k.href=c[l]||c.en;document.head.appendChild(k)})()`

      return [{ tag: 'script', children: script, injectTo: 'head' }]
    },
  },
})

// The phone island runtime is the largest chunk, imported only once signed in. index.html
// lists its files (data, not a script) so that the interface can download them before it
// imports the chunk: see src/lib/adminPhone/runtimePreload.ts.
const PHONE_ISLAND_RUNTIME_MODULE = /\/src\/lib\/adminPhone\/phoneIslandRuntime\.ts$/

const phoneIslandAssets = (): Plugin => ({
  name: 'nethvoice-ui-phone-island-assets',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(_html, context) {
      const bundle = context.bundle ?? {}
      const runtime = Object.values(bundle).find(
        (output) =>
          output.type === 'chunk' && PHONE_ISLAND_RUNTIME_MODULE.test(output.facadeModuleId ?? ''),
      )

      if (runtime?.type !== 'chunk') {
        return []
      }
      const imports = runtime.imports.filter((name) => {
        const output = bundle[name]
        return output?.type === 'chunk' && !output.isEntry
      })
      const assets = {
        js: [runtime.fileName, ...imports].map((name) => `${BASE}${name}`),
        css: [...(runtime.viteMetadata?.importedCss ?? [])].map((name) => `${BASE}${name}`),
      }

      return [
        {
          tag: 'script',
          attrs: { type: 'application/json', id: 'phone-island-assets' },
          children: JSON.stringify(assets),
          injectTo: 'head',
        },
      ]
    },
  },
})

// The skeleton of the page in index.html is written with the Tailwind classes of the app. Its CSS
// is compiled here from src/assets/skeleton.css for the classes of index.html alone, and inlined in
// the head so that the skeleton paints before any other file arrives. The dev server compiles it
// on every request of the page, so it shows the same skeleton as the build.
const SKELETON_CSS = fileURLToPath(new URL('./src/assets/skeleton.css', import.meta.url))
const CLASS_ATTRIBUTE = /\sclass="([^"]*)"/g

const skeletonCss = (): Plugin => ({
  name: 'nethvoice-ui-skeleton-css',
  transformIndexHtml: {
    order: 'pre',
    async handler(html) {
      const candidates = [...html.matchAll(CLASS_ATTRIBUTE)].flatMap(
        (match) => match[1]?.split(/\s+/) ?? [],
      )
      const compiler = await compile(await readFile(SKELETON_CSS, 'utf8'), {
        base: dirname(SKELETON_CSS),
        onDependency: () => undefined,
      })
      const css = optimize(compiler.build(candidates), { minify: true }).code

      return [{ tag: 'style', children: css, injectTo: 'head' }]
    },
  },
})

// index.html paints a skeleton of the page while the entry chunk downloads. Vite links the
// stylesheets of the entry in the head, where they hold back that first paint until they have
// downloaded: at the end of the body they hold back only what follows them, and the entry chunk
// still runs after them.
const lateStylesheets = (): Plugin => ({
  name: 'nethvoice-ui-late-stylesheets',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, context) {
      const entry = Object.values(context.bundle ?? {}).find(
        (output) => output.type === 'chunk' && output.isEntry,
      )
      const names = entry?.type === 'chunk' ? [...(entry.viteMetadata?.importedCss ?? [])] : []
      let moved = html

      for (const name of names) {
        const href = `${BASE}${name}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const link = moved.match(
          new RegExp(`[ \\t]*<link rel="stylesheet"[^>]* href="${href}">\\n?`),
        )

        if (!link) {
          throw new Error(`nethvoice-ui-late-stylesheets: no link to ${name} in index.html`)
        }
        moved = moved.replace(link[0], '').replace('</body>', `  ${link[0].trim()}\n  </body>`)
      }
      return moved
    },
  },
})

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const isE2e = env.VITE_E2E === 'true'
  const pbxUrl = isE2e ? '' : env.NETHVOICE_PBX_URL

  return {
    base: BASE,
    plugins: [
      vue(),
      tailwindcss(),
      devRuntimeConfig(),
      skeletonCss(),
      localePreload(),
      phoneIslandAssets(),
      lateStylesheets(),
    ],
    resolve: {
      alias: [
        ...(isE2e ? [{ find: PHONE_ISLAND_RUNTIME, replacement: PHONE_ISLAND_E2E_STUB }] : []),
        { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
      ],
    },
    optimizeDeps: {
      include: ['@nethesis/phone-island', 'react', 'react-dom/client'],
    },
    server: {
      host: '127.0.0.1',
      port: 5183,
      hmr: isE2e ? false : undefined,
      proxy: pbxUrl
        ? Object.fromEntries(
            PROXIED_PATHS.map((path) => [
              path,
              {
                target: pbxUrl,
                changeOrigin: true,
                secure: true,
                configure: (proxy) => {
                  proxy.on('proxyReq', (request) => {
                    if (request.getHeader('origin')) {
                      request.setHeader('origin', new URL(pbxUrl).origin)
                    }
                  })
                },
              },
            ]),
          )
        : undefined,
    },
  }
})
