import React, { useEffect, useState } from 'react';
import { EmptyState, ErrorState } from '../../entities/components/EmptyState';
import { ChannelApiError } from '../types';
import { listWhatsAppTemplates } from '../../jobs/api/whatsappTemplates';
import type { WhatsAppTemplate } from '../../jobs/types';
import { listEmailTemplatePreviews } from '../api/emailTemplatePreviewsApi';
import type { EmailTemplatePreview } from '../api/emailTemplatePreviewsApi';

const SHAPE_LABELS: Record<string, string> = {
  monthly_progress: 'Monthly goal, in progress',
  slab_incentive: 'Monthly goal, DFS slab bonus in reach',
  achieved: 'Monthly goal, already achieved',
  compliance_deadline: 'One-time compliance deadline',
  onetime_progress: 'One-time goal, in progress',
};

/**
 * Settings → Message Templates: a read-only view of what actually goes out
 * on each channel — the approved Meta WhatsApp templates saved via Jobs →
 * Templates (same `whatsapp_template` rows, just surfaced here too since
 * that's where an operator naturally looks when checking what a CSP
 * receives), and a rendered preview of each of the 5 email shapes
 * (agent/insights' Nudge pipeline picks one automatically per Goal — see
 * jobs/nudgeSender/emailTemplate.js). Neither section supports editing here:
 * WhatsApp templates are edited on the Jobs → Templates panel; email shapes
 * are code, not data.
 */
export function MessageTemplatesPage() {
  const [waTemplates, setWaTemplates] = useState<WhatsAppTemplate[] | null>(null);
  const [waError, setWaError] = useState<string | null>(null);
  const [emailPreviews, setEmailPreviews] = useState<EmailTemplatePreview[] | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [openShape, setOpenShape] = useState<string | null>(null);

  const loadWa = () => {
    listWhatsAppTemplates({})
      .then((res) => {
        setWaTemplates(res.data);
        setWaError(null);
      })
      .catch((err) => setWaError(err instanceof ChannelApiError ? err.message : 'Failed to load WhatsApp templates.'));
  };

  const loadEmail = () => {
    listEmailTemplatePreviews()
      .then((res) => {
        setEmailPreviews(res.data);
        setEmailError(null);
      })
      .catch(() => setEmailError('Failed to load email template previews.'));
  };

  useEffect(loadWa, []);
  useEffect(loadEmail, []);

  return (
    <div>
      <div className="efd-sec-intro">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="efd-eyebrow">Settings · Message Templates</div>
          <div className="efd-h2">WhatsApp &amp; Email templates</div>
          <p>
            What actually gets sent to a CSP on each channel. The Nudge pipeline picks one of these automatically
            per Goal — nothing here needs choosing by hand.
          </p>
        </div>
      </div>

      <div className="efd-form-sec efd-first">WhatsApp (Meta-approved templates)</div>
      {waError && <ErrorState message={waError} onRetry={loadWa} />}
      {!waError && !waTemplates && <EmptyState message="Loading…" />}
      {waTemplates && waTemplates.length === 0 && (
        <EmptyState message="No WhatsApp templates saved yet — add the Meta-approved templates under Jobs → Templates." />
      )}
      {waTemplates && waTemplates.length > 0 && (
        <div className="efd-tablewrap" style={{ marginBottom: 28 }}>
          <table className="efd-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Meta template ID</th>
                <th>Variables (in order)</th>
              </tr>
            </thead>
            <tbody>
              {waTemplates.map((t) => (
                <tr key={t.id}>
                  <td>
                    <b>{t.name}</b>
                  </td>
                  <td className="efd-mono">{t.template_id}</td>
                  <td>{t.variables.join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="efd-form-sec">Email (rendered preview)</div>
      {emailError && <ErrorState message={emailError} onRetry={loadEmail} />}
      {!emailError && !emailPreviews && <EmptyState message="Loading…" />}
      {emailPreviews && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {emailPreviews.map((p) => {
            const isOpen = openShape === p.shape;
            return (
              <div key={p.shape} className="efd-tablewrap" style={{ padding: 0 }}>
                <button
                  type="button"
                  onClick={() => setOpenShape(isOpen ? null : p.shape)}
                  style={{
                    width: '100%',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '12px 16px',
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span>
                    <b>{SHAPE_LABELS[p.shape] || p.shape}</b>
                    <div className="efd-hint" style={{ marginTop: 2 }}>
                      {p.subject}
                    </div>
                  </span>
                  <span aria-hidden>{isOpen ? '▲' : '▼'}</span>
                </button>
                {isOpen && (
                  <iframe
                    title={`Email preview — ${p.shape}`}
                    srcDoc={p.html}
                    sandbox=""
                    style={{ width: '100%', height: 420, border: 'none', borderTop: '1px solid var(--efd-line)' }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
