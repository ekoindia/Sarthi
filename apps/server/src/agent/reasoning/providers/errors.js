'use strict';

// Typed errors that carry the fail-loud contract for the reasoning provider layer
// (llm-provider-architecture.md §1, §7). The two are deliberately distinct so the caller
// (reasoningClient / router, task c) can map them onto different outcomes:
//
//   ProviderNotConfiguredError → the selected provider has no usable config right now
//        (no key, CLI not logged in, or nothing selected). Surfaced to the UI as
//        "Connect an LLM provider in Settings". NEVER retried, NEVER downgraded to local.
//
//   ProviderCallError → the provider WAS configured but the API/CLI call failed
//        (non-2xx, timeout, unparseable output). The caller decides retry-vs-fail; on
//        exhaustion the plan is parked as `reasoning_unavailable`. Still NEVER downgraded
//        to the deterministic composer — only an explicit `offline` selection reaches that.

class ProviderNotConfiguredError extends Error {
  constructor(providerId, message) {
    super(message || `Reasoning provider "${providerId}" is not configured`);
    this.name = 'ProviderNotConfiguredError';
    this.code = 'provider_not_configured';
    this.providerId = providerId;
  }
}

class ProviderCallError extends Error {
  constructor(providerId, message, { retriable = true } = {}) {
    super(message || `Reasoning provider "${providerId}" call failed`);
    this.name = 'ProviderCallError';
    this.code = 'reasoning_unavailable';
    this.providerId = providerId;
    this.retriable = retriable;
  }
}

module.exports = { ProviderNotConfiguredError, ProviderCallError };
