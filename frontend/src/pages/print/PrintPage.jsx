import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { Button, ErrorNote, Loading } from '../../components/ui';
import { formatINR, formatDate, formatAnyDate, periodLabel, toDateInput, todayIST } from '../../lib/format';

// Statement or receipt on plain paper; "Save as PDF" is the browser's own print dialog (works with any script and font).
const METHOD = { CASH: 'Cash', UPI: 'UPI', BANK: 'Bank', CHEQUE: 'Cheque', ADVANCE: 'From advance' };
const n = Number;
const sum = (rows, f) => rows.reduce((s, r) => s + Math.round(n(f(r)) * 100), 0) / 100;

function Sheet({ title, columns, rows, empty }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 text-[16px] font-bold">{title}</h2>
      {rows.length === 0 ? <p>{empty}</p> : (
        <table className="w-full border-collapse text-sm">
          <thead><tr>{columns.map(([h, , right]) => <th key={h} scope="col" className={`border-b-2 border-black py-1.5 pr-2 ${right ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i} className="break-inside-avoid">{columns.map(([h, f, right]) => <td key={h} className={`border-b border-neutral-300 py-1.5 pr-2 align-top ${right ? 'text-right tabnum' : ''}`}>{f(r)}</td>)}</tr>)}</tbody>
        </table>
      )}
    </section>
  );
}
const Facts = ({ items }) => (
  <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
    {items.filter(([, v]) => v).map(([k, v]) => <React.Fragment key={k}><dt className="text-neutral-600">{k}</dt><dd className="font-semibold">{v}</dd></React.Fragment>)}
  </dl>
);

// Same shape for a tenant and a borrower, so there is one layout.
function tenant(a) {
  const cat = a.unit.place.category;
  const byId = new Map(a.dues.map((d) => [d.id, d]));
  const back = (type) => sum(a.advances.filter((e) => e.type === type), (e) => e.amount);
  const keptFor = a.advances.filter((e) => e.type === 'RETAINED').map((e) => e.notes).filter(Boolean).join(', ');
  return {
    ended: a.status === 'ENDED',
    extraLabel: a.status === 'ENDED' ? 'Refunded at move-out' : 'Kept as credit', refunded: back('CREDIT_REFUNDED'),
    name: a.payer.name, phone: a.payer.phone, what: `${cat.name}, ${cat.unitLabel} ${a.unit.name}${cat.placeLabel ? ` (${a.unit.place.name})` : ''}`,
    facts: [['Since', formatAnyDate(a.startDate)], ['Ended', a.endDate && formatAnyDate(a.endDate)], ['Advance kept', back('RETAINED') > 0 && `${formatINR(back('RETAINED'))}${keptFor ? ` (${keptFor})` : ''}`], ['Advance returned', back('REFUNDED') > 0 && formatINR(back('REFUNDED'))], ['Advance held', a.balances.advanceHeldPaise > 0 && formatINR(a.balances.advanceHeldPaise / 100)],
      ['Credit', a.balances.creditPaise > 0 && formatINR(a.balances.creditPaise / 100)]],
    ledgers: [{ title: 'Month by month', rows: a.dues.map((d) => ({ month: periodLabel(d.period), due: d.dueDate, amount: n(d.amount), paid: n(d.paidAmount) })) }],
    payments: a.payments.map((p) => ({ id: p.id, date: p.paymentDate, amount: n(p.amount), how: METHOD[p.method] || p.method, notes: p.notes,
      parts: p.allocations.filter((x) => byId.has(x.dueId)).map((x) => [periodLabel(byId.get(x.dueId).period), n(x.amount)]) })),
  };
}
function borrower(b) {
  return {
    name: b.name, phone: b.phone, what: 'Loan interest', facts: [['Address', b.address]],
    ledgers: b.loans.map((l) => {
      const back = sum(l.repayments, (r) => r.amount);
      const off = sum(l.repayments, (r) => r.writtenOff);
      const lent = Math.round((n(l.principal) + back + off) * 100) / 100;
      return {
        title: `Loan of ${formatINR(lent)} from ${formatDate(l.startDate)}${l.status === 'CLOSED' ? `, closed${l.closedOn ? ` ${formatDate(l.closedOn)}` : ''}` : ''}`,
        note: `${l.status === 'ACTIVE' ? `Principal left ${formatINR(l.principal)}. Monthly interest ${formatINR(l.monthlyInterest)}. ` : ''}${l.repayments.filter((r) => n(r.amount) > 0)
          .map((r) => `Principal returned ${formatINR(r.amount)} on ${formatDate(r.date)}.`).join(' ')}${off ? ` Written off ${formatINR(off)}.` : ''}`,
        // nobody owes the unpaid months of a closed loan
        rows: l.interestRecords.map((r) => ({ month: r.periodName, due: r.dueDate, amount: n(l.status === 'ACTIVE' ? r.amount : r.paidAmount), paid: n(r.paidAmount), waived: n(r.waived) })),
      };
    }),
    payments: b.payments.map((p) => ({ id: p.id, date: p.paymentDate, amount: n(p.amount), how: '', notes: p.notes,
      parts: p.allocations.map((x) => [x.interestRecord?.periodName || 'Interest', n(x.amount)]) })),
  };
}

export default function PrintPage({ kind }) {
  const { id, paymentId } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    (kind === 'tenant' ? api.getAgreement(id).then(tenant) : api.getBorrowerById(id).then(borrower)).then(setD).catch((e) => setError(e.message));
  }, [kind, id]);
  const pay = d && paymentId && d.payments.find((p) => String(p.id) === paymentId);
  const title = paymentId ? 'Payment receipt' : 'Statement';
  useEffect(() => { // the browser suggests the tab's title as the PDF's file name
    if (!d) return undefined;
    const old = document.title;
    document.title = `${title} - ${d.name} - ${pay ? toDateInput(pay.date) : todayIST()}`;
    return () => { document.title = old; };
  }, [d, pay, title]);

  if (error || (d && paymentId && !pay)) return <div className="p-6"><ErrorNote>{error || 'Payment not found'}</ErrorNote></div>;
  if (!d) return <Loading />;
  // a month part-paid ahead is not owed yet: only what was paid on it counts in the totals. After a move-out every month left is owed.
  const ahead = (r) => !d.ended && String(r.due).slice(0, 10) > todayIST() && r.paid < r.amount;
  const rows = d.ledgers.flatMap((l) => l.rows).map((r) => (ahead(r) ? { ...r, amount: r.paid } : r));
  const extra = pay && Math.round((pay.amount - sum(pay.parts, (x) => x[1])) * 100) / 100;
  return (
    <div className="mx-auto max-w-3xl p-3 sm:p-6 print:max-w-none print:p-0">
      <div className="mb-4 flex justify-between gap-3 print:hidden">
        <Button variant="secondary" onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate(kind === 'tenant' ? `/agreements/${id}` : `/lending/borrowers/${id}`, { replace: true }))}>Back</Button>
        <Button onClick={() => window.print()}>Print or save as PDF</Button>
      </div>
      <article className="overflow-x-auto rounded-xl bg-white p-6 text-black shadow print:rounded-none print:p-0 print:shadow-none sm:p-10">
        <header className="flex items-start justify-between gap-4 border-b-2 border-black pb-4">
          <div><h1 className="text-2xl font-black">{title}</h1><p className="text-sm">From {user.upiName || user.name}</p></div>
          <p className="text-right text-sm">{pay ? <>Receipt no. {kind === 'tenant' ? 'R' : 'L'}{pay.id}<br />{formatAnyDate(pay.date)}</> : formatDate(todayIST())}</p>
        </header>
        <Facts items={[['Name', d.name], ['Phone', d.phone], ['For', d.what], ...(pay ? [['Paid by', pay.how], ['Notes', pay.notes]] : d.facts)]} />
        {pay ? (
          <>
            <p className="mt-6 text-3xl font-black tabnum">{formatINR(pay.amount)} received</p>
            <Sheet title="Applied to" rows={extra > 0 ? [...pay.parts, [d.extraLabel || 'Kept as credit', extra]] : pay.parts} empty="Not applied to a month yet."
              columns={[['Month', (x) => x[0]], ['Amount', (x) => formatINR(x[1]), true]]} />
          </>
        ) : (
          <>
            {d.ledgers.map((l, i) => (
              <div key={i}>
                <Sheet title={l.title} rows={l.rows} empty="No months due yet." columns={[['Month', (r) => r.month], ['Due date', (r) => formatDate(r.due)], ['Amount', (r) => formatINR(r.amount), true],
                  ['Paid', (r) => formatINR(r.paid), true], ['Left', (r) => `${formatINR(r.amount - r.paid)}${ahead(r) ? ' (not due yet)' : ''}${r.waived > 0 ? ` (${formatINR(r.waived)} waived)` : ''}`, true]]} />
                {l.note?.trim() && <p className="mt-2 text-sm">{l.note}</p>}
              </div>
            ))}
            <Sheet title="Payments" rows={d.payments} empty="No payments yet." columns={[['Date', (p) => formatAnyDate(p.date)], ['For', (p) => p.parts.map((x) => x[0]).join(', ') || '-'],
              ['Notes', (p) => [p.how, p.notes].filter(Boolean).join(', ')], ['Amount', (p) => formatINR(p.amount), true]]} />
            <dl className="mt-6 ml-auto w-64 space-y-1 border-t-2 border-black pt-3 text-sm">
              {[['Total due', sum(rows, (r) => r.amount)], ['Paid', sum(rows, (r) => r.paid)], ...(d.refunded > 0 ? [['Paid extra, refunded', d.refunded]] : []), ['Balance', sum(rows, (r) => r.amount - r.paid)]].map(([k, v]) => (
                <div key={k} className="flex justify-between font-bold"><dt>{k}</dt><dd className="tabnum">{formatINR(v)}</dd></div>))}
            </dl>
          </>
        )}
      </article>
    </div>
  );
}
