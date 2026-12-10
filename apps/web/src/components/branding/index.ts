/**
 * Branding foundation — the public interface the assembly step wires in.
 *
 *   import { EkoLogo } from '@/components/branding';
 *   // or relative: '../components/branding'
 *
 * Also export the raw asset URL for callers that need the bare image (e.g. an
 * empty-state watermark) without the <EkoLogo> wrapper.
 */
export { EkoLogo, default } from './EkoLogo';
export type { EkoLogoProps, EkoLogoSize } from './EkoLogo';
export { default as ekoLogoUrl } from '../../assets/eko-kiosk-logo.svg';
