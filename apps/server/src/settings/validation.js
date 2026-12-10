'use strict';

// Field-level validation for the Settings → LLM Provider endpoints.

const { PROVIDER_IDS, KEYABLE_PROVIDER_IDS } = require('./providerCatalog');

function validateSelection(body) {
  const fieldErrors = [];
  if (!PROVIDER_IDS.includes(body.provider)) {
    fieldErrors.push({ field: 'provider', message: `provider must be one of ${PROVIDER_IDS.join(', ')}` });
  }
  if (body.openrouterModel !== undefined && body.openrouterModel !== null && typeof body.openrouterModel !== 'string') {
    fieldErrors.push({ field: 'openrouterModel', message: 'openrouterModel must be a string' });
  }
  // Selecting 'openrouter' without a model yet is not a hard field error here — a
  // user may save the provider choice and add the model right after; `configured`
  // in the GET response is what surfaces that it's not usable yet.
  if (fieldErrors.length) return { fieldErrors };
  return {
    value: {
      provider: body.provider,
      openrouterModel: typeof body.openrouterModel === 'string' ? body.openrouterModel.trim() : body.openrouterModel,
    },
  };
}

function validateKey(body) {
  const fieldErrors = [];
  if (!KEYABLE_PROVIDER_IDS.includes(body.provider)) {
    fieldErrors.push({
      field: 'provider',
      message: `provider must be one of ${KEYABLE_PROVIDER_IDS.join(', ')} (other providers store no key)`,
    });
  }
  if (typeof body.apiKey !== 'string' || body.apiKey.trim() === '') {
    fieldErrors.push({ field: 'apiKey', message: 'apiKey is required' });
  }
  if (fieldErrors.length) return { fieldErrors };
  return { value: { provider: body.provider, apiKey: body.apiKey.trim() } };
}

function validateProviderOnly(body) {
  const fieldErrors = [];
  if (!PROVIDER_IDS.includes(body.provider)) {
    fieldErrors.push({ field: 'provider', message: `provider must be one of ${PROVIDER_IDS.join(', ')}` });
  }
  if (fieldErrors.length) return { fieldErrors };
  return { value: { provider: body.provider } };
}

module.exports = { validateSelection, validateKey, validateProviderOnly };
