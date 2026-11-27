import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Forge Custom UI serves static/frontend/build with relative asset paths.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'build', emptyOutDir: true, sourcemap: false },
});
