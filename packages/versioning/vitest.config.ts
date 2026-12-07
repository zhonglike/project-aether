import { defineConfig } from 'vitest/config';

// M28 acceptance tests perform many full SceneStore loads (backup cut
// verification, restore staging, drills) on a 1.5-core VM; the default
// 5s budget is too small under load. Assertions unchanged.
export default defineConfig({
  test: { testTimeout: 60_000 },
});
