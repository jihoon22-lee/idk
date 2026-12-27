import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
export default defineConfig({
  plugins: [react(), tailwindcss()],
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
