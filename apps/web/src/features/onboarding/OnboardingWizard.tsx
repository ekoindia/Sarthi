import React, { useEffect, useRef, useState } from 'react';
import { onboardBusiness, OnboardingApiError, type OnboardingResult } from './api/onboarding';

type Step = 'name' | 'products' | 'email' | 'confirm' | 'submitting' | 'done';

interface ChatMessage {
  from: 'system' | 'you';
  text: string;
}

const STEP_ORDER: Array<{ key: Step; label: string }> = [
  { key: 'name', label: 'Name' },
  { key: 'products', label: 'Products' },
  { key: 'email', label: 'Admin email' },
  { key: 'confirm', label: 'Confirm' },
];

function stepIndex(step: Step) {
  if (step === 'submitting' || step === 'done') return STEP_ORDER.length - 1;
  return STEP_ORDER.findIndex((s) => s.key === step);
}

function Stepper({ step }: { step: Step }) {
  const current = stepIndex(step);
  return (
    <div style={{ display: 'flex', gap: 6, marginBottom: 'var(--efd-s4)' }} aria-label="Onboarding progress">
      {STEP_ORDER.map((s, i) => (
        <div key={s.key} style={{ flex: 1 }}>
          <div
            style={{
              height: 4,
              borderRadius: 2,
              background: i <= current ? 'var(--efd-brand)' : 'var(--efd-line)',
              transition: 'background 0.25s ease',
            }}
          />
          <div
            style={{
              fontSize: 11,
              marginTop: 4,
              color: i <= current ? 'var(--efd-ink-soft)' : 'var(--efd-ink-mute)',
              fontWeight: i === current ? 600 : 400,
            }}
          >
            {s.label}
          </div>
        </div>
      ))}
    </div>
  );
}

function Avatar({ from }: { from: ChatMessage['from'] }) {
  const isSystem = from === 'system';
  return (
    <div
      aria-hidden
      style={{
        width: 26,
        height: 26,
        borderRadius: '50%',
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 13,
        background: isSystem ? 'var(--efd-surface-2)' : 'var(--efd-brand)',
        color: isSystem ? 'var(--efd-ink-soft)' : '#fff',
        border: isSystem ? '1px solid var(--efd-line)' : 'none',
      }}
    >
      {isSystem ? '✦' : 'U'}
    </div>
  );
}

function Bubble({ msg, animate }: { msg: ChatMessage; animate: boolean }) {
  const isSystem = msg.from === 'system';
  return (
    <div
      className={animate ? 'onb-bubble-in' : undefined}
      style={{ display: 'flex', gap: 8, flexDirection: isSystem ? 'row' : 'row-reverse' }}
    >
      <Avatar from={msg.from} />
      <div
        style={{
          padding: '10px 14px',
          borderRadius: 'var(--efd-r-card)',
          maxWidth: '78%',
          fontSize: 14.5,
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
          background: isSystem ? 'var(--efd-surface-2)' : 'var(--efd-brand-soft)',
          color: 'var(--efd-ink)',
          border: isSystem ? '1px solid var(--efd-line)' : '1px solid var(--efd-brand-soft)',
          boxShadow: 'var(--efd-e1)',
        }}
      >
        {msg.text}
      </div>
    </div>
  );
}

function TypingIndicator() {
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <Avatar from="system" />
      <div
        style={{
          display: 'flex',
          gap: 4,
          alignItems: 'center',
          padding: '12px 14px',
          borderRadius: 'var(--efd-r-card)',
          background: 'var(--efd-surface-2)',
          border: '1px solid var(--efd-line)',
        }}
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="onb-dot"
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: 'var(--efd-ink-mute)',
              animationDelay: `${i * 0.15}s`,
            }}
          />
        ))}
      </div>
    </div>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="efd-btn efd-sm"
      onClick={() => {
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      style={{ minWidth: 64 }}
    >
      {copied ? 'Copied ✓' : 'Copy'}
    </button>
  );
}

function CredentialsCard({ result }: { result: OnboardingResult }) {
  return (
    <div
      style={{
        marginTop: 'var(--efd-s4)',
        border: '1px solid var(--efd-verified-line)',
        background: 'var(--efd-verified-soft)',
        borderRadius: 'var(--efd-r-card)',
        padding: 'var(--efd-s4)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 'var(--efd-s3)' }}>
        <span aria-hidden style={{ color: 'var(--efd-verified-fg)', fontSize: 18 }}>
          ✓
        </span>
        <b style={{ color: 'var(--efd-verified-fg)' }}>
          &ldquo;{result.business.name}&rdquo; is live — ref {result.business.external_ref}
        </b>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="efd-hint" style={{ minWidth: 110 }}>
            Admin login
          </span>
          <code className="efd-mono" style={{ flex: 1 }}>
            {result.admin.email}
          </code>
          <CopyButton value={result.admin.email} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="efd-hint" style={{ minWidth: 110 }}>
            Temp. password
          </span>
          <code className="efd-mono" style={{ flex: 1 }}>
            {result.temporary_password}
          </code>
          <CopyButton value={result.temporary_password} />
        </div>
      </div>

      <div className="efd-hint" style={{ marginTop: 'var(--efd-s3)', color: 'var(--efd-failed-fg)' }}>
        Save this password now — it will not be shown again.
      </div>

      {result.products_created.length > 0 && (
        <div className="efd-hint" style={{ marginTop: 'var(--efd-s2)' }}>
          Products created: {result.products_created.map((p) => p.name).join(', ')}
        </div>
      )}
      {result.product_errors.length > 0 && (
        <div className="efd-hint" style={{ marginTop: 4, color: 'var(--efd-failed-fg)' }}>
          Skipped: {result.product_errors.map((p) => `${p.name} (${p.error})`).join(', ')}
        </div>
      )}
    </div>
  );
}

const INITIAL_MESSAGE: ChatMessage = { from: 'system', text: "Let's set up a new Business. What's it called?" };

/**
 * A conversational front for POST /api/v1/business-onboarding — the operator
 * describes a new Business one answer at a time (name, products, contact
 * email), same info a structured form would need, just asked as a sequence
 * of short questions instead. Deterministic sequencing, no AI/free-text
 * parsing here — that's a real thing to weigh later if wanted; this ships the
 * flow the earlier gap analysis called out (docs: no operator path existed
 * to create a Business's FIRST business_admin login).
 */
export function OnboardingWizard() {
  const [step, setStep] = useState<Step>('name');
  const [messages, setMessages] = useState<ChatMessage[]>([INITIAL_MESSAGE]);
  const [input, setInput] = useState('');
  const [name, setName] = useState('');
  const [products, setProducts] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OnboardingResult | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, step]);

  useEffect(() => {
    if (step !== 'submitting' && step !== 'done') inputRef.current?.focus();
  }, [step]);

  const say = (from: ChatMessage['from'], text: string) => setMessages((prev) => [...prev, { from, text }]);

  const reset = () => {
    setMessages([INITIAL_MESSAGE]);
    setName('');
    setProducts([]);
    setEmail('');
    setResult(null);
    setError(null);
    setStep('name');
  };

  const submit = async (finalName: string, finalProducts: string[], finalEmail: string) => {
    setStep('submitting');
    setError(null);
    try {
      const res = await onboardBusiness({ name: finalName, contact_email: finalEmail, products: finalProducts });
      setResult(res);
      say('system', `Done — "${res.business.name}" is set up. Details below.`);
      setStep('done');
    } catch (err) {
      const message = err instanceof OnboardingApiError ? err.message : 'Something went wrong — try again.';
      say('system', message);
      setError(message);
      setStep('confirm');
    }
  };

  const handleSend = () => {
    const value = input.trim();
    if (!value && step !== 'products') return;
    setInput('');

    if (step === 'name') {
      if (value.length < 2) {
        say('system', "That's a bit short — what's the Business's full name?");
        return;
      }
      say('you', value);
      setName(value);
      say('system', 'Good. What products or activities do they deal in? (comma-separated — or just say "skip")');
      setStep('products');
      return;
    }

    if (step === 'products') {
      say('you', value || '(skip)');
      const list =
        !value || /^skip$/i.test(value)
          ? []
          : value
              .split(',')
              .map((p) => p.trim())
              .filter(Boolean);
      setProducts(list);
      say('system', "What's the contact email for their admin login?");
      setStep('email');
      return;
    }

    if (step === 'email') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        say('system', "That doesn't look like a valid email — what's the admin's contact email?");
        return;
      }
      say('you', value);
      setEmail(value);
      const productLine = products.length ? products.join(', ') : 'none listed';
      say(
        'system',
        `Here's what I've got:\n\nName: ${name}\nProducts: ${productLine}\nAdmin email: ${value}\n\nType "confirm" to create it, or "restart" to start over.`
      );
      setStep('confirm');
      return;
    }

    if (step === 'confirm') {
      say('you', value);
      if (/^confirm$/i.test(value)) {
        void submit(name, products, email);
      } else if (/^restart$/i.test(value)) {
        reset();
      } else {
        say('system', 'Type "confirm" to create it, or "restart" to start over.');
      }
    }
  };

  const disabled = step === 'submitting' || step === 'done';
  const sendDisabled = disabled || (!input.trim() && step !== 'products');

  return (
    <div className="efd-root" style={{ maxWidth: 620 }}>
      <style>{`
        @keyframes onb-fade-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
        .onb-bubble-in { animation: onb-fade-in 0.2s ease-out; }
        @keyframes onb-blink { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
        .onb-dot { animation: onb-blink 1.2s infinite ease-in-out; }
        @media (prefers-reduced-motion: reduce) {
          .onb-bubble-in { animation: none; }
          .onb-dot { animation: none; opacity: 0.6; }
        }
      `}</style>

      <div className="efd-eyebrow">Operator · Business Onboarding</div>
      <div className="efd-h2" style={{ marginBottom: 4 }}>
        Add a new Business
      </div>
      <p style={{ color: 'var(--efd-ink-mute)', marginTop: 0, marginBottom: 'var(--efd-s4)' }}>
        Describe the new Business here, one question at a time — this creates the Business and its first admin
        login together, which today has no other path.
      </p>

      <Stepper step={step} />

      <div
        ref={scrollRef}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--efd-s3)',
          background: 'var(--efd-surface)',
          border: '1px solid var(--efd-line)',
          borderRadius: 'var(--efd-r-card)',
          boxShadow: 'var(--efd-e1)',
          padding: 'var(--efd-s4)',
          minHeight: 280,
          maxHeight: 420,
          overflowY: 'auto',
        }}
      >
        {messages.map((m, i) => (
          <Bubble key={i} msg={m} animate={i === messages.length - 1} />
        ))}
        {step === 'submitting' && <TypingIndicator />}
      </div>

      {result && step === 'done' && <CredentialsCard result={result} />}

      {!disabled && (
        <div style={{ display: 'flex', gap: 'var(--efd-s2)', marginTop: 'var(--efd-s3)', alignItems: 'flex-start' }}>
          <div className="efd-field" style={{ flex: 1, margin: 0 }}>
            <input
              ref={inputRef}
              style={{ width: '100%' }}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSend();
              }}
              placeholder={
                step === 'name'
                  ? 'e.g. SBI Rural Kiosk Network'
                  : step === 'products'
                    ? 'e.g. PMJDY, APY, KYC documents — or "skip"'
                    : step === 'email'
                      ? 'admin@example.com'
                      : 'confirm / restart'
              }
              aria-label="Your answer"
            />
          </div>
          <button type="button" className="efd-btn efd-primary" onClick={handleSend} disabled={sendDisabled}>
            Send
          </button>
        </div>
      )}

      {step === 'done' && (
        <button type="button" className="efd-btn" style={{ marginTop: 'var(--efd-s4)' }} onClick={reset}>
          Onboard another Business
        </button>
      )}

      {error && step === 'confirm' && (
        <div className="efd-hint" style={{ color: 'var(--efd-failed-fg)', marginTop: 'var(--efd-s2)' }}>
          {error}
        </div>
      )}
    </div>
  );
}
