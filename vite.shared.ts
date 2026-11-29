// AI Website Modifier — shared Vite build factory for the MV3 extension.
//
// background + content + ai-offscreen are each bundled as ONE self-contained
// IIFE file with inlineDynamicImports: content scripts, workers, and the
// offscreen document cannot reliably load split chunks at runtime.
// popup/options are standard multi-page app builds (hashed assets are fine —
// the emitted HTML references them). The manifest, content CSS, DNR rulesets,
// icons, offscreen HTML, and ORT WASM binaries are copied into the output dir
// by the extensionAssets plugin (filenames must stay stable).
//
// Chrome build     -> dist/           (vite build)
// Firefox build    -> dist-firefox/   (vite build --config vite.firefox.config.ts)

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, type UserConfig } from 'vite';

export type BrowserTarget = 'chrome' | 'firefox';

const dirname = path.dirname(fileURLToPath(import.meta.url));

function outDirFor(browser: BrowserTarget): string {
  return browser === 'firefox' ? 'dist-firefox' : 'dist';
}

const RULESET_FILES = ['rules-light.json', 'rules-aggressive.json', 'rules-trackers.json'];
const ICON_FILES = ['icon16.png', 'icon32.png', 'icon48.png', 'icon128.png'];
// onnxruntime-web factory + WASM binaries (Transformers.js backend, v4
// asyncify pair). Bundled locally so inference works fully offline after
// the model download — no CDN.
const ORT_WASM_FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
];
const ORT_DIST_DIR = 'node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist';

/** Copy the per-browser manifest + static assets into the output directory. */
function extensionAssets(browser: BrowserTarget): Plugin {
  return {
    name: 'awm-extension-assets',
    buildStart() {
      // No wipe here: scripts/build.mjs owns the output dir lifecycle, and
      // concurrent --watch bundles must never delete each other's outputs.
      const outDir = path.resolve(dirname, outDirFor(browser));
      fs.mkdirSync(outDir, { recursive: true });

      const manifest = fs.readFileSync(
        path.resolve(dirname, `src/manifest.${browser}.json`),
        'utf8',
      );
      // Fail fast on invalid JSON rather than shipping a broken extension.
      JSON.parse(manifest);
      fs.writeFileSync(path.resolve(outDir, 'manifest.json'), manifest);
      fs.copyFileSync(
        path.resolve(dirname, 'src/content/content.css'),
        path.resolve(outDir, 'content.css'),
      );

      fs.mkdirSync(path.resolve(outDir, 'rules'), { recursive: true });
      for (const file of RULESET_FILES) {
        const src = path.resolve(dirname, 'src/adblock', file);
        const rules = JSON.parse(fs.readFileSync(src, 'utf8')) as unknown[];
        if (!Array.isArray(rules) || rules.length === 0) {
          throw new Error(`DNR ruleset ${file} is empty or invalid.`);
        }
        fs.copyFileSync(src, path.resolve(outDir, 'rules', file));
      }

      fs.mkdirSync(path.resolve(outDir, 'icons'), { recursive: true });
      for (const file of ICON_FILES) {
        const src = path.resolve(dirname, 'src/assets/icons', file);
        if (!fs.existsSync(src)) {
          throw new Error(
            `Missing ${src} — run "npm run icons" first to generate extension icons.`,
          );
        }
        fs.copyFileSync(src, path.resolve(outDir, 'icons', file));
      }

      fs.mkdirSync(path.resolve(outDir, 'ort'), { recursive: true });
      for (const file of ORT_WASM_FILES) {
        const src = path.resolve(dirname, ORT_DIST_DIR, file);
        if (!fs.existsSync(src)) {
          throw new Error(
            `Missing ${src} — run "npm install" to fetch onnxruntime-web (Transformers.js backend).`,
          );
        }
        fs.copyFileSync(src, path.resolve(outDir, 'ort', file));
      }

      fs.copyFileSync(
        path.resolve(dirname, 'src/ai-offscreen.html'),
        path.resolve(outDir, 'ai-offscreen.html'),
      );
    },
  };
}

function entryConfig(
  browser: BrowserTarget,
  entry: string,
  fileName: string,
  globalName: string,
  plugins: Plugin[] = [],
  offscreen = false,
): UserConfig {
  return defineConfig({
    publicDir: false,
    plugins,
    define: {
      __RESTYLE_BROWSER__: JSON.stringify(browser),
      // True only in ai-offscreen.js: gates the Transformers.js engine
      // import so it bundles exactly once (service workers can't run it).
      __AWM_OFFSCREEN__: JSON.stringify(offscreen),
    },
    build: {
      outDir: outDirFor(browser),
      emptyOutDir: false, // extensionAssets owns the output dir lifecycle
      sourcemap: false,
      target: 'es2022',
      minify: 'esbuild',
      lib: {
        entry: path.resolve(dirname, entry),
        formats: ['iife'],
        name: globalName,
        fileName: () => fileName,
      },
      rollupOptions: {
        // WebLLM stays external (optional peer, resolved at runtime; a
        // missing package rejects and falls back to other backends).
        // Transformers.js IS bundled (inlined below) so the WASM backend
        // works in the shipped extension with zero extra installs.
        external: ['@mlc-ai/web-llm'],
        output: { inlineDynamicImports: true },
      },
    },
  });
}

/** popup.html + options.html (React + Tailwind, hashed asset filenames). */
function pagesConfig(browser: BrowserTarget): UserConfig {
  return defineConfig({
    root: path.resolve(dirname, 'src'),
    publicDir: false,
    plugins: [react()],
    define: {
      __RESTYLE_BROWSER__: JSON.stringify(browser),
      __AWM_OFFSCREEN__: JSON.stringify(false),
    },
    build: {
      outDir: path.resolve(dirname, outDirFor(browser)),
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      minify: 'esbuild',
      rollupOptions: {
        // WebLLM stays an optional runtime peer; Transformers.js is bundled.
        external: ['@mlc-ai/web-llm'],
        input: {
          popup: path.resolve(dirname, 'src/popup.html'),
          options: path.resolve(dirname, 'src/options.html'),
        },
      },
    },
  });
}

export function createExtensionConfigs(browser: BrowserTarget): UserConfig[] {
  return [
    entryConfig(
      browser,
      'src/background/service-worker.ts',
      'background.js',
      'AwmBackground',
      [extensionAssets(browser)],
    ),
    entryConfig(browser, 'src/content/content.ts', 'content.js', 'AwmContent'),
    pagesConfig(browser),
    entryConfig(browser, 'src/ai-offscreen-main.ts', 'ai-offscreen.js', 'AwmOffscreen', [], true),
  ];
}
