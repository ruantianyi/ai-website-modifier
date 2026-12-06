// AI Website Modifier — engine worker bundle entry config.
//
// The worker MUST build as native ESM (not IIFE): onnxruntime resolves its
// WASM companion files relative to import.meta.url, and vite's IIFE
// import.meta polyfill references `document`, which does not exist in a
// worker. Loaded via `new Worker(url, { type: 'module' })`.
import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const browser = process.env.AWM_BROWSER === 'firefox' ? 'firefox' : 'chrome';
const outDir = browser === 'firefox' ? 'dist-firefox' : 'dist';

export default defineConfig({
  publicDir: false,
  define: {
    __RESTYLE_BROWSER__: JSON.stringify(browser),
  },
  build: {
    outDir: path.resolve(root, outDir),
    emptyOutDir: false,
    sourcemap: false,
    minify: 'esbuild',
    lib: {
      entry: path.resolve(root, 'src/ai/engine-worker.ts'),
      formats: ['es'],
      fileName: () => 'ai-worker.js',
    },
    rollupOptions: {
      // No externals: the worker must be fully self-contained.
      external: [],
      output: {
        inlineDynamicImports: false,
        entryFileNames: 'ai-worker.js',
        chunkFileNames: 'assets/worker-[name]-[hash].js',
      },
    },
  },
});
