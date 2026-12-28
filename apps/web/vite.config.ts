import { defineConfig, type Plugin } from 'vite'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
// Compress public bundles at build time rather than using request-time CPU.
// No HTML, API payloads, user files or sandbox output are processed here.
function precompress(): Plugin {
  return {
    name: 'idk-static-variants',
    apply: 'build',
    async writeBundle(options) {
      if (!options.dir) return
      const dir = join(options.dir, 'assets')
      for (const filename of await readdir(dir)) {
        if (!/\.(js|css)$/.test(filename)) continue
        const path = join(dir, filename)
        const bytes = await readFile(path)
        if (bytes.length < 1600) continue
        await writeFile(
          path + '.br',
          brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
        )
        await writeFile(path + '.gz', gzipSync(bytes))
      }
    },
  }
}
export default defineConfig({
  plugins: [react(), tailwindcss(), precompress()],
  // React Flow imports the compatibility runtime. React 19 already includes its compiler helper.
  resolve: { alias: [{ find: /^react-compiler-runtime$/, replacement: 'react/compiler-runtime' }] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:' + (process.env.IDK_PORT ?? 4310), ws: true, changeOrigin: true },
    },
  },
  build: { target: 'es2022', license: { fileName: 'licenses.txt' }, chunkSizeWarningLimit: 4500 },
  worker: { format: 'es' },
})
