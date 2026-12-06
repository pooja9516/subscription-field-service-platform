import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { icons } from '../components/icons';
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
      <PageTitle description="Your sign-in details and password.">Account</PageTitle>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card title="Signed in as">
          <div className="mb-5 flex items-center gap-4">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-lg font-bold text-white shadow-lg shadow-indigo-500/25">
              {(profile?.fullName ?? '?').split(/s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-base font-semibold text-slate-900">{profile?.fullName}</span>
              <span className="mt-0.5 inline-flex rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-600/15 ring-inset">{profile?.role.replace('_', ' ')}</span>
            </span>
          </div>
          <dl className="space-y-3 text-sm">
            <div className="flex items-center gap-3"><dt className="text-slate-400">{icons.user({ className: 'h-4 w-4' })}<span className="sr-only">Name</span></dt><dd className="font-medium text-slate-800">{profile?.fullName}</dd></div>
            <div className="flex items-center gap-3"><dt className="text-slate-400">{icons.mail({ className: 'h-4 w-4' })}<span className="sr-only">Email</span></dt><dd className="truncate font-medium text-slate-800">{profile?.email}</dd></div>
            {profile?.branch && <div className="flex items-center gap-3"><dt className="text-slate-400">{icons.catalog({ className: 'h-4 w-4' })}<span className="sr-only">Branch</span></dt><dd className="font-medium text-slate-800">{profile.branch.name}</dd></div>}
          </dl>
        </Card>
        <Card title="Change password">
          <form onSubmit={save} className="space-y-4">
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
            <div className="flex justify-end border-t border-slate-100 pt-4">
              <Button type="submit">{icons.lock({ className: 'h-4 w-4' })}Change password</Button>
            </div>
          </form>
        </Card>
      </div>
    </>
  );
}
