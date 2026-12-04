import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    globals: true,
    // Keep the fast Node environment for logic tests. Browser-facing tests opt
    // into jsdom with an `@vitest-environment` docblock.
    environment: 'node',
    watch: false,
    // The Expo app runs its own vitest from native/.
    exclude: ['**/node_modules/**', 'native/**'],
    setupFiles: ['./tests/vitest-setup.ts'],
    alias: {
      '@': resolve(import.meta.dirname, './src'),
      // Mirrors the tsconfig path. Modules under src/payload import the Payload
      // config through this specifier; without the alias Vite fails to resolve
      // it at transform time, before `vi.mock` ever gets a chance to intercept.
      '@payload-config': resolve(
        import.meta.dirname,
        './src/payload.config.ts',
      ),
    },
  },
});
