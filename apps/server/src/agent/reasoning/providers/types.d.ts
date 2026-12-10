// Reasoning provider interface (llm-provider-architecture.md §1). Illustrative types for the
// contract every adapter in this directory implements. The JS is plain CommonJS; this file
// documents the shape callers can rely on. No caller above the seam branches on `id`.

/** The emit_plan-shaped draft every provider returns (agent-engine-architecture.md §5.1). */
export interface PlanDraft {
  proceed: boolean;
  rationale: string;
  nudge: Nudge | null;
  meta: { composer: string; model?: string; tier?: string; escalation_level?: number };
}

export interface Nudge {
  channel: 'sms' | 'whatsapp' | 'email' | 'call';
  what: string;
  why: string;
  cta: string;
  cta_link?: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  language: string;
  send_window?: { earliest?: string; latest?: string; tz?: string };
  success_criterion?: { metric: string; target_delta: number; by: string };
  considered_and_rejected?: string[];
  why_progress_event_id?: string | null;
}

export interface ComposeOpts {
  /** Set on the single repair turn (agent-engine-architecture.md §3). */
  repairViolation?: string;
}

/** Injected dependencies. secrets + settings are owned by the Settings/secure-store task. */
export interface ProviderDeps {
  config: unknown; // apps/server/src/agent/config.js `config`
  secrets?: { has(key: string): boolean; get(key: string): string | null; set?: unknown; delete?: unknown };
  settings?: { get(key: string): string | null };
  spawn?: unknown; // test seam for the CLI adapter
  cliPath?: string;
}

export interface LlmProvider {
  readonly id: 'anthropic' | 'openrouter' | 'claude_cli' | 'offline';
  readonly label: string;

  /**
   * Is this provider usable RIGHT NOW with its current stored config? Cheap/local checks
   * only — never a paid probe call. May be async (the CLI version probe).
   */
  configured(): boolean | Promise<boolean>;

  /**
   * Compose one plan for one (ME × Goal) bundle and return the emit_plan-shaped draft.
   * MUST throw ProviderNotConfiguredError if not configured() (never return a local result
   * to disguise it). MAY throw ProviderCallError on a transient API/CLI failure.
   */
  compose(bundle: unknown, opts?: ComposeOpts): Promise<PlanDraft>;
}

export interface ProviderDescriptor {
  id: string;
  label: string;
  configured: boolean;
  hasKey: boolean;
}
