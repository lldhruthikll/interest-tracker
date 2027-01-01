// Principal coming back on a loan, and closing the loan. Interest already received is never touched here, so it
// stays in every total. All writes lock the loan row first.
const { HttpError, NotFound, ValidationError, parseId, fields } = require('../lib/errors');
const { parseAmountPaise, toPaise, fromPaise } = require('../lib/money');
const { todayIST, addDays, toDateOnly, toDbDate, isValidDateStr } = require('../lib/dates');
const { requireOwned } = require('../lib/ownerDb');
const { REPAYMENTS, editCopies, monthAround, interestDuePaise, runningPaise, statusOf, periodNameOf, getDueDatesForLoan,
  syncLoanInterestRecords, applyPaymentFIFO, reversePaymentAllocations, repriceAfter, lockLoans } = require('../services/interestService');
const { sendReceipt } = require('../services/receiptSms');
const { inr, borrowerOf } = require('../services/history');

class Rollback extends Error {} // private sentinel: aborts a preview's transaction
async function preview(req, res, run) {
  try {
    await req.db.$transaction(async (tx) => { throw Object.assign(new Rollback(), { result: await run(tx) }); });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
    res.json(e.result);
  }
}

// requireOwned (404), lock, then re-read so the checks see the last committed writer.
async function lockActive(tx, req) {
  const id = parseId(req.params.id);
  await lockLoans(tx, (await requireOwned(tx, 'loan', id)).borrowerId);
  const loan = await tx.loan.findUnique({ where: { id }, include: REPAYMENTS });
  if (loan.status !== 'ACTIVE') throw new HttpError(409, 'This loan is closed');
  await syncLoanInterestRecords(tx, id);
  return loan;
}

function checkDate(loan, date) {
  if (!isValidDateStr(date)) throw new ValidationError('date must be a valid YYYY-MM-DD date');
  if (date > todayIST()) throw new ValidationError('Date cannot be in the future');
  if (date < toDateOnly(loan.startDate)) throw new ValidationError('Date is before the loan started');
  const last = loan.repayments.at(-1);
  if (last && date < toDateOnly(last.date)) throw new ValidationError('Date is before the last repayment');
  return date;
}

async function repay(tx, req) {
  const loan = await lockActive(tx, req);
  const date = checkDate(loan, req.body.date);
  const amount = parseAmountPaise(req.body.amount);
  const principal = toPaise(loan.principal);
  if (amount > principal) throw new ValidationError(`That is more than the principal left (₹${(principal / 100).toLocaleString('en-IN')})`);
  if (amount === principal) throw new ValidationError('That is the whole principal. Use Close loan instead.');
  const before = toPaise(loan.monthlyInterest);
  const left = principal - amount;
  // same rate on what is left, unless the owner agreed something else
  const after = req.body.monthlyInterest != null && req.body.monthlyInterest !== '' ? parseAmountPaise(req.body.monthlyInterest)
    : Math.max(Math.min(before, 1), Math.round((before * left) / principal)); // never rounded down to nothing
  await tx.principalRepayment.create({ data: { loanId: loan.id, amount: fromPaise(amount), date: toDbDate(date),
    interestBefore: fromPaise(before), interestAfter: fromPaise(after), notes: fields(req.body, { notes: 'opt' }).notes ?? null } });
  await tx.loan.update({ where: { id: loan.id }, data: { principal: fromPaise(left), monthlyInterest: fromPaise(after) } });
  const kept = await repriceAfter(tx, loan.id, date);
  const now = await tx.loan.findUnique({ where: { id: loan.id }, include: REPAYMENTS });
  const { to } = monthAround(loan, addDays(date, 1)); // the first due after the repayment
  return { principalBefore: principal / 100, principalAfter: left / 100, interestBefore: before / 100, interestAfter: after / 100,
    month: { dueDate: to, amount: interestDuePaise(now, to) / 100 }, kept };
}

const previewRepayment = (req, res) => preview(req, res, (tx) => repay(tx, req));
const addRepayment = async (req, res) => res.status(201).json(await req.db.$transaction((tx) => repay(tx, req)));

// Only the latest: each one's interest starts from the one before it.
async function undoRepayment(req, res) {
  await req.db.$transaction(async (tx) => {
    const loan = await lockActive(tx, req);
    const last = loan.repayments.at(-1);
    if (!last) throw new NotFound('This loan has no principal repayment');
    // ?id= the one the page showed: another tab may have undone it already
    if (req.query.id && Number(req.query.id) !== last.id) throw new HttpError(409, 'The last principal repayment has changed since this page was loaded. Refresh the page.');
    await tx.principalRepayment.delete({ where: { id: last.id } });
    await tx.changeLog.create({ data: { action: 'DELETED', entity: 'PrincipalRepayment', entityId: last.id,
      title: `Principal repayment of ${inr(last.amount)} by ${await borrowerOf(tx, loan.id)} undone` } });
    await tx.loan.update({ where: { id: loan.id }, data: { principal: fromPaise(toPaise(loan.principal) + toPaise(last.amount)),
      monthlyInterest: last.interestBefore } });
    const n = loan.repayments.length; // months billed since the repayment forget the interest after it
    for (const r of await tx.interestRecord.findMany({ where: { loanId: loan.id } })) {
      if (r.rates?.length > n) await tx.interestRecord.update({ where: { id: r.id }, data: { rates: r.rates.slice(0, n) } });
    }
    // and so do the months kept aside: dropped by a start date edit, or in the copies of deleted payments
    const cut = (rates) => rates?.slice(0, n);
    if (loan.droppedMonths) await tx.loan.update({ where: { id: loan.id }, data: { droppedMonths: Object.fromEntries(Object.entries(loan.droppedMonths).map(([k, rates]) => [k, cut(rates)])) } });
    await editCopies(tx, loan, (m) => ({ rates: cut(m.rates) }));
    await repriceAfter(tx, loan.id, toDateOnly(last.date));
  });
  res.json({ undone: true });
}

// Bring the interest to the closing day: months after it are dropped (or cut to what was already paid on them), and
// the days since the last due date become a part month due that day.
async function bringTo(tx, loan, date) {
  const records = await tx.interestRecord.findMany({ where: { loanId: loan.id }, orderBy: { dueDate: 'asc' } });
  const { to } = monthAround(loan, date);
  const running = runningPaise(loan, date, records.find((r) => toDateOnly(r.dueDate) === to));
  let owedForRunning = running;
  let ahead = 0;
  const dropped = {};
  for (const r of records.filter((x) => toDateOnly(x.dueDate) > date)) {
    const paid = toPaise(r.paidAmount);
    if (!paid) { dropped[toDateOnly(r.dueDate)] = r.rates; await tx.interestRecord.delete({ where: { id: r.id } }); continue; }
    const holdsRunning = running > 0 && toDateOnly(r.dueDate) === to; // the running month, paid (partly) early
    const amount = holdsRunning ? Math.max(paid, running) : paid;
    if (holdsRunning) owedForRunning = 0;
    ahead += paid - (holdsRunning ? Math.min(paid, running) : 0);
    await tx.interestRecord.update({ where: { id: r.id }, data: { amount: fromPaise(amount), status: statusOf(paid, amount) } });
  }
  if (owedForRunning > 0) {
    // a month kept from an older start date can sit on this very day
    if (records.some((r) => toDateOnly(r.dueDate) === date)) throw new ValidationError('This loan already has a month due on that day. Choose another date.');
    await tx.interestRecord.create({ data: { loanId: loan.id, dueDate: toDbDate(date), periodName: periodNameOf(date), amount: fromPaise(owedForRunning) } });
  }
  const open = (await tx.interestRecord.findMany({ where: { loanId: loan.id } })).map((r) => toPaise(r.amount) - toPaise(r.paidAmount)).filter((x) => x > 0);
  const interestDue = open.reduce((s, x) => s + x, 0);
  const unpaid = records.filter((r) => toDateOnly(r.dueDate) <= date).reduce((s, r) => s + toPaise(r.amount) - toPaise(r.paidAmount), 0);
  return { unpaid, running: interestDue - unpaid, interestDue, ahead, dropped };
}

const previewSettle = (req, res) => preview(req, res, async (tx) => {
  const loan = await lockActive(tx, req);
  const r = await bringTo(tx, loan, checkDate(loan, req.body.date));
  return { principal: Number(loan.principal), unpaid: r.unpaid / 100, running: r.running / 100, interestDue: r.interestDue / 100, paidAhead: r.ahead / 100 };
});

const zeroOr = (v) => (v === 0 || v === '0' || v === '' ? 0 : parseAmountPaise(v));

// Body: { date, principalReturned, interestReceived, notes? }. What is not returned is written off, what is not received is waived.
async function settle(req, res) {
  const paymentId = await req.db.$transaction(async (tx) => {
    const loan = await lockActive(tx, req);
    const date = checkDate(loan, req.body.date);
    const { interestDue, dropped } = await bringTo(tx, loan, date);
    const returned = zeroOr(req.body.principalReturned);
    const received = zeroOr(req.body.interestReceived);
    const principal = toPaise(loan.principal);
    if (returned > principal) throw new ValidationError('Principal returned is more than the principal left');
    if (received > interestDue) throw new ValidationError('Interest received is more than the interest due');
    const notes = fields(req.body, { notes: 'opt' }).notes ?? null;

    await tx.principalRepayment.create({ data: { loanId: loan.id, amount: fromPaise(returned), writtenOff: fromPaise(principal - returned),
      date: toDbDate(date), interestBefore: loan.monthlyInterest, interestAfter: 0, settlement: true, monthsBefore: dropped, notes } });
    // closed before the money is applied, so none of it can go to months ahead
    await tx.loan.update({ where: { id: loan.id }, data: { status: 'CLOSED', closedOn: toDbDate(date), principal: 0 } });
    let payment = null;
    if (received) {
      payment = await tx.payment.create({ data: { borrowerId: loan.borrowerId, loanId: loan.id, amount: fromPaise(received),
        paymentDate: toDbDate(date), notes: notes ?? 'Received when the loan was closed' } });
      await applyPaymentFIFO(tx, { paymentId: payment.id, borrowerId: loan.borrowerId, loanId: loan.id, amountPaise: received });
    }
    for (const r of await tx.interestRecord.findMany({ where: { loanId: loan.id } })) {
      const paid = toPaise(r.paidAmount);
      const gap = toPaise(r.amount) - paid;
      if (gap > 0) await tx.interestRecord.update({ where: { id: r.id }, data: { amount: fromPaise(paid), waived: fromPaise(gap), status: paid ? 'PAID' : 'WAIVED' } });
    }
    return payment?.id;
  });
  res.json({ closed: true, ...(paymentId && { sms: await sendReceipt(req, 'loan', paymentId) }) });
}

// PUT /loans/:id/status { status: 'ACTIVE' }: undo the settlement. Loans closed before settlements existed just start again.
async function reopen(req, res) {
  const id = parseId(req.params.id);
  await requireOwned(req.db, 'loan', id);
  if (req.body.status === 'CLOSED') throw new HttpError(409, 'Refresh the page and use Close loan, which settles the principal and interest');
  if (req.body.status !== 'ACTIVE') throw new ValidationError('Status must be ACTIVE');
  await req.db.$transaction(async (tx) => {
    await lockLoans(tx, (await tx.loan.findUnique({ where: { id } })).borrowerId);
    const loan = await tx.loan.findUnique({ where: { id }, include: REPAYMENTS });
    if (loan.status === 'ACTIVE') return;
    if (!loan.closedOn) {
      await tx.loan.update({ where: { id }, data: { status: 'ACTIVE' } });
      return syncLoanInterestRecords(tx, id);
    }
    const closedOn = toDateOnly(loan.closedOn);
    const last = loan.repayments.find((r) => r.settlement);
    await tx.principalRepayment.delete({ where: { id: last.id } });
    await tx.loan.update({ where: { id }, data: { status: 'ACTIVE', closedOn: null,
      principal: fromPaise(toPaise(loan.principal) + toPaise(last.amount) + toPaise(last.writtenOff)) } });
    for (const r of await tx.interestRecord.findMany({ where: { loanId: id, waived: { gt: 0 } } })) {
      const amount = toPaise(r.amount) + toPaise(r.waived);
      await tx.interestRecord.update({ where: { id: r.id }, data: { amount: fromPaise(amount), waived: 0, status: statusOf(toPaise(r.paidAmount), amount) } });
    }
    // the closing day's part month is not on the schedule: take its money off, drop it, and apply that money again
    const partMonth = getDueDatesForLoan(toDateOnly(loan.startDate), closedOn).includes(closedOn) ? null
      : await tx.interestRecord.findFirst({ where: { loanId: id, dueDate: toDbDate(closedOn) }, include: { allocations: true } });
    const moved = [];
    if (partMonth) {
      for (const paymentId of new Set(partMonth.allocations.map((a) => a.paymentId))) {
        moved.push(await tx.payment.findUnique({ where: { id: paymentId } }));
        await reversePaymentAllocations(paymentId, tx);
        await tx.paymentAllocation.deleteMany({ where: { paymentId } });
      }
      await tx.interestRecord.delete({ where: { id: partMonth.id } });
    }
    await syncLoanInterestRecords(tx, id);
    for (const [due, rates] of Object.entries(last.monthsBefore ?? {})) {
      if (rates) await tx.interestRecord.updateMany({ where: { loanId: id, dueDate: toDbDate(due), paidAmount: 0 }, data: { rates } });
    }
    await repriceAfter(tx, id, closedOn);
    for (const p of moved) await applyPaymentFIFO(tx, { paymentId: p.id, borrowerId: p.borrowerId, loanId: p.loanId, amountPaise: toPaise(p.amount) });
  });
  res.json(await req.db.loan.findUnique({ where: { id } }));
}

module.exports = { previewRepayment, addRepayment, undoRepayment, previewSettle, settle, reopen };
