import { useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { AuditLog } from '../../api/types';
import { Alert, Button, Card, Field, PageTitle, Pager, Table, formatDate, useLoad } from '../../components/ui';

const PAGE_SIZE = 50;
const ENTITY_TYPES = ['subscription', 'payment', 'installation_job', 'activation_override_request', 'user', 'customer', 'address', 'branch', 'service', 'plan'];

/** Read-only, append-only audit trail (Branch Admins see their branch only). */
export function AuditPage() {
  const [draft, setDraft] = useState({ entityType: '', entityId: '', action: '', from: '', to: '' });
  const [filters, setFilters] = useState(draft);
  const [page, setPage] = useState(1);
  const list = useLoad(() => api.page<AuditLog>('/audit-logs', { ...filters, page, pageSize: PAGE_SIZE }), [filters, page]);

  const apply = (e: FormEvent) => {
    e.preventDefault();
    setFilters(draft);
    setPage(1);
  };

  return (
    <>
      <PageTitle>Audit log</PageTitle>
      <Card>
        <form onSubmit={apply} className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="Entity type">
            <select className="input" value={draft.entityType} onChange={(e) => setDraft({ ...draft, entityType: e.target.value })}>
              <option value="">Any</option>
              {ENTITY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="Entity id"><input className="input" value={draft.entityId} onChange={(e) => setDraft({ ...draft, entityId: e.target.value })} /></Field>
          <Field label="Action (or prefix.)"><input className="input" placeholder="e.g. payment." value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })} /></Field>
          <Field label="From"><input className="input" type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></Field>
          <Field label="To (exclusive)"><input className="input" type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></Field>
          <div className="flex items-end"><Button type="submit" className="w-full">Filter</Button></div>
        </form>
        {list.error && <Alert>{list.error}</Alert>}
        <Table
          rows={list.data?.data ?? []}
          empty="No audit entries match."
          columns={[
            { header: 'When', cell: (a) => <span className="whitespace-nowrap">{formatDate(a.createdAt, true)}</span> },
            { header: 'Action', cell: (a) => <code className="text-xs">{a.action}</code> },
            { header: 'Entity', cell: (a) => <span className="text-xs">{a.entityType}<br /><code>{a.entityId.slice(0, 8)}…</code></span> },
            { header: 'By', cell: (a) => (a.actor ? `${a.actor.fullName}` : <em className="text-slate-500">system</em>) },
            {
              header: 'Details',
              cell: (a) => (
                <details className="text-xs">
                  <summary className="cursor-pointer text-indigo-700">metadata</summary>
                  <pre className="mt-1 max-w-md overflow-x-auto rounded bg-slate-50 p-2">{JSON.stringify(a.metadata, null, 2)}</pre>
                  {a.requestId && <span className="text-slate-500">request {a.requestId}</span>}
                </details>
              ),
            },
          ]}
        />
        {list.data && <Pager page={page} pageSize={PAGE_SIZE} total={list.data.meta.total} onPage={setPage} />}
      </Card>
    </>
  );
}
