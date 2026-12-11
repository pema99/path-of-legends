/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative asset paths: the build works from any URL path (published at pema.dev/lol/).
  base: './',
  worker: { format: 'es' },
  // Agent worktrees live under .claude/: their tests aren't this checkout's.
  test: { exclude: [...configDefaults.exclude, '.claude/**'] },
});
