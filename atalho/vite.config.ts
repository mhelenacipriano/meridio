/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/web',
  publicDir: '../../public',
  // .env, .env.production live next to package.json, not in the web root.
  envDir: '../..',
  build: { outDir: '../../dist', emptyOutDir: true },
  plugins: [react()],
  server: { proxy: { '^/api/': 'http://localhost:8787' } },
  test: { root: '.', include: ['test/**/*.test.ts'] },
});
