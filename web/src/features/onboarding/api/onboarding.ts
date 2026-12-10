import { apiRequest, ApiRequestError } from '../../entities/api/http';

export interface OnboardingInput {
  name: string;
  contact_email: string;
  products?: string[];
}

export interface OnboardingResult {
  business: { id: string; external_ref: string; name: string; status: string };
  admin: { id: string; email: string };
  temporary_password: string;
  products_created: Array<{ id: string; name: string }>;
  product_errors: Array<{ name: string; error: string }>;
}

export { ApiRequestError as OnboardingApiError };

export function onboardBusiness(input: OnboardingInput): Promise<OnboardingResult> {
  return apiRequest<OnboardingResult>('/business-onboarding', { method: 'POST', body: input });
}
