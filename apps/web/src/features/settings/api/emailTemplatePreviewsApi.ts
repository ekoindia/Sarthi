// Read-only previews of the 5 email shapes emailTemplate.js can render — see
// apps/server/src/jobs/nudgeSender/emailPreviewHttp.js. No business_id filter:
// these are fixed sample-data renders of the code's own templates, not
// anything stored per-Business.
import { apiRequest } from '../../entities/api/http';

export interface EmailTemplatePreview {
  shape: 'monthly_progress' | 'slab_incentive' | 'achieved' | 'compliance_deadline' | 'onetime_progress';
  subject: string;
  html: string;
}

export function listEmailTemplatePreviews(): Promise<{ data: EmailTemplatePreview[] }> {
  return apiRequest('/email-template-previews');
}
