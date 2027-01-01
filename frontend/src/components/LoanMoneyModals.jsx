import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { Button, Modal, Field, ErrorNote, InsetCard } from './ui';
import { formatINR, formatDate, periodLabel, todayIST } from '../lib/format';

// Asks the server what a change would do, shortly after typing stops. The figures always come from the real calculation.
function usePreview(ask, key) {
  const [state, setState] = useState({ data: null, error: '', key: null });
  const live = useRef(0);
  useEffect(() => {
    const n = ++live.current;
    if (key === null) { setState({ data: null, error: '', key }); return undefined; }
    const t = setTimeout(() => ask()
      .then((data) => n === live.current && setState({ data, error: '', key }))
      .catch((e) => n === live.current && setState({ data: null, error: e.message, key })), 300);
    return () => { live.current += 1; clearTimeout(t); };
  }, [key]);
  return { ...state, ready: !!state.data && state.key === key }; // not ready while the figures belong to an earlier date or amount
}

const Line = ({ k, children }) => <div className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="text-right font-extrabold tabnum">{children}</dd></div>;

export function PrincipalReturnedModal({ loan, onClose, onDone }) {
  const [f, setF] = useState({ amount: '', date: todayIST(), monthlyInterest: '', notes: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const { data: p, error: why, ready } = usePreview(() => api.previewRepayment(loan.id, f), Number(f.amount) > 0 && f.date ? `${f.amount}|${f.date}|${f.monthlyInterest}` : null);
  const submit = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try { await api.addRepayment(loan.id, { ...f, notes: f.notes.trim() }); onDone(); }
    catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <Modal open title="Principal returned" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm font-semibold text-muted">For part of the principal ({formatINR(loan.principal)} left). It is not counted as income. If all of it came back, use Close loan.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount returned (₹)" type="number" min="0.01" step="0.01" required value={f.amount} onChange={set('amount')} />
          <Field label="Date" type="date" required max={todayIST()} value={f.date} onChange={set('date')} />
          <Field label="New monthly interest (₹)" type="number" min="0.01" step="0.01" placeholder={p ? String(p.interestAfter) : 'Same rate as now'} value={f.monthlyInterest} onChange={set('monthlyInterest')} />
          <Field label="Notes (optional)" value={f.notes} onChange={set('notes')} />
        </div>
        <ErrorNote>{error || why}</ErrorNote>
        {p && (
          <InsetCard className="!p-4 text-sm font-semibold" aria-live="polite">
            <dl className="space-y-1">
              <Line k="Principal">{formatINR(p.principalBefore)} → {formatINR(p.principalAfter)}</Line>
              <Line k="Monthly interest">{formatINR(p.interestBefore)} → {formatINR(p.interestAfter)}</Line>
              <Line k={`Due ${formatDate(p.month.dueDate)}`}>{formatINR(p.month.amount)}</Line>
            </dl>
            {p.month.amount !== p.interestAfter && <p className="mt-2 text-muted">That month is split by days: the old interest up to {formatDate(f.date)}, the new one after it.</p>}
            {p.kept.length > 0 && <p className="mt-2 text-muted">Already paid, so left as they are: {p.kept.map((m) => `${periodLabel(m.dueDate.slice(0, 7))} (${formatINR(m.amount)})`).join(', ')}.</p>}
          </InsetCard>
        )}
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !ready}>{busy ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
    </Modal>
  );
}

const gap = (due, got) => Math.max(0, Math.round((due - (Number(got) || 0)) * 100) / 100);

export function CloseLoanModal({ loan, onClose, onDone }) {
  const [date, setDate] = useState(todayIST());
  const [typed, setTyped] = useState({}); // undefined = everything that is due
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { data: p, error: why, ready } = usePreview(() => api.previewSettle(loan.id, { date }), date || null);
  const principal = typed.principal ?? String(p?.principal ?? '');
  const interest = typed.interest ?? String(p?.interestDue ?? '');
  const submit = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try { await api.settleLoan(loan.id, { date, principalReturned: principal, interestReceived: interest, notes: notes.trim() }); onDone(); }
    catch (err) { setError(err.message); setBusy(false); }
  };
  const lost = p && [[gap(p.principal, principal), 'of principal written off (counts as a loss)'], [gap(p.interestDue, interest), 'of interest waived']].filter(([v]) => v > 0);
  return (
    <Modal open title="Close loan" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm font-semibold text-muted">Interest stops on the closing date. The loan and everything you received on it stay in your records and totals.</p>
        <Field label="Closing date" type="date" required max={todayIST()} value={date} onChange={(e) => setDate(e.target.value)} />
        <ErrorNote>{error || why}</ErrorNote>
        {p && (
          <>
            <InsetCard className="!p-4 text-sm font-semibold">
              <dl className="space-y-1">
                <Line k="Principal left">{formatINR(p.principal)}</Line>
                <Line k="Unpaid months">{formatINR(p.unpaid)}</Line>
                <Line k="Days since the last due date">{formatINR(p.running)}</Line>
                <Line k="Interest due">{formatINR(p.interestDue)}</Line>
              </dl>
              {p.paidAhead > 0 && <p className="mt-2 text-muted">{formatINR(p.paidAhead)} was paid for time after this date. It stays recorded as received; if you give it back, that is between you two.</p>}
            </InsetCard>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Principal returned (₹)" type="number" min="0" step="0.01" required value={principal} onChange={(e) => setTyped({ ...typed, principal: e.target.value })} />
              <Field label="Interest received now (₹)" type="number" min="0" step="0.01" required value={interest} onChange={(e) => setTyped({ ...typed, interest: e.target.value })} />
            </div>
            <Field label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
            {lost.length > 0 && <p className="text-sm font-bold" aria-live="polite">{lost.map(([v, w]) => `${formatINR(v)} ${w}`).join(' · ')}</p>}
          </>
        )}
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !ready}>{busy ? 'Closing…' : 'Close loan'}</Button>
        </div>
      </form>
    </Modal>
  );
}
