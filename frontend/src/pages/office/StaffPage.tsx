import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { Branch, Role, User } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { icons } from '../../components/icons';
import { Alert, Button, Card, Field, PageTitle, Pager, StatusBadge, Table, useAction, useDialog, useLoad } from '../../components/ui';

const PAGE_SIZE = 20;
const STAFF_ROLES: Role[] = ['SUPER_ADMIN', 'BRANCH_ADMIN', 'FIELD_ENGINEER'];

/** Staff accounts. Branch Admins manage engineers of their own branch; Super Admins manage all staff. */
export function StaffPage() {
  const { profile, hasRole } = useAuth();
  const isSuper = hasRole('SUPER_ADMIN');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const list = useLoad(() => api.page<User>('/users', { role, page, pageSize: PAGE_SIZE }), [role, page]);
  const branches = useLoad(() => (isSuper ? api.page<Branch>('/branches', { pageSize: 100 }).then((r) => r.data) : Promise.resolve([] as Branch[])), [isSuper]);
  const { busy, error, run } = useAction();
  const dialog = useDialog();

  const allowedRoles = isSuper ? STAFF_ROLES : (['FIELD_ENGINEER'] as Role[]);
  const [form, setForm] = useState({ fullName: '', email: '', phone: '', password: '', role: allowedRoles[0] as string, branchId: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});
    const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim() !== ''));
    try {
      await api.post('/users', body);
      setForm({ ...form, fullName: '', email: '', phone: '', password: '' });
      await list.reload();
    } catch (err) {
      if (err instanceof ApiError) setFieldErrors(err.fieldErrors);
      setFormError(err instanceof Error ? err.message : 'Could not create the user');
    }
  };

  const toggleActive = async (u: User) => {
    if (u.isActive && !(await dialog.confirm({ title: `Deactivate ${u.fullName}?`, message: 'They will be signed out and cannot be assigned new jobs.', confirmLabel: 'Deactivate', danger: true }))) return;
    const ok = await run(() => api.patch(`/users/${u.id}`, { isActive: !u.isActive }));
    if (ok !== undefined) await list.reload();
  };

  return (
    <>
      <PageTitle description="Accounts for admins and field engineers. Deactivate someone to sign them out.">Staff</PageTitle>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card
            title="Team"
            actions={
              <select aria-label="Role filter" className="input w-auto" value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
                <option value="">All roles</option>
                {[...STAFF_ROLES, 'CUSTOMER'].map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}
              </select>
            }
          >
            {list.error && <div className="mb-4"><Alert>{list.error}</Alert></div>}
            <Table
              loading={list.loading}
              rows={list.data?.data ?? []}
              empty="No users."
              columns={[
                { header: 'Name', cell: (u) => (
                  <span className="flex items-center gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-600">{u.fullName.charAt(0).toUpperCase()}</span>
                    <span className="font-semibold text-slate-900">{u.fullName}</span>
                  </span>
                ) },
                { header: 'Email', cell: (u) => <span className="text-slate-500">{u.email}</span> },
                { header: 'Role', cell: (u) => <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap text-slate-600">{u.role.replace('_', ' ')}</span> },
                { header: 'Status', cell: (u) => <StatusBadge status={u.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
                {
                  header: '',
                  cell: (u) =>
                    u.id !== profile?.id && u.role !== 'CUSTOMER' ? (
                      <Button variant={u.isActive ? 'danger-ghost' : 'secondary'} disabled={busy} onClick={() => void toggleActive(u)}>{u.isActive ? 'Deactivate' : 'Reactivate'}</Button>
                    ) : null,
                },
              ]}
            />
            {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
          </Card>
        </div>
        <Card title={<span className="flex items-center gap-2">{icons.plus({ className: 'h-4 w-4 text-indigo-500' })}New staff account</span>}>
          <form onSubmit={create} className="space-y-4">
            {formError && <Alert>{formError}</Alert>}
            <Field label="Full name" error={fieldErrors.fullName}><input className="input" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></Field>
            <Field label="Email" error={fieldErrors.email}><input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Phone (optional)" error={fieldErrors.phone}><input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Initial password" error={fieldErrors.password}><input className="input" type="password" autoComplete="new-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Field label="Role" error={fieldErrors.role}>
              <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {allowedRoles.map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}
              </select>
            </Field>
            {isSuper && form.role !== 'SUPER_ADMIN' && (
              <Field label="Branch" error={fieldErrors.branchId}>
                <select className="input" required value={form.branchId} onChange={(e) => setForm({ ...form, branchId: e.target.value })}>
                  <option value="">Choose…</option>
                  {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
            )}
            <Button type="submit" className="w-full">Create account</Button>
          </form>
        </Card>
      </div>
    </>
  );
}
