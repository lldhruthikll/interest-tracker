import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { Button, Card, ErrorNote, Loading, PageHeader } from '../../components/ui';
import { maskText, formatINR, formatAnyDate } from '../../lib/format';

const WORD = { CREATED: 'Added', UPDATED: 'Changed', DELETED: 'Deleted', RESTORED: 'Restored', ACCOUNT: 'Account' };
const MONEY = new Set(['amount', 'principal', 'monthlyInterest', 'defaultAmount', 'writtenOff', 'interestBefore', 'interestAfter']);
const words = (k) => k.replace(/Id$/, '').replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, (c) => c.toUpperCase());
const show = (k, v) => (v === null || v === '' ? 'empty' : v === true ? 'on' : v === false ? 'off' : MONEY.has(k) ? formatINR(v)
  : /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatAnyDate(v) : String(v));
const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

export default function HistoryPage() {
  const [rows, setRows] = useState(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback((before) => api.getHistory(before)
    .then((d) => { setRows((r) => (before ? [...r, ...d.rows] : d.rows)); setMore(d.more); }).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const restore = async (h) => {
    setError(''); setBusy(true);
    try { await api.restoreDeleted(h.id); await load(); } catch (e) { setError(`${maskText(h.title)}: ${e.message}`); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-6">
      <PageHeader inline title="Change history" sub="Everything added, changed or deleted, newest first">
        <Link className="btn" to="/settings">Back</Link>
      </PageHeader>
      <ErrorNote>{error}</ErrorNote>
      {!rows ? !error && <Loading /> : (
        <Card>
          {rows.length === 0 && <p className="py-6 text-center font-bold text-muted">Nothing yet. Changes are listed from now on.</p>}
          <ul className="divide-y divide-line">
            {rows.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                <div className="min-w-0">
                  <p className="font-extrabold">{!/ (closed|re-opened|undone)$| returned by /.test(h.title) && <span className="text-muted">{WORD[h.action] || h.action}: </span>}{maskText(h.title)}</p>
                  {h.changes && <p className="text-sm font-semibold">{Object.entries(h.changes)
                    .map(([k, [a, b]]) => (k.endsWith('Id') && k !== 'upiId' ? `${words(k)} changed` : `${words(k)}: ${show(k, a)} → ${show(k, b)}`)).join(' · ')}</p>}
                  <p className="text-sm font-semibold text-muted">{formatAnyDate(h.at)}, {time.format(new Date(h.at))}{h.restoredAt ? ' · restored since' : ''}</p>
                </div>
                {h.canRestore && <Button variant="secondary" className="!px-3 !py-1.5 text-sm" disabled={busy} onClick={() => restore(h)} aria-label={`Restore ${maskText(h.title)}`}>Restore</Button>}
              </li>
            ))}
          </ul>
          {more && <Button variant="secondary" className="mt-4 w-full" onClick={() => load(rows.at(-1).id)}>Show older</Button>}
        </Card>
      )}
    </div>
  );
}
