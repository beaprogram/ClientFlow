import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import type { SessionUser } from '@clientflow/shared';
import { api, ApiError } from '../../lib/api';
import { homeFor, useMe } from '../../lib/auth';
import { usePageTitle } from '../../lib/usePageTitle';

const DEMO = [
  { email: 'maya@clientflow.test', label: 'Maya Chen (client)' },
  { email: 'sam@clientflow.test', label: 'Sam Rivera (client)' },
  { email: 'ops@clientflow.test', label: 'Olivia Ortiz (operations)' },
];

export function Login() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  usePageTitle('Sign in');

  if (me) return <Navigate to={homeFor(me.role)} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user } = await api<{ user: SessionUser }>('POST', '/auth/login', { email, password });
      qc.setQueryData(['me'], user);
      navigate(from && from.startsWith(homeFor(user.role)) ? from : homeFor(user.role), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? 'Email or password is incorrect.' : 'Could not sign in. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="container narrow">
      <div className="card">
        <h1>Sign in</h1>
        <form onSubmit={onSubmit} noValidate>
          {error && <div className="alert alert-error" role="alert">{error}</div>}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </div>
      <div className="card card-muted">
        <h2 className="h3">Demo accounts</h2>
        <p className="hint">All data is fictional. Password for every account: <code>demo-password</code></p>
        <ul className="demo-list">
          {DEMO.map((d) => (
            <li key={d.email}>
              <button type="button" className="btn-link" onClick={() => { setEmail(d.email); setPassword('demo-password'); }}>
                {d.label}
              </button>
              <span className="muted"> {d.email}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
