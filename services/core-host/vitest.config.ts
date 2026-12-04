import { defineConfig } from 'vitest/config';

// Real-process tests spawn tsx hosts; cold start on a throttled VM can
// exceed vitest's 5s default. 60s per test, sequential files to avoid
// CPU contention between host-spawning suites.
export default defineConfig({
  test: {
    testTimeout: 60000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
