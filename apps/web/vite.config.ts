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
      '/api': {
        target: 'http://localhost:3000',
        // Tell the server which address the browser really used (office, home, localhost...), so
        // storage links can follow it instead of a hard-coded IP. See server/src/public-endpoint.ts.
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            if (req.headers.host) proxyReq.setHeader('x-forwarded-host', req.headers.host);
          });
        },
      },
    },
  },
  build: {
    target: 'es2022',
  },
});
