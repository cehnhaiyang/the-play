import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/postcss';
import autoprefixer from 'autoprefixer';

/**
 * 独立插件构建：所有路径从本文件推导，避免被仓库根 CWD 影响；
 * service worker 在 manifest 里是固定文件名，不能带 hash。
 *
 * `--mode content` 只产出内容脚本：MV3 的内容脚本必须是经典脚本，不能用
 * 模块格式，所以单独以 iife 打一份；主构建先跑，这里不能清空 dist。
 */
const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode }) => {
  if (mode === 'content') {
    return {
      root: `${here}src`,
      publicDir: false,
      build: {
        outDir: `${here}dist`,
        emptyOutDir: false,
        target: 'chrome116',
        rollupOptions: {
          input: `${here}src/content/panel-overlay.ts`,
          output: {
            format: 'iife',
            entryFileNames: 'content.js',
          },
        },
      },
    };
  }

  return {
    root: `${here}src`,
    publicDir: `${here}public`,
    plugins: [react()],
    css: {
      postcss: {
        plugins: [tailwindcss(), autoprefixer()],
      },
    },
    build: {
      outDir: `${here}dist`,
      emptyOutDir: true,
      modulePreload: false,
      target: 'chrome116',
      rollupOptions: {
        input: {
          'service-worker': `${here}src/browser/service-worker.ts`,
          panel: `${here}src/panel.html`,
          offscreen: `${here}src/offscreen.html`,
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
  };
});
