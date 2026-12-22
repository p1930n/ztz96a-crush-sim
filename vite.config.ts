import { defineConfig } from 'vitest/config';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 打包成单个 index.html，双击就能打开，不需要服务器。
export default defineConfig({
  base: './',
  assetsInclude: ['**/*.exr'],
  plugins: [viteSingleFile()],
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  test: { testTimeout: 60000 },
});
