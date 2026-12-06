import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { Branch, Role, User } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { Alert, Button, Card, Field, PageTitle, Pager, StatusBadge, Table, useAction, useLoad } from '../../components/ui';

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
    if (u.isActive && !window.confirm(`Deactivate ${u.fullName}? They will be signed out and cannot be assigned new jobs.`)) return;
    const ok = await run(() => api.patch(`/users/${u.id}`, { isActive: !u.isActive }));
    if (ok !== undefined) await list.reload();
  };

  return (
    <>
      <PageTitle>Staff</PageTitle>
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card
            actions={
              <select aria-label="Role filter" className="input w-auto" value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
                <option value="">All roles</option>
                {[...STAFF_ROLES, 'CUSTOMER'].map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}
              </select>
            }
          >
            {list.error && <Alert>{list.error}</Alert>}
            <Table
              rows={list.data?.data ?? []}
              empty="No users."
              columns={[
                { header: 'Name', cell: (u) => u.fullName },
                { header: 'Email', cell: (u) => u.email },
                { header: 'Role', cell: (u) => u.role.replace('_', ' ') },
                { header: 'Status', cell: (u) => <StatusBadge status={u.isActive ? 'ACTIVE' : 'INACTIVE'} /> },
                {
                  header: '',
                  cell: (u) =>
                    u.id !== profile?.id && u.role !== 'CUSTOMER' ? (
                      <Button variant="ghost" disabled={busy} onClick={() => void toggleActive(u)}>{u.isActive ? 'Deactivate' : 'Reactivate'}</Button>
                    ) : null,
                },
              ]}
            />
            {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
          </Card>
        </div>
        <Card title="New staff account">
          <form onSubmit={create} className="space-y-3">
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
            <Button type="submit">Create account</Button>
          </form>
        </Card>
      </div>
    </>
  );
}
