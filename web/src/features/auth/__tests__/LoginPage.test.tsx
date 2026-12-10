import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LoginPage } from '../LoginPage';
import { authChannel } from '../../../app/auth';

// docs/architecture/frontend-session-integration.md §3/§8 — the login screen's submit flow
// must keep behaving identically after the redesign (docs/product/changes/DESIGN-CHANGE.md
// §6.1: "no behaviour change"). A 200 emits "login" on the auth channel and
// never navigates itself; a 401 shows the inline error, clears only the
// password, and does not log the user in.

function jsonResponse(status: number, body: unknown): Response {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as Response;
}

describe('LoginPage', () => {
  it('carries the documented fields and testids', () => {
    render(<LoginPage />);
    expect(screen.getByTestId('login-email')).toBeInTheDocument();
    expect(screen.getByTestId('login-password')).toBeInTheDocument();
    expect(screen.getByTestId('login-submit')).toBeInTheDocument();
    expect(screen.queryByTestId('login-error')).not.toBeInTheDocument();
  });

  it('renders the real Eko logo twice: aside pill + card mark', () => {
    const { container } = render(<LoginPage />);
    const logos = container.querySelectorAll('.logo-pill .eko-logo, .cardmark .eko-logo');
    expect(logos).toHaveLength(2);
    const images = screen.getAllByRole('img', { name: 'Eko' });
    expect(images).toHaveLength(2);
  });

  it('renders the aside logo without the white-drop blend (sits on its own white pill)', () => {
    const { container } = render(<LoginPage />);
    const asideLogo = container.querySelector('.logo-pill .eko-logo');
    expect(asideLogo).not.toHaveClass('eko-logo--blend');
  });

  it('keeps the two-column split and the "no behaviour change" fields from the prior screen (DESIGN-CHANGE §6.1)', () => {
    const { container } = render(<LoginPage />);
    expect(container.querySelector('.auth-wrap')).toBeInTheDocument();
    expect(container.querySelector('.auth-aside')).toBeInTheDocument();
    expect(container.querySelector('.auth-panel')).toBeInTheDocument();
    // Just a User ID and a password: no extra options for non-technical users.
    expect(screen.getByLabelText('User ID')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(screen.queryByText('Keep me signed in')).not.toBeInTheDocument();
    expect(screen.queryByText('Forgot password?')).not.toBeInTheDocument();
  });

  it('200 -> emits "login" with the actor, shows no error', async () => {
    const actor = { role: 'business_admin', businessId: 'biz_sample', userId: 'user_sample_admin' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { actor })));
    const onLogin = vi.fn();
    const off = authChannel.on('login', onLogin);
    const user = userEvent.setup();

    render(<LoginPage />);
    await user.type(screen.getByTestId('login-email'), 'admin@sample-business.example');
    await user.type(screen.getByTestId('login-password'), 'ChangeMe!Sample2026');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(actor));
    expect(screen.queryByTestId('login-error')).not.toBeInTheDocument();
    off();
  });

  it('401 -> shows "Incorrect User ID or password.", does not emit "login"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(401, { error: { code: 'invalid_credentials', message: 'nope' } }),
      ),
    );
    const onLogin = vi.fn();
    const off = authChannel.on('login', onLogin);
    const user = userEvent.setup();

    render(<LoginPage />);
    await user.type(screen.getByTestId('login-email'), 'wrong@example.com');
    await user.type(screen.getByTestId('login-password'), 'bad-password');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-error')).toHaveTextContent(
      'Incorrect User ID or password.',
    );
    expect(onLogin).not.toHaveBeenCalled();
    expect(screen.getByTestId('login-password')).toHaveValue('');
    off();
  });

  it('disables the submit button while the request is in flight', async () => {
    let resolveFetch!: (r: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
      ),
    );
    const user = userEvent.setup();

    render(<LoginPage />);
    await user.type(screen.getByTestId('login-email'), 'admin@sample-business.example');
    await user.type(screen.getByTestId('login-password'), 'ChangeMe!Sample2026');
    await user.click(screen.getByTestId('login-submit'));

    expect(screen.getByTestId('login-submit')).toBeDisabled();
    resolveFetch(jsonResponse(200, { actor: { role: 'operator', businessId: null, userId: 'u-1' } }));
    await waitFor(() => expect(screen.getByTestId('login-submit')).not.toBeDisabled());
  });
});
