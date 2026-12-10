'use strict';

// Message record seam. Jobs that ask for a message sender get the local outbox record below: TARA does not send WhatsApp or email itself
// (the rack senders do, over MCP). The old payments half of this seam was removed — nothing used it.
// The TypeScript shape lives in ./adapters.d.ts.

const { randomUUID } = require('node:crypto');
const { config } = require('./config');

/**
 * @typedef {Object} MessageSender
 * @property {(input: { channel: 'whatsapp'|'sms'|'email', to: string, template: string, vars?: Record<string,string>, subject?: string, html?: string }) => Promise<{ ok: boolean, id: string }>} send
 */

// ---- Messaging --------------------------------------------------------------

const TEMPLATES = {
  otp: 'Your verification code is {{code}}.',
  receipt: 'Payment of {{amount}} received. Ref: {{ref}}.',
  reminder: 'Reminder: {{message}}',
};

function render(template, vars = {}) {
  const base = TEMPLATES[template] || template;
  return base.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) =>
    vars[k] !== undefined ? String(vars[k]) : ''
  );
}

/**
 * Local outbox: every message is RECORDED (never actually blasted out) and viewable
 * via GET /api/outbox. @returns {MessageSender}
 */
// the record only carries a business id that really exists (an unknown one is stored empty, never a failed send)
const knownBusiness = (db, id) => (id && db.prepare('SELECT 1 FROM business WHERE id = ?').get(id) ? id : null);

function outboxSender(db, { businessId = null } = {}) {
  return {
    async send({ channel, to, template, vars, businessId: forBusiness }) {
      const body = render(template, vars);
      const id = randomUUID();
      db.prepare(
        'INSERT INTO outbox (channel, recipient, template, body, status, created_at, business_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(channel, to, template, body, 'sent', Date.now(), knownBusiness(db, forBusiness || businessId));
      return { ok: true, id };
    },
  };
}

/**
 * Pick the messaging implementation from config — outbox by default, real when
 * configured. @param {*} db @returns {MessageSender}
 */
function messageSender(db, opts) {
  switch (config.messagesProvider) {
    // case 'twilio':   return twilioSender();
    // case 'whatsapp': return ekoWhatsAppSender();
    default:
      return outboxSender(db, opts);
  }
}

// TARA does not send WhatsApp or email itself any more. Both go out through the platform senders on the rack, over MCP
// (daily_whatsapp_send.py -> the WhatsApp MCP, daily_email_send.py / email_sender.py -> the email MCP). The old per-business
// "Channels" credentials (SMTP, goinfinito) were removed. This stays only so the jobs that ask for a sender keep working:
// it is always the local outbox record, never a real send.
function resolveMessageSender(db, opts) {
  return messageSender(db, opts);
}

module.exports = {
  outboxSender,
  messageSender,
  resolveMessageSender,
  render,
  TEMPLATES,
};
