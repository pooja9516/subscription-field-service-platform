import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { Alert, Button, Field, useAction } from '../components/ui';
import { homeFor } from '../App';
import { AuthShell } from '../components/AuthShell';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const profile = await run(() => login(email, password));
    if (profile) navigate(homeFor(profile.role), { replace: true });
  };

  return (
    <AuthShell title="Sign in" subtitle="Welcome back. Enter your details to open your dashboard.">
      <form onSubmit={submit} className="space-y-5">
        {error && <Alert>{error}</Alert>}
        <Field label="Email">
          <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button type="submit" disabled={busy} className="h-10 w-full">{busy ? 'Signing in…' : 'Sign in'}</Button>
        <p className="text-center text-sm text-slate-500">
          New customer? <Link className="font-semibold text-indigo-600 hover:text-indigo-500" to="/register">Create an account</Link>
        </p>
      </form>
    </AuthShell>
  );
}
