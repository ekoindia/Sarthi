import React, { useState } from 'react';
import { Drawer } from '../../entities/components/Drawer';
import { Field, TextField } from '../../entities/components/FormField';
import { createUser } from '../api/usersApi';
import { TeamApiError, type CreateUserInput, type TeamUser } from '../types';

const ROLE_OPTIONS: Array<{ value: CreateUserInput['role']; label: string; hint: string }> = [
  { value: 'standard_user', label: 'Leader (view only)', hint: 'Sees every page and number, changes nothing. Can write instructions to the agents.' },
  { value: 'business_admin', label: 'Business admin', hint: 'Everything a standard user can do, plus manage this team.' },
];

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';

function generatePassword(length = 14): string {
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join('');
}

export function AddUserDrawer({
  businessName,
  onClose,
  onCreated,
}: {
  businessName: string | null;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<CreateUserInput['role']>('standard_user');
  const [password, setPassword] = useState(() => generatePassword());
  const [revealed, setRevealed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<TeamUser | null>(null);
  const [copied, setCopied] = useState<'email' | 'password' | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setFieldErrors({});
    setFormError(null);
    try {
      const { user } = await createUser({ email: email.trim(), role, password });
      setCreated(user);
    } catch (err) {
      if (err instanceof TeamApiError) {
        if (err.fieldErrors?.length) {
          setFieldErrors(Object.fromEntries(err.fieldErrors.map((f) => [f.field, f.reason])));
        }
        setFormError(err.message);
      } else {
        setFormError('Something went wrong, try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function copy(value: string, which: 'email' | 'password') {
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(which);
      setTimeout(() => setCopied(null), 1500);
    });
  }

  if (created) {
    return (
      <Drawer
        title="Add user"
        context={businessName ? `New login for ${businessName}` : undefined}
        onClose={() => {
          onCreated();
          onClose();
        }}
        footer={
          <button
            type="button"
            className="efd-btn efd-sm efd-primary"
            onClick={() => {
              onCreated();
              onClose();
            }}
            data-testid="team-handoff-done"
          >
            Done
          </button>
        }
      >
        <div className="efd-notice" role="status" aria-live="polite">
          <strong>{created.email}</strong> added as {created.role === 'business_admin' ? 'Business admin' : 'Leader (view only)'}.
        </div>

        <div className="efd-cred" data-testid="team-credential-block">
          <div className="efd-cred-row">
            <span className="efd-lbl">Email</span>
            <span className="efd-mono">{created.email}</span>
            <button type="button" className="efd-btn efd-sm efd-ghost efd-copy" onClick={() => copy(created.email, 'email')}>
              {copied === 'email' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div className="efd-cred-row">
            <span className="efd-lbl">Password</span>
            <span className="efd-mono" data-testid="team-credential-password">
              {password}
            </span>
            <button
              type="button"
              className="efd-btn efd-sm efd-ghost efd-copy"
              onClick={() => copy(password, 'password')}
            >
              {copied === 'password' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="efd-notice efd-notice-warn">
          This password won't be shown again. Copy it now and share it with your teammate through a channel you
          trust.
        </div>
      </Drawer>
    );
  }

  return (
    <Drawer
      title="Add user"
      context={businessName ? `New login for ${businessName}` : undefined}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="efd-btn efd-sm efd-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="add-user-form"
            className="efd-btn efd-sm efd-primary"
            disabled={submitting}
            data-testid="team-create-submit"
          >
            {submitting ? 'Creating…' : 'Create user'}
          </button>
        </>
      }
    >
      <form onSubmit={handleSubmit} id="add-user-form">
        <Field label="Email" required error={fieldErrors.email} hint="They'll sign in with this email.">
          <TextField
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="team-email-input"
          />
        </Field>

        <div className="efd-field">
          <label>Role</label>
          <div className="efd-seg" role="radiogroup" aria-label="Role">
            {ROLE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={role === opt.value}
                className={`efd-chip ${role === opt.value ? 'efd-on' : ''}`}
                onClick={() => setRole(opt.value)}
                data-testid={`team-role-${opt.value}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="efd-hint">{ROLE_OPTIONS.find((o) => o.value === role)?.hint}</div>
          {fieldErrors.role && <div className="efd-msg-err">{fieldErrors.role}</div>}
        </div>

        <Field
          label="Initial password"
          required
          error={fieldErrors.password}
          hint="You'll hand this to your teammate on the next screen. It's stored hashed — we never show it again."
        >
          <div className="efd-reveal-row">
            <input
              className="efd-inp"
              type={revealed ? 'text' : 'password'}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              data-testid="team-password-input"
            />
            <button
              type="button"
              className="efd-btn efd-sm efd-ghost efd-reveal"
              onClick={() => setRevealed((v) => !v)}
              aria-label={revealed ? 'Hide password' : 'Show password'}
            >
              {revealed ? 'Hide' : 'Show'}
            </button>
            <button
              type="button"
              className="efd-btn efd-sm efd-ghost"
              onClick={() => setPassword(generatePassword())}
              data-testid="team-generate-password"
            >
              Generate
            </button>
          </div>
        </Field>

        {formError && !fieldErrors.email && !fieldErrors.password && !fieldErrors.role && (
          <div className="efd-notice efd-notice-danger" role="alert">
            {formError}
          </div>
        )}
      </form>
    </Drawer>
  );
}
