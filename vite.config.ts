import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    host: true,
    allowedHosts: true,
    strictPort: false,
  },
  build: {
    assetsInlineLimit: 4096,
  },
});
