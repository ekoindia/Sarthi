'use strict';

// The email a person gets when they are invited into a Workspace conversation — in Hinglish, branded TARA, with one big
// highlighted headline like a campaign mailer. Two renderings of the same copy:
//   text — plain message; the Gmail template sender wraps this in its own page, so the first lines are written to stand
//          out there too (emoji headline + short punchy lines + the button the sender adds from `cta`)
//   html — full campaign layout (table + inline CSS: same look in Gmail / Outlook / phone apps) for SMTP senders

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const BRAND = 'TARA';
const CTA_TEXT = 'Abhi kholo — shuru karein';

// buildInviteEmail({ inviterEmail, businessName, title, link }) -> { subject, text, body, html, ctaText, ctaUrl }
const ACCESS_TEXT = {
  view: 'Sirf dekhna — conversation, agent ka kaam aur documents dekh sakte hain.',
  ask: 'Dekhna + sawaal poochna — agent asli numbers se jawab dega.',
  suggest: 'Dekhna + sawaal poochna + badlaav ka suggestion dena (approve koi login wala karega).',
  full: 'Poora access — approve karna aur dusron ko invite karna bhi.',
};

function buildInviteEmail({ inviterEmail, businessName, title, link, guest = false, access = 'ask' }) {
  const biz = businessName || 'naye business';
  const who = inviterEmail || 'Aapke teammate';
  const subject = `🚀 ${biz} ke liye aapko TARA Workspace mein bulaya gaya hai`;
  const headline = `${biz} ab aapke haath mein!`;
  // a guest has no TARA login: the link itself opens the conversation
  const loginNote = guest
    ? '(Ye link seedha khul jayega — alag se login banane ki zaroorat nahi. Link sirf aapke liye hai, kisi ko forward na karein.)'
    : '(Apne TARA login se sign in karein.)';
  const points = [
    ['Kuch bhi poochho', 'Business ka haal, kaun CSP quiet hai — asli numbers, simple bhasha mein.'],
    ['Agent ka kaam live dekho', 'Har step kholke dekho ki agent ne kya dekha aur kya kiya.'],
    ['Control aapke haath mein', 'Agent sirf suggest karta hai. Approve aap karte ho, tabhi kuch badalta hai.'],
  ];

  const body = [
    `🚀 ${headline.toUpperCase()}`,
    '',
    `${who} ne aapko TARA Workspace mein ${biz} ki baat-cheet mein jod diya hai${title ? ` — “${title}”` : ''}.`,
    '',
    `🔑 Aapka access: ${ACCESS_TEXT[access] || ACCESS_TEXT.ask}`,
    '',
    ...points.map(([h, b]) => `✅ ${h}: ${b}`),
    '',
    loginNote,
  ].join('\n');
  // plain-text-only readers get the link in the text; the EKO platform shows a real button instead
  const text = `${body}\n\n👉 ${CTA_TEXT}: ${link}`;

  const step = (n, head, body) => `
        <tr>
          <td style="padding:0 0 16px 0;vertical-align:top;width:44px;">
            <div style="width:34px;height:34px;border-radius:17px;background:#fff3cd;color:#b45f00;font:800 16px/34px Arial,sans-serif;text-align:center;">${n}</div>
          </td>
          <td style="padding:2px 0 16px 0;font:14px/1.5 Arial,sans-serif;color:#3e5064;">
            <b style="color:#0f1c2b;font-size:15px;">${esc(head)}</b><br>${esc(body)}
          </td>
        </tr>`;

  const html = `<!doctype html>
<html lang="hi-Latn">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#eef3f9;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(who)} ne aapko ${esc(biz)} mein bulaya hai — kuch bhi poochho, agent ka kaam live dekho.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f9;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="580" cellpadding="0" cellspacing="0" style="width:100%;max-width:580px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #dce5ee;">
        <tr>
          <td style="background:#0b5f9a;background-image:linear-gradient(135deg,#0a84c6,#0b3f73);padding:22px 32px 0 32px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
              <td style="font:900 26px Arial,sans-serif;letter-spacing:.2em;color:#ffffff;">${BRAND}</td>
              <td align="right" style="font:700 11px Arial,sans-serif;letter-spacing:.14em;color:#bfe1f5;text-transform:uppercase;">Workspace</td>
            </tr></table>
          </td>
        </tr>
        <tr>
          <td style="background:#0b5f9a;background-image:linear-gradient(135deg,#0a84c6,#0b3f73);padding:26px 32px 34px 32px;">
            <span style="display:inline-block;background:#ffd24a;color:#5a3a00;font:800 11px Arial,sans-serif;letter-spacing:.12em;padding:5px 12px;border-radius:999px;text-transform:uppercase;">Aapka invitation</span>
            <div style="font:900 34px/1.15 Arial,sans-serif;color:#ffffff;margin-top:14px;">${esc(headline)}</div>
            <div style="font:16px/1.5 Arial,sans-serif;color:#d6ecfa;margin-top:12px;"><b style="color:#ffffff;">${esc(who)}</b> ne aapko jod diya hai${title ? ` — <i>“${esc(title)}”</i>` : ''}. Ab business ke saath seedhi baat karo, jaise kisi teammate se.</div>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 32px 0 32px;">
            <div style="background:#fff8e6;border:1px solid #f5dfa0;border-radius:12px;padding:12px 16px;font:14px/1.5 Arial,sans-serif;color:#5a3a00;"><b>🔑 Aapka access:</b> ${esc(ACCESS_TEXT[access] || ACCESS_TEXT.ask)}</div>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 32px 6px 32px;">
            <div style="font:800 13px Arial,sans-serif;letter-spacing:.12em;color:#0a84c6;text-transform:uppercase;margin-bottom:14px;">Aap kya kar sakte ho</div>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              ${points.map(([h, b], i) => step(i + 1, h, b)).join('')}
            </table>
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:8px 32px 32px 32px;">
            <a href="${esc(link)}" style="display:inline-block;background:#ff7a00;color:#ffffff;text-decoration:none;font:800 17px Arial,sans-serif;padding:16px 40px;border-radius:999px;box-shadow:0 6px 16px rgba(255,122,0,.35);">${esc(CTA_TEXT)} →</a>
            <div style="font:12px/1.6 Arial,sans-serif;color:#6a7d91;margin-top:16px;">${esc(loginNote.replace(/^\(|\)$/g, ''))} Button na chale to ye link browser mein paste karein:<br><a href="${esc(link)}" style="color:#0a84c6;word-break:break-all;">${esc(link)}</a></div>
          </td>
        </tr>
        <tr>
          <td style="background:#0f1c2b;padding:18px 32px;font:12px/1.6 Arial,sans-serif;color:#9fb3c8;">
            <b style="color:#ffffff;letter-spacing:.14em;">${BRAND}</b> &nbsp;·&nbsp; Har CSP ka goal, har din saaf. Ye mail ${esc(who)} ki taraf se bheji gayi hai kyunki aapka is business ke liye TARA login hai.
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, text, body, html, ctaText: CTA_TEXT, ctaUrl: link };
}

module.exports = { ACCESS_TEXT, buildInviteEmail, BRAND, CTA_TEXT };
