// Thin resource functions over the shared `apiRequest` wrapper, same pattern
// as api/jobs.ts.
import { apiRequest } from '../../entities/api/http';
import type { WhatsAppTemplate, WhatsAppTemplateInput } from '../types';

const BASE = '/whatsapp-templates';

export function listWhatsAppTemplates(filters: { business_id?: string }): Promise<{ data: WhatsAppTemplate[] }> {
  return apiRequest(BASE, { query: filters });
}

export function createWhatsAppTemplate(input: WhatsAppTemplateInput): Promise<WhatsAppTemplate> {
  return apiRequest(BASE, { method: 'POST', body: input });
}

export function updateWhatsAppTemplate(id: string, patch: Partial<WhatsAppTemplateInput>): Promise<WhatsAppTemplate> {
  return apiRequest(`${BASE}/${id}`, { method: 'PATCH', body: patch });
}

export function deleteWhatsAppTemplate(id: string): Promise<WhatsAppTemplate> {
  return apiRequest(`${BASE}/${id}`, { method: 'DELETE' });
}
