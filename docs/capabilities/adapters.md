# Provider seam — local now, real provider later (Factory)

Payments and messaging talk to a small **interface**, never a vendor SDK. The
default implementation is local (a mock / an outbox) so the app runs with no
signups. Going live is a ONE-FILE change: implement the same interface with the real
provider — Stripe/Twilio, or **Eko's own payment rails / WhatsApp Business API**.

```ts
// The seam: app code depends on THIS, never on a vendor.
export interface PaymentProvider {
  charge(input: { amountMinor: number; currency: string; orderId: string }): Promise<{ ok: boolean; ref: string; declined?: boolean }>
  refund(ref: string): Promise<{ ok: boolean }>
}
export interface MessageSender {
  send(input: { channel: 'whatsapp' | 'sms' | 'email'; to: string; template: string; vars?: Record<string, string> }): Promise<{ ok: boolean; id: string }>
}

// Pick the implementation from config — mock by default, real when configured.
export function paymentProvider(): PaymentProvider {
  return process.env.PAYMENTS_PROVIDER === 'stripe' ? stripeProvider() : mockProvider()
  // Eko: add ekoRailsProvider() and select it here — same interface, no app changes.
}
```

**Rule of the seam:** app code imports the interface + the factory only. Never
`import Stripe from 'stripe'` (or twilio, etc.) anywhere but the adapter file.
