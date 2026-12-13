import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

declare const process: { env: Record<string, string | undefined> };
const single = process.env.SINGLEFILE === '1';

export default defineConfig({
  plugins: [react(), ...(single ? [viteSingleFile()] : [])],
  build: single
    ? { assetsInlineLimit: 100_000_000, cssCodeSplit: false, chunkSizeWarningLimit: 2000 }
    : {},
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
