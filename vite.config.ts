import { defineConfig } from 'vite';

// Relative base so the static build works on GitHub Pages (/solana-lp-planner/) and any static host.
export default defineConfig({
  base: './',
  build: { target: 'es2020', outDir: 'dist', sourcemap: false },
  test: { include: ['src/**/*.test.ts'] },
} as any);
