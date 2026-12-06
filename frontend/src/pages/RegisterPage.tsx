import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ApiError } from '../api/client';
import type { Branch } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Alert, Button, Field, useLoad } from '../components/ui';

/** Customer self-registration. The API always creates a CUSTOMER, whatever is sent. */
export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const branches = useLoad(() => api.get<Branch[]>('/branches/public'), []);
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '', branchId: '' });
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      await register({ ...form, ...(form.phone ? {} : { phone: undefined }) });
      navigate('/my-details', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) setFieldErrors(err.fieldErrors);
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-8">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Create a customer account</h1>
        {error && <Alert>{error}</Alert>}
        <Field label="Full name" error={fieldErrors.fullName}>
          <input className="input" required value={form.fullName} onChange={set('fullName')} />
        </Field>
        <Field label="Email" error={fieldErrors.email}>
          <input className="input" type="email" required value={form.email} onChange={set('email')} />
        </Field>
        <Field label="Phone (optional)" error={fieldErrors.phone}>
          <input className="input" value={form.phone} onChange={set('phone')} />
        </Field>
        <Field label="Password (8+ characters, a letter and a number)" error={fieldErrors.password}>
          <input className="input" type="password" autoComplete="new-password" required value={form.password} onChange={set('password')} />
        </Field>
        <Field label="Your nearest branch" error={fieldErrors.branchId ?? branches.error ?? undefined}>
          <select className="input" required value={form.branchId} onChange={set('branchId')}>
            <option value="">Choose a branch…</option>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </Field>
        <Button type="submit" disabled={busy} className="w-full">{busy ? 'Creating…' : 'Create account'}</Button>
        <p className="text-center text-sm text-slate-600">
          Already registered? <Link className="text-indigo-700 hover:underline" to="/login">Sign in</Link>
        </p>
      </form>
    </div>
  );
}
