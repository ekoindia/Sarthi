import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppShell } from './app/AppShell';

/**
 * Single web entry. Creates the React root and renders the app shell inside a
 * BrowserRouter. Clean paths work because the node server SPA-falls-back every
 * unknown path to index.html (docs/architecture/serve-and-integration.md §1.2), so a deep
 * link like /plans/abc reloads the app and the client router resolves it.
 *
 * `basename` mirrors Vite's own `base` (import.meta.env.BASE_URL) — when the
 * app is built for a sub-path deployment (e.g. `vite build --base=/orchestrator/`
 * behind an nginx reverse-proxy prefix), client-side navigation must carry the
 * same prefix or an in-app link would resolve to a root path nginx never
 * proxies to this app. Defaults to '/' for the normal root deployment.
 */
const basename = import.meta.env.BASE_URL.replace(/\/$/, '') || '/';

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found');

createRoot(container).render(
  <React.StrictMode>
    <BrowserRouter basename={basename}>
      <AppShell />
    </BrowserRouter>
  </React.StrictMode>,
);
