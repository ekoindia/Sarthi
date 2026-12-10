'use strict';

// Offline / deterministic (test only) adapter (llm-provider-architecture.md §2.4). A thin
// wrapper over the existing localComposer.js — UNCHANGED logic — in the LlmProvider shape.
//
// This is the ONLY provider that produces deterministic, templated prose, and it is reached
// ONLY when the user has explicitly selected `offline` in Settings (§7 rule 2). It is NEVER a
// fallback for another provider's failure — that is the entire point of the fail-loud change.

const local = require('../localComposer');

function offlineProvider() {
  const id = 'offline';
  const label = 'Offline · deterministic (test only)';

  // Needs nothing — always usable.
  function configured() {
    return true;
  }

  async function compose(bundle, opts = {}) {
    const draft = local.compose(bundle, opts);
    // Stamp the composer so a plan produced here is auditable as the templated/test path,
    // never mistaken for a real-model plan.
    return { ...draft, meta: { ...(draft.meta || {}), composer: 'offline' } };
  }

  return { id, label, configured, compose };
}

module.exports = { offlineProvider };
