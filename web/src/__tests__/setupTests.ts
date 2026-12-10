import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});

// The mounted features call the real /api/v1 client on mount. This test
// process never has a server listening, so stub fetch to reject fast instead
// of leaving real (doomed) network calls in flight across tests.
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new Error('network disabled in shell unit tests')),
  );
});
