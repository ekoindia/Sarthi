import React, { useState, type FormEvent } from 'react';
import { login } from '../../app/auth';
import { EkoLogo } from '../../components/branding';
import './login.css';

/**
 * The login screen — deliberately just a User ID and a password (per explicit user
 * request 2026-10-07: RMs are non-technical; no extra links or options). Originally
 * (docs/DESIGN-CHANGE.md §6.1) — same fields, testids, error
 * copy and submit behaviour as the prior screen (frontend-session-integration.md
 * §3), redesigned with the real Eko logo (unchanged asset) on a white pill in
 * the gradient aside and again above the "Sign in" heading, plus an Apple-calm
 * finishing pass (rounder inputs, calmer form-side canvas, softer focus ring)
 * scoped to this screen only. A successful login broadcasts on `authChannel`
 * (via `app/auth.ts#login`); this component does not navigate itself — the
 * shell's session hook reacts to the broadcast.
 */
export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    const result = await login(email, password);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      if (result.kind === 'invalid_credentials') setPassword('');
    }
  }

  return (
    <div className="auth-wrap">
      <aside className="auth-aside">
        <div className="logo-pill">
          <EkoLogo size="full" blend={false} />
        </div>
        <h2>Welcome</h2>
        <div className="foot">© Eko Bharat Ventures</div>
      </aside>

      <div className="auth-panel">
        <form className="auth-card" onSubmit={handleSubmit} noValidate>
          <div className="cardmark">
            <EkoLogo size="card" />
          </div>
          <div className="eyebrow">TARA</div>
          <h1>Sign in</h1>
          <p className="sub">Enter your User ID and password.</p>

          {error && (
            <div className="formerr" data-testid="login-error" role="alert">
              {error}
            </div>
          )}

          <div className="field">
            <label htmlFor="login-email">User ID</label>
            <input
              id="login-email"
              name="email"
              type="text"
              autoComplete="username"
              placeholder="Your User ID"
              autoCapitalize="none"
              autoCorrect="off"
              data-testid="login-email"
              value={email}
              disabled={submitting}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="Your password"
              data-testid="login-password"
              value={password}
              disabled={submitting}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn primary block"
            data-testid="login-submit"
            disabled={submitting}
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}

export default LoginPage;
