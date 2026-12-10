# Messaging — local outbox + provider seam (Factory message-outbox pack)

WhatsApp / SMS / email that "sends" locally: every message is RECORDED in an outbox
(never actually blasted out) and viewable in the app, so you see exactly what would
go. See docs/architecture/capabilities/adapters.md for the seam.

```ts
import { randomUUID } from 'node:crypto'
import type { MessageSender } from './adapters'    // the seam
export function outboxSender(db: any): MessageSender {
  return {
    async send({ channel, to, template, vars }) {
      const body = render(template, vars)          // fill the template
      const id = randomUUID()
      db.prepare('INSERT INTO outbox (channel,recipient,template,body,status,created_at) VALUES (?,?,?,?,?,?)')
        .run(channel, to, template, body, 'sent', Date.now())
      return { ok: true, id }                       // "sent" — to the local outbox
    }
  }
}
```
Provide an in-app **Outbox** view (`GET /api/outbox`) listing queued/sent messages.
Templates: otp, receipt, reminder. NEVER call a provider SDK directly.
