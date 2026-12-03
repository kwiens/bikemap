import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Everything tested here is pure logic: the Expo modules stay behind
// adapters that the tests replace, so no React Native environment is needed.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    alias: {
      '@bikemap/platform': resolve(import.meta.dirname, '../src/platform'),
    },
  },
});
