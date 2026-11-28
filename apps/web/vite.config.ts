import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// In development the Vite dev server serves the app and proxies /api to the Hono server,
// so phones on the LAN only need to reach port 5173.
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    host: true, // listen on the LAN, not just localhost
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  build: {
    target: 'es2022',
  },
});
