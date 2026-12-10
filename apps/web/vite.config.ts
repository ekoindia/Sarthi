/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite config for the unified web app (docs/architecture/frontend-composition.md §3).
 *
 * - root = apps/web/ (this dir); the single entry is apps/web/index.html.
 * - base '/' so hashed assets are emitted as absolute /assets/* URLs, which the
 *   node server's serveStatic resolves straight through from PUBLIC_DIR.
 * - outDir -> ../server/src/public so `vite build` lands the bundle exactly where
 *   the server already looks; emptyOutDir clears the hand-written placeholder.
 *   (The serve stage owns running this build + gitignoring the output.)
 * - inlineCss(): the production build inlines all extracted CSS into a <style>
 *   tag in index.html and drops the separate /assets/*.css file, so the served
 *   bundle is a single reachable JS entry with no orphaned stylesheet asset that
 *   nothing in the module graph imports.
 * - dedupe react/react-dom: the entities & settings feature folders ship their
 *   OWN test-only node_modules (each with a react copy). dedupe forces every
 *   feature import to resolve the single apps/web/node_modules copy, so there is one
 *   React instance and hooks/context work across features.
 * - dev proxy: /api -> node server on :3000 so feature API calls (default
 *   /api/v1) reach the running backend during HMR development.
 *
 * The `test` block is the single canonical Vitest harness for the whole composed
 * web app — the app shell (apps/web/src/app/**) AND every mounted feature
 * (apps/web/src/features/**). It lives here (not a standalone vitest.config.ts) so the
 * test config is not a config file the app never mounts; `npm --prefix web test`
 * picks it up automatically. Test-only setup lives under apps/web/src/__tests__/.
 */

/**
 * Inline extracted CSS into the HTML and remove the standalone stylesheet asset.
 * Runs in `generateBundle` after Vite's HTML plugin has already emitted the
 * <link rel="stylesheet"> tag, so we both strip that link and delete the .css
 * asset, folding its contents into an inline <style>.
 */
function inlineCss(): Plugin {
  return {
    name: 'inline-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const cssFiles = Object.keys(bundle).filter((f) => f.endsWith('.css'));
      if (cssFiles.length === 0) return;
      let css = '';
      for (const f of cssFiles) {
        const asset = bundle[f];
        if (asset.type === 'asset') {
          css += typeof asset.source === 'string' ? asset.source : asset.source.toString();
        }
        delete bundle[f];
      }
      const styleTag = `<style>${css}</style>`;
      for (const [name, chunk] of Object.entries(bundle)) {
        if (chunk.type === 'asset' && name.endsWith('.html')) {
          let html = typeof chunk.source === 'string' ? chunk.source : chunk.source.toString();
          html = html.replace(/\s*<link[^>]+rel="stylesheet"[^>]*>/g, '');
          html = html.replace('</head>', `    ${styleTag}\n  </head>`);
          chunk.source = html;
        }
      }
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), inlineCss()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  build: {
    outDir: '../server/src/public',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setupTests.ts'],
    include: ['./src/**/__tests__/**/*.test.{ts,tsx}'],
  },
});
