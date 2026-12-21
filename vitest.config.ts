import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Edge Functions use Deno-style specifiers.
      'npm:@supabase/supabase-js@2': '@supabase/supabase-js',
      'npm:stripe@^16': 'stripe',
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/db/globalSetup.ts'],
    hookTimeout: 30_000,
  },
});
