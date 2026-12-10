// Provider seam — app code depends on THESE interfaces, never on a vendor SDK.
// See docs/architecture/capabilities/adapters.md. Going live is a one-file change: implement the
// same interface with the real provider (Stripe/Twilio, or Eko's own rails / WhatsApp
// Business API) and select it in the factory.
//
// This is the MESSAGE RECORD seam — not the LLM `agent/reasoning/providers/*` seam.
// Type surface for ./adapters.js; keep alongside it.

export interface MessageSender {
  send(input: {
    channel: 'whatsapp' | 'sms' | 'email';
    to: string;
    template: string;
    vars?: Record<string, string>;
  }): Promise<{ ok: boolean; id: string }>;
}

export function messageSender(db: unknown): MessageSender;
