import { defineConfig } from 'vitest/config';

// Explicit test-time budget: quality analysis + procedural texture
// synthesis are CPU-heavy on the 1.5-core VM under parallel workers.
// Budget only — assertions are unchanged (WB-T05 lesson).
export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
