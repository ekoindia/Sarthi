// Standalone Vitest config for tests/unit/*.test.tsx.
//
// The canonical harness (apps/web/vite.config.ts) only discovers apps/web/src/**/__tests__/**,
// and this Tester's write scope is tests/ + docs/product/tracks/team-filters-e2e/ (not apps/web/src
// or apps/web/vite.config.ts) — so new unit tests live here instead, reusing web's installed
// node_modules (vitest/@vitejs/plugin-react/jsdom/testing-library are only installed
// under apps/web/, not at the repo root) via createRequire scoped to apps/web/package.json.
//
// Run with: (cd web && npx vitest run -c ../tests/unit/vitest.config.mjs)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '../../web');
const requireFromWeb = createRequire(path.join(webDir, 'package.json'));
const react = requireFromWeb('@vitejs/plugin-react');

// tests/unit is a sibling of apps/web/, not an ancestor, so Node's normal upward node_modules
// walk (starting from the importing file) never reaches apps/web/node_modules where
// vitest/@testing-library/react/etc. actually live. This plugin resolves any bare
// import from a apps/web/node_modules-installed package explicitly, using apps/web/package.json
// as the resolution root (honors package "exports" maps, e.g. react/jsx-dev-runtime).
function resolveFromWebNodeModules() {
  return {
    name: 'resolve-from-web-node-modules',
    resolveId(id) {
      if (id.startsWith('.') || id.startsWith('/') || path.isAbsolute(id)) return null;
      try {
        return requireFromWeb.resolve(id);
      } catch {
        return null;
      }
    },
  };
}

export default {
  root: webDir,
  plugins: [resolveFromWebNodeModules(), react.default ? react.default() : react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [path.join(webDir, 'src/__tests__/setupTests.ts')],
    include: [path.join(here, '*.test.{ts,tsx}')],
  },
};
