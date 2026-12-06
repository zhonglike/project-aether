// Export bundle: single classic-script IIFE so exported games run from
// file:// (ES module scripts are CORS-blocked on file://). Used by
// tools/vn-export.mts; the normal dev/preview build keeps vite.config.ts.
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  publicDir: false,
  build: {
    outDir: 'dist-export',
    chunkSizeWarningLimit: 4000,
    lib: {
      entry: 'src/main.ts',
      name: 'AetherPlayer',
      formats: ['iife'],
      fileName: () => 'player.js',
    },
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
});
