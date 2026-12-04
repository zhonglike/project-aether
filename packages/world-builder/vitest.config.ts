import { defineConfig } from 'vitest/config';

// Explicit test-time budget: world generation runs real terrain generation,
// M36 mesh generation and Rapier-backed runtime steps on the 1.5-core VM.
// Budget only — assertions are unchanged (WB-T05 lesson).
export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
