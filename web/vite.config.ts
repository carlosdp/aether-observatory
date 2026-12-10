import { defineConfig } from 'vite';

// Aether Observatory — the production bundle is emitted straight into the
// Cloudflare Worker's static asset directory so the Worker serves UI + API
// from one origin.
export default defineConfig({
  base: '/',
  build: {
    outDir: '../worker/public',
    emptyOutDir: true,
    target: 'chrome110',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
  },
  server: {
    host: true,
    port: 5173,
    // `npm run dev` proxies the API to a locally running Worker (wrangler dev)
    // or to the bundled mock (`npm run dev:mock`, port 8787).
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
    },
  },
});
