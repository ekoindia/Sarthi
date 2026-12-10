'use strict';

// The forced-tool-call schema + prompt builders for "free text -> Job draft"
// (see the approved plan at the top of this feature's work: Describe-to-Job).
// Mirrors ../providers/prompt.js's role for nudge-planning, but for a
// completely different shape — a Job (data source + conditions + recipients/
// channels + cadence, see apps/server/src/entities/jobs/{enums,validation}.js).
// Deliberately its OWN module, not a change to providers/prompt.js, so the
// tested nudge-planning prompt/schema is untouched.

const JOB_DRAFT_TOOL = {
  name: 'emit_job_draft',
  description: 'Emit a structured automation-Job draft parsed from the user\'s free-text description.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'data_source', 'conditions', 'recipients', 'cadence'],
    properties: {
      name: { type: 'string', description: 'A short, descriptive name for the Job.' },
      data_source: {
        type: 'object',
        description: 'Either an internal entity, or an external Google Sheet.',
        properties: {
          type: { type: 'string', enum: ['internal', 'google_sheet'] },
          entity: { type: 'string', enum: ['goal', 'micro_entrepreneur'], description: "Required when type='internal'." },
          spreadsheetId: { type: 'string', description: "Required when type='google_sheet'." },
          range: { type: 'string', description: "Required when type='google_sheet', e.g. 'Sheet1!A1:F'." },
          secretKey: { type: 'string', description: "Required when type='google_sheet' — a saved credential key; guess 'sheets.default' if unstated." },
        },
        required: ['type'],
      },
      conditions: {
        type: 'array',
        description: 'ANDed conditions — every one must be true for a row to match.',
        items: {
          type: 'object',
          required: ['field', 'op', 'value'],
          properties: {
            field: { type: 'string' },
            op: { type: 'string', enum: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'contains'] },
            value: {},
          },
        },
      },
      recipients: {
        type: 'array',
        items: {
          type: 'object',
          required: ['label', 'channels'],
          properties: {
            label: { type: 'string' },
            channels: {
              type: 'array',
              items: {
                type: 'object',
                required: ['type', 'field', 'template'],
                properties: {
                  type: { type: 'string', enum: ['email', 'whatsapp', 'sms'] },
                  field: { type: 'string', description: 'The data-row field holding the address/phone number.' },
                  template: { type: 'string', description: "Message text for email/sms; for whatsapp, '<numeric template id>~var1~var2~...' with NO template name." },
                },
              },
            },
          },
        },
      },
      cadence: { type: 'string', enum: ['daily', 'hourly', 'manual'] },
      time_of_day: { type: ['string', 'null'], description: "Required 'HH:MM' when cadence='daily', else null." },
    },
  },
};

const FIELD_VOCAB = `
Available data and their field names (use these exact names — they are looked
up literally against each matched row, not invented):

- data_source {type:'internal', entity:'goal'} rows have:
  days_inactive (number, days since last progress update — this is the usual
  "inactive for N days" signal), title, status, pace_status, due_date,
  target_value, progress_value, me_full_name, me_email, me_phone, me_tier
  (the last four are the linked Micro-entrepreneur's contact/tier fields).

- data_source {type:'internal', entity:'micro_entrepreneur'} rows have:
  full_name, email, phone_e164, tier, status (plus the same values are also
  available under me_full_name/me_email/me_phone/me_tier for consistency with
  the goal rows above — prefer the me_* names in recipients[].channels[].field
  either way).

- data_source {type:'google_sheet'} rows are keyed by whatever the sheet's
  header row says — only use this if the user's description names actual
  spreadsheet columns.

Rules:
- Prefer entity 'goal' + field 'days_inactive' for any "inactive"/"hasn't
  done X in N days" style description — it's precomputed, don't invent a
  substitute.
- A WhatsApp channel's "template" field MUST be "<numeric template id>~var1~
  var2~..." — if the user gives you a template id and variable order, use it
  verbatim; if they don't, still produce your best guess in that exact format
  (a human reviews this before it's ever saved or run).
- If the user doesn't say who to notify, default to one recipient labeled
  "Recipient" using the most relevant contact field for the channel implied
  (me_email for email, me_phone for whatsapp/sms).
- If the user doesn't say a schedule, default cadence to 'manual'.
`.trim();

function systemPrompt() {
  return [
    'You turn a plain-language description of a business automation rule into a',
    "structured Job draft by calling the emit_job_draft tool — never reply in prose.",
    '',
    FIELD_VOCAB,
  ].join('\n');
}

function userMessage(description) {
  return `Description:\n${description}`;
}

function repairMessage(fieldErrors) {
  const lines = (fieldErrors || []).map((fe) => `- ${fe.field}: ${fe.reason}`).join('\n');
  return [
    'Your previous emit_job_draft call failed validation with these errors:',
    lines,
    '',
    'Call emit_job_draft again with a corrected draft that fixes every one of them.',
  ].join('\n');
}

module.exports = { JOB_DRAFT_TOOL, systemPrompt, userMessage, repairMessage };
