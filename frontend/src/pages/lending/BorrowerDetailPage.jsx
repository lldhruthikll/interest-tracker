import React, { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { Plus, IndianRupee, Pencil, Trash2, Square, CheckSquare } from 'lucide-react';
import { api } from '../../api/client';
import PaidFold from '../../components/PaidFold';
import { Button, Card, StatCard, StatusPill, Table, EmptyState, Loading, ErrorNote, SmsToggle, Modal, Field, WhatsAppButton } from '../../components/ui';
import MarkPaidTape, { describe, stepFor } from '../../components/MarkPaidTape';
import { PrincipalReturnedModal, CloseLoanModal } from '../../components/LoanMoneyModals';
import LoanFormModal from '../../components/LoanFormModal';
import PaymentModal from '../../components/PaymentModal';
import BorrowerFormModal from '../../components/BorrowerFormModal';
import { formatINR, formatDate, formatAnyDate, ordinal, periodLabel, todayIST } from '../../lib/format';
import { loanTapeMonths } from '../../lib/tape';

// "Mark paid": the adding-machine tape plus the amount box. onSave(amount) does the API call.
function MarkPaidModal({ title, months, onSave, onClose }) {
  const [amount, setAmount] = useState(String(Math.max(0, months[0].due - months[0].paid)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!(Number(amount) > 0)) return setError('Enter the amount received');
    setBusy(true);
    try { await onSave(Number(amount)); } catch (err) { setError(err.message); setBusy(false); }
  };
  return (
    <Modal open title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorNote>{error}</ErrorNote>
        <MarkPaidTape months={months} amount={amount} onAmount={(a) => setAmount(String(a))} step={stepFor(months[0].due)} />
        <p className="text-sm font-bold text-muted" aria-live="polite">{describe(months, amount)}</p>
        <Field label="Amount received (₹)" type="number" min="0" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</Button>
        </div>
      </form>
    </Modal>
  );
}

// What was given at the start: what is left plus everything returned or written off.
const lentOf = (loan) => loan.repayments.reduce((s, r) => s + Number(r.amount) + Number(r.writtenOff), Number(loan.principal));

export default function BorrowerDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [borrower, setBorrower] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const [isLoanModalOpen, setIsLoanModalOpen] = useState(false);
  const [loanToEdit, setLoanToEdit] = useState(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentToEdit, setPaymentToEdit] = useState(null);
  const [isEditBorrowerModalOpen, setIsEditBorrowerModalOpen] = useState(false);

  const fetchBorrowerDetail = async () => {
    try {
      setLoading(true);
      setError('');
      setBorrower(await api.getBorrowerById(id));
    } catch (err) {
      setError(err.message || 'Failed to fetch borrower profile');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchBorrowerDetail(); }, [id]);

  // Confirm, run the call, refresh; API {error} text is shown inline.
  const act = async (message, call, failPrefix, after = fetchBorrowerDetail) => {
    if (!window.confirm(message)) return;
    try {
      setActionError('');
      await call();
      after();
    } catch (err) {
      setActionError(`${failPrefix}: ${err.message}`);
    }
  };

  const [loanMoney, setLoanMoney] = useState(null); // { loan, close: true } to close it, { loan } for principal returned
  const handleReopen = (loan) => act(loan.closedOn
    ? 'Re-open this loan? The principal and any waived interest become due again, and interest runs from where it stopped. Interest you received stays.'
    : 'Re-open this loan? Interest since it was closed is added.', () => api.reopenLoan(loan.id), 'Failed to re-open loan');
  const handleUndoRepayment = (loan) => act('Undo the last principal repayment? The principal and monthly interest go back to what they were before it.',
    () => api.undoRepayment(loan.id, loan.repayments.at(-1).id), 'Failed to undo');
  const handleDeletePayment = (paymentId) =>
    act('Delete this payment? Its months become unpaid again. You can restore it from Settings → Change history.', () => api.deletePayment(paymentId), 'Failed to delete payment');
  const [payFor, setPayFor] = useState(null); // { loan, rec } for a month on the ledger; { loan } to pay the next month early
  const handleClearInterestRecord = (loan, rec) => setPayFor({ loan, rec });
  const savePay = async (amount) => {
    const { loan, rec } = payFor;
    if (rec) await api.clearInterestRecord(rec.id, amount);
    else await api.recordPayment({ borrowerId: borrower.id, loanId: loan.id, amount, paymentDate: todayIST(), nameMonths: true, early: loan.upcomingDueDate });
    setPayFor(null);
    fetchBorrowerDetail();
  };
  const handleDeleteBorrower = () =>
    act(`Delete borrower ${borrower.name}? You can restore it from Settings → Change history.`, () => api.deleteBorrower(borrower.id), 'Failed to delete borrower', () => navigate('/lending/borrowers'));

  if (loading && !borrower) return <Loading>Loading profile…</Loading>;

  if (error || !borrower) {
    return (
      <div className="space-y-4">
        <Link to="/lending/borrowers" className="font-extrabold text-ink hover:underline">Back to borrowers</Link>
        <ErrorNote>{error || 'Borrower not found'}</ErrorNote>
      </div>
    );
  }

  const { summary = {}, loans = [], payments = [] } = borrower;
  // payments on a loan closed through Close loan can't change until it is re-opened
  const settledRecords = new Set(loans.filter((l) => l.closedOn).flatMap((l) => l.interestRecords.map((r) => r.id)));
  const locked = (p) => p.allocations.some((a) => settledRecords.has(a.interestRecordId));

  const ledgerColumns = (loan) => [
    { key: 'clear', m: 'off', header: 'Clear', render: (rec) => rec.status === 'PAID'
      ? <CheckSquare size={20} aria-label="Paid" role="img" />
      : rec.status !== 'WAIVED' && <button type="button" onClick={() => handleClearInterestRecord(loan, rec)} aria-label={`Mark ${rec.periodName} as paid`} className="rounded p-0.5"><Square size={20} /></button> },
    { key: 'periodName', m: 'title', header: 'Period', render: (rec) => <span className="font-extrabold">{rec.periodName}</span> },
    { key: 'dueDate', header: 'Due date', render: (rec) => formatDate(rec.dueDate) },
    { key: 'amount', m: 'amount', header: 'Amount due', align: 'right', render: (rec) => formatINR(Number(rec.amount) + Number(rec.waived)) },
    { key: 'paidAmount', header: 'Paid', align: 'right', render: (rec) => formatINR(rec.paidAmount) },
    { key: 'pending', header: 'Pending', align: 'right', render: (rec) => formatINR(rec.amount - rec.paidAmount) },
    { key: 'status', m: 'pill', header: 'Status', render: (rec) => (
      <span className="flex items-center gap-2">
        <StatusPill status={rec.status} />
        {Number(rec.waived) > 0 && rec.status === 'PAID' && <span className="text-sm font-semibold text-muted">{formatINR(rec.waived)} waived</span>}
        {rec.status !== 'PAID' && rec.status !== 'WAIVED' && <button type="button" onClick={() => handleClearInterestRecord(loan, rec)} className="text-sm font-extrabold text-ink underline">Mark paid</button>}
      </span>
    ) },
  ];

  const paymentColumns = [
    { key: 'date', m: 'title', header: 'Date', render: (p) => formatAnyDate(p.paymentDate) },
    { key: 'amount', m: 'amount', header: 'Amount paid', align: 'right', render: (p) => <span className="font-black">{formatINR(p.amount)}</span> },
    { key: 'alloc', m: 'plain', header: 'Allocated periods (FIFO)', render: (p) => p.allocations
      .map((a) => `${a.interestRecord?.periodName || 'Period'} (${formatINR(a.amount)})`).join(', ') || 'General Payment' },
    { key: 'notes', m: 'plain', header: 'Notes', render: (p) => p.notes || '-' },
    { key: 'actions', m: 'act', header: 'Actions', render: (p) => (
      <span className="flex gap-2">
        <Link className="btn !px-3 !py-1.5 text-sm" to={`/print/borrowers/${borrower.id}/payments/${p.id}`}>Receipt</Link>
        {locked(p) ? <span className="self-center text-sm font-bold text-muted">Locked</span> : <>
        <button type="button" className="btn !p-2" aria-label="Edit payment" title="Edit payment" onClick={() => { setPaymentToEdit(p); setIsPaymentModalOpen(true); }}><Pencil size={16} /></button>
        <button type="button" className="btn !p-2" aria-label="Delete payment" title="Delete payment" onClick={() => handleDeletePayment(p.id)}><Trash2 size={16} /></button></>}
      </span>
    ) },
  ];

  return (
    <div className="space-y-6">
      <Link to="/lending/borrowers" className="inline-block font-extrabold text-ink hover:underline">Back to borrowers list</Link>

      <Card>
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="min-w-0">
            <h1 className="flex items-center gap-3 text-2xl font-black [overflow-wrap:anywhere]">
              <span className="min-w-0">{borrower.name}</span>
              <button type="button" className="btn !p-2" aria-label="Edit borrower info" title="Edit borrower info" onClick={() => setIsEditBorrowerModalOpen(true)}><Pencil size={16} /></button>
              {!loans.length && !payments.length && <button type="button" className="btn !p-2" aria-label="Delete borrower" title="Delete borrower" onClick={handleDeleteBorrower}><Trash2 size={16} /></button>}
            </h1>
            <p className="mt-1 font-semibold text-muted">{borrower.phone}{borrower.address ? ` • ${borrower.address}` : ''}</p>
            {borrower.notes && <p className="glass-in mt-2 inline-block rounded-xl px-3 py-1.5 text-sm font-semibold text-muted">Notes: {borrower.notes}</p>}
            <div className="mt-2">
              <SmsToggle key={borrower.id} checked={borrower.smsReminders} label="Send SMS interest reminders and receipts"
                onSave={(v) => api.updateBorrower(borrower.id, { smsReminders: v })} />
            </div>
          </div>
          <div className="actions wide-first flex flex-wrap items-center gap-3 md:justify-end">
            <WhatsAppButton whatsapp={borrower.whatsapp} />
            <Link className="btn" to={`/print/borrowers/${borrower.id}`}>Statement</Link>
            <Button variant="secondary" onClick={() => { setLoanToEdit(null); setIsLoanModalOpen(true); }}><Plus size={16} /> Add New Loan</Button>
            <Button onClick={() => { setPaymentToEdit(null); setIsPaymentModalOpen(true); }}><IndianRupee size={16} /> Record Payment</Button>
          </div>
        </div>

        <div className="mt-6 stats grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label="Active principal" value={formatINR(summary.totalPrincipal)} tone="paid" />
          <StatCard label="Monthly interest" value={formatINR(summary.totalMonthlyInterest)} tone="neutral" />
          <StatCard label="Total pending interest" value={formatINR(summary.totalPendingAmount)} tone="advance" />
          <StatCard label="Next due date" value={summary.nextDueDate ? formatDate(summary.nextDueDate) : 'N/A'} tone="partial" />
        </div>
      </Card>

      <ErrorNote>{actionError}</ErrorNote>

      <section className="space-y-4">
        <h2 className="text-xl font-black">Loan accounts ({loans.length})</h2>
        {loans.length === 0 ? (
          <EmptyState title="No loans yet">No loans recorded for this borrower. Use "Add New Loan" to create one.</EmptyState>
        ) : loans.map((loan) => (
          <Card key={loan.id}>
            <div className="flex flex-col justify-between gap-3 pb-4 sm:flex-row sm:flex-wrap sm:items-center">
              <div className="sm:grow sm:basis-80">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-lg font-black tabnum">{loan.closedOn ? `Lent: ${formatINR(lentOf(loan))}` : `Principal: ${formatINR(loan.principal)}`}</span>
                  <span className={`pill ${loan.status === 'ACTIVE' ? 'tone-paid' : 'tone-neutral'}`}>{loan.status === 'ACTIVE' ? 'Active' : 'Closed'}</span>
                </div>
                <p className="mt-1 grid gap-y-0.5 text-sm sm:flex sm:flex-wrap sm:gap-x-3 font-semibold text-muted">
                  <span>Monthly interest: <strong className="text-ink">{formatINR(loan.monthlyInterest)}</strong></span>
                  {loan.closedOn && <span>Closed: <strong className="text-ink">{formatDate(loan.closedOn)}</strong></span>}
                  <span>Start date: <strong className="text-ink">{formatDate(loan.startDate)}</strong></span>
                  <span>Due day: <strong className="text-ink">{ordinal(loan.dueDay)} of every month</strong></span>
                </p>
                {loan.notes && <p className="glass-in mt-2 inline-block whitespace-pre-line rounded-xl px-3 py-1.5 text-sm font-semibold text-muted">Loan notes / asset details: {loan.notes}</p>}
              </div>
              <div className="actions flex shrink-0 flex-wrap items-center gap-2">
                {!loan.closedOn && <Button variant="secondary" className="!px-3 !py-2 text-sm" onClick={() => { setLoanToEdit(loan); setIsLoanModalOpen(true); }}><Pencil size={14} /> Edit</Button>}
                {loan.status === 'ACTIVE' ? <>
                  <Button variant="secondary" className="!px-3 !py-2 text-sm" onClick={() => setLoanMoney({ loan })}>Principal returned</Button>
                  <Button variant="secondary" className="!px-3 !py-2 text-sm" onClick={() => setLoanMoney({ loan, close: true })}>Close loan</Button>
                </> : <Button variant="secondary" className="!px-3 !py-2 text-sm" onClick={() => handleReopen(loan)}>Re-open</Button>}
              </div>
            </div>
            {loan.repayments.length > 0 && (
              <div className="mb-5">
                <h3 className="mb-3 text-sm font-extrabold text-muted">Principal returned ({formatINR(lentOf(loan))} lent, {formatINR(loan.principal)} left)</h3>
                <Table rows={loan.repayments} columns={[
                  { key: 'date', m: 'title', header: 'Date', render: (r) => formatDate(r.date) },
                  { key: 'amount', m: 'amount', header: 'Returned', align: 'right', render: (r) => formatINR(r.amount) },
                  { key: 'interest', header: 'Monthly interest', align: 'right', render: (r) => (r.settlement ? 'Loan closed' : `${formatINR(r.interestBefore)} → ${formatINR(r.interestAfter)}`) },
                  { key: 'notes', m: 'plain', header: 'Notes', render: (r) => [Number(r.writtenOff) > 0 && `${formatINR(r.writtenOff)} written off`, r.notes].filter(Boolean).join(' · ') },
                  { key: 'act', m: 'act', header: '', align: 'right', render: (r) => (loan.status === 'ACTIVE' && r === loan.repayments.at(-1)
                    ? <Button variant="secondary" className="!px-3 !py-1.5 text-sm" onClick={() => handleUndoRepayment(loan)}>Undo</Button> : '') },
                ]} />
              </div>
            )}
            <h3 className="mb-3 text-sm font-extrabold text-muted">Monthly interest ledger <span className="hidden sm:inline">(check to clear due)</span></h3>
            <PaidFold isPaid={(r) => r.status === 'PAID'} columns={ledgerColumns(loan)} rows={loan.interestRecords} empty="No monthly interest due yet." />
            {loan.upcomingDueDate && <p className="mt-3 flex flex-wrap items-center gap-3 text-sm font-semibold text-muted">
              <span>Next: <strong className="text-ink">{periodLabel(loan.upcomingDueDate.slice(0, 7))}</strong> · due {formatDate(loan.upcomingDueDate)} · {formatINR(loan.upcoming[0]?.amount ?? loan.monthlyInterest)}</span>
              <button type="button" onClick={() => setPayFor({ loan })} className="font-extrabold text-ink underline">Mark paid early</button>
            </p>}
          </Card>
        ))}
      </section>

      <Card>
        <h2 className="mb-4 text-xl font-black">Payment history ({payments.length})</h2>
        <Table columns={paymentColumns} rows={payments} empty="No payments recorded yet." />
      </Card>

      <LoanFormModal
        isOpen={isLoanModalOpen}
        onClose={() => { setIsLoanModalOpen(false); setLoanToEdit(null); }}
        onSuccess={fetchBorrowerDetail}
        borrowerId={borrower.id}
        borrowerName={borrower.name}
        loanToEdit={loanToEdit}
      />
      <PaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => { setIsPaymentModalOpen(false); setPaymentToEdit(null); }}
        onSuccess={fetchBorrowerDetail}
        initialBorrowerId={borrower.id}
        paymentToEdit={paymentToEdit}
      />
      {loanMoney && React.createElement(loanMoney.close ? CloseLoanModal : PrincipalReturnedModal, { loan: loanMoney.loan,
        onClose: () => setLoanMoney(null), onDone: () => { setLoanMoney(null); fetchBorrowerDetail(); } })}
      {payFor && <MarkPaidModal title={`Mark paid · ${periodLabel(loanTapeMonths(payFor.loan, payFor.rec)[0].period)}`} months={loanTapeMonths(payFor.loan, payFor.rec)}
        onSave={savePay} onClose={() => setPayFor(null)} />}
      <BorrowerFormModal isOpen={isEditBorrowerModalOpen} onClose={() => setIsEditBorrowerModalOpen(false)} onSuccess={fetchBorrowerDetail} borrowerToEdit={borrower} />
    </div>
  );
}
