# Payments — local mock + provider seam (Factory mock-payments pack)

A checkout that WORKS with no gateway account. Orders are recorded in the DB; the
mock provider simulates success / decline / refund so you can build (and E2E-test)
the unhappy paths too. See docs/architecture/capabilities/adapters.md for the seam.

```ts
import { randomUUID } from 'node:crypto'
import type { PaymentProvider } from './adapters'   // the seam
export function mockProvider(): PaymentProvider {
  return {
    async charge({ amountMinor, orderId }) {
      // Deterministic demo behaviour: a magic amount declines, everything else pays.
      const declined = amountMinor === 42
      return { ok: !declined, ref: 'mock_' + randomUUID(), declined }
    },
    async refund() { return { ok: true } }
  }
}
```
Endpoints: `POST /api/checkout` (create order → charge via `paymentProvider()` →
update status), `POST /api/refund`. Store money as integer minor units. Show order
history + status in the UI. NEVER call a gateway SDK directly or hard-code keys.
