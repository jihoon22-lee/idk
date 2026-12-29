import { defineConfig, type Plugin } from 'vite'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const brotliAsync = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

const REACT_PACKAGES = new Set(['react', 'react-dom', 'scheduler'])

function packageName(id: string): string | undefined {
  const normalized = id.replace(/\\/g, '/')
  const marker = '/node_modules/'
  const idx = normalized.lastIndexOf(marker)
  if (idx === -1) return undefined
  const rest = normalized.slice(idx + marker.length)
  const parts = rest.split('/')
  if (rest.startsWith('@')) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  return parts[0]
}

// Compress public bundles at build time rather than using request-time CPU.
// No HTML, API payloads, user files or sandbox output are processed here.
function precompress(): Plugin {
  return {
    name: 'idk-static-variants',
    apply: 'build',
    async writeBundle(options) {
      if (!options.dir) return
      const dir = join(options.dir, 'assets')
      const files = (await readdir(dir)).filter((f) => /\.(js|css)$/.test(f))
      const concurrency = 4
      let cursor = 0
      const worker = async () => {
        for (;;) {
          const idx = cursor++
          if (idx >= files.length) return
          const path = join(dir, files[idx]!)
          const bytes = await readFile(path)
          if (bytes.length < 1600) continue
          const [br, gz] = await Promise.all([
            brotliAsync(bytes, {
              params: {
                [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
                [constants.BROTLI_PARAM_QUALITY]: 11,
                [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
              },
            }),
            gzipAsync(bytes, { level: 9 }),
          ])
          await Promise.all([writeFile(path + '.br', br), writeFile(path + '.gz', gz)])
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()))
    },
  }
}

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss(), precompress()],
  // React Flow imports the compatibility runtime. React 19 already includes its compiler helper.
  resolve: { alias: [{ find: /^react-compiler-runtime$/, replacement: 'react/compiler-runtime' }] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:' + (process.env.IDK_PORT ?? 4310), ws: true, changeOrigin: true },
    },
  },
  build: {
    target: 'es2022',
    license: { fileName: 'licenses.txt' },
    chunkSizeWarningLimit: 3200,
    rolldownOptions: {
      output: {
        // Explicit Rolldown codeSplitting groups (replacing deprecated manualChunks)
        // with includeDependenciesRecursively: false so lazy vendor chunks never pull
        // shared React or Vite preload helpers into the initial entry graph.
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: 'vendor-react',
              priority: 40,
              test: (id) => {
                const pkg = packageName(id)
                return !!pkg && REACT_PACKAGES.has(pkg)
              },
            },
            {
              name: 'vendor-radix',
              priority: 30,
              test: (id) => !!packageName(id)?.startsWith('@radix-ui/'),
            },
          ],
        },
      },
    },
  },
  worker: { format: 'es' },
})
