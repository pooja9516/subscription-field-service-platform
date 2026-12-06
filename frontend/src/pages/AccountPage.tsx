import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Alert, Button, Card, Field, PageTitle, useForm } from '../components/ui';

export function AccountPage() {
  const { profile } = useAuth();
  const f = useForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [mismatch, setMismatch] = useState(false);
  const [saved, setSaved] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const { currentPassword, newPassword, confirmPassword } = f.form;
    setMismatch(newPassword !== confirmPassword);
    if (newPassword !== confirmPassword) return;
    if (await f.submit(() => api.post('/auth/change-password', { currentPassword, newPassword }))) setSaved(true);
  };

  return (
    <>
      <PageTitle>Account</PageTitle>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Signed in as">
          <dl className="space-y-2 text-sm">
            <div><dt className="text-slate-500">Name</dt><dd>{profile?.fullName}</dd></div>
            <div><dt className="text-slate-500">Email</dt><dd>{profile?.email}</dd></div>
          </dl>
        </Card>
        <Card title="Change password">
          <form onSubmit={save} className="space-y-3">
            {saved && <Alert kind="success">Password changed. Use the new password next time you sign in.</Alert>}
            {f.error && <Alert>{f.error}</Alert>}
            <Field label="Current password" error={f.fieldErrors.currentPassword}>
              <input className="input" type="password" autoComplete="current-password" required {...f.bind('currentPassword')} />
            </Field>
            <Field label="New password (8+ characters, a letter and a number)" error={f.fieldErrors.newPassword}>
              <input className="input" type="password" autoComplete="new-password" required {...f.bind('newPassword')} />
            </Field>
            <Field label="Repeat new password" error={mismatch ? 'does not match the new password' : undefined}>
              <input className="input" type="password" autoComplete="new-password" required {...f.bind('confirmPassword')} />
            </Field>
            <Button type="submit">Change password</Button>
          </form>
        </Card>
      </div>
    </>
  );
}
