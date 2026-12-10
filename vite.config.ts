import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative asset paths: the build works from any URL path (published at pema.dev/lol/).
  base: './',
  worker: { format: 'es' },
});
