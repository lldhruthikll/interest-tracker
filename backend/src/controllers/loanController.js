const { syncLoanInterestRecords, applyPaymentFIFO, lockLoans, moveMonths } = require('../services/interestService');
const { toPaise, fromPaise, parseAmountPaise } = require('../lib/money');
const { toDateOnly, toDbDate, isValidDateStr } = require('../lib/dates');
const { HttpError, ValidationError, NotFound, parseId, fields } = require('../lib/errors');
const { requireOwned } = require('../lib/ownerDb');
const { sendReceipt } = require('../services/receiptSms');
const { monthLabel } = require('./reminderController');

async function createLoan(req, res) {
  const { borrowerId, principal, monthlyInterest, startDate } = req.body;

  if (!borrowerId || !principal || !monthlyInterest || !startDate) {
    throw new ValidationError('Borrower ID, Principal, Monthly Interest, and Start Date are required');
  }
  if (!isValidDateStr(startDate)) throw new ValidationError('Enter a valid start date');

  const borrower = await requireOwned(req.db, 'borrower', parseId(borrowerId));

  const loanWithRecords = await req.db.$transaction(async (tx) => {
    const newLoan = await tx.loan.create({
      data: {
        borrowerId: borrower.id,
        principal: fromPaise(parseAmountPaise(principal)),
        monthlyInterest: fromPaise(parseAmountPaise(monthlyInterest)),
        startDate: toDbDate(startDate),
        dueDay: Number(startDate.slice(8, 10)),
        status: 'ACTIVE',
        ...fields(req.body, { notes: 'opt' }),
      },
    });
    await syncLoanInterestRecords(tx, newLoan.id);
    return tx.loan.findUnique({ where: { id: newLoan.id }, include: { interestRecords: true } });
  });

  return res.status(201).json(loanWithRecords);
}

async function updateLoan(req, res) {
  const id = parseId(req.params.id);
  const { principal, monthlyInterest, startDate } = req.body;

  if (startDate && !isValidDateStr(startDate)) throw new ValidationError('Enter a valid start date');

  // One transaction: a failure can't leave the old and new schedules' dues side by side.
  const updatedLoan = await req.db.$transaction(async (tx) => {
    await lockLoans(tx, (await requireOwned(tx, 'loan', id)).borrowerId);
    const existing = await tx.loan.findUnique({ where: { id } }); // re-read: it may have been closed while waiting
    if (existing.closedOn) throw new HttpError(409, 'This loan is closed. Re-open it to edit it.');
    // `was`: the principal and interest the form showed. A repayment recorded meanwhile must not be overwritten.
    const { was } = req.body;
    if (was && (Number(was.principal) !== Number(existing.principal) || Number(was.monthlyInterest) !== Number(existing.monthlyInterest))) {
      throw new HttpError(409, 'This loan was changed since the form was opened. Close the form, refresh the page and try again.');
    }
    const firstBack = startDate && await tx.principalRepayment.findFirst({ where: { loanId: id }, orderBy: { date: 'asc' } });
    if (firstBack && startDate > toDateOnly(firstBack.date)) throw new ValidationError('Start date is after the first principal repayment');

    const updated = await tx.loan.update({
      where: { id },
      data: {
        ...(principal !== undefined && { principal: fromPaise(parseAmountPaise(principal)) }),
        ...(monthlyInterest !== undefined && { monthlyInterest: fromPaise(parseAmountPaise(monthlyInterest)) }),
        ...(startDate && { startDate: toDbDate(startDate), dueDay: Number(startDate.slice(8, 10)) }),
        ...fields(req.body, { notes: 'opt' }),
      },
    });

    if (startDate && startDate !== toDateOnly(existing.startDate)) await moveMonths(tx, id, toDateOnly(existing.startDate));

    if (updated.status === 'ACTIVE') await syncLoanInterestRecords(tx, id);
    return updated;
  });

  return res.json(updatedLoan);
}

// Money received on a loan must stay in the totals, so loans are only ever closed (settlementController).
async function deleteLoan(req, res) {
  await requireOwned(req.db, 'loan', parseId(req.params.id));
  throw new HttpError(409, 'Loans cannot be deleted. Close the loan instead; what you received stays in your totals.');
}

// "Mark paid" on one month. Body { amount } is optional (default: what is left on the month). The amount goes to
// this month first; anything over its balance follows the normal order (oldest unpaid, then months ahead).
async function clearInterestRecord(req, res) {
  const id = parseId(req.params.id);
  const payment = await req.db.$transaction(async (tx) => {
    const find = () => tx.interestRecord.findUnique({ where: { id }, include: { loan: true } });
    const first = await find();
    if (!first) throw new NotFound('Interest record not found');
    await lockLoans(tx, first.loan.borrowerId);
    const record = await find();
    if (!record) throw new NotFound('Interest record not found');

    const pendingPaise = toPaise(record.amount) - toPaise(record.paidAmount);
    if (pendingPaise <= 0) throw new ValidationError('This record is already fully paid');
    const amountPaise = req.body?.amount != null ? parseAmountPaise(req.body.amount) : pendingPaise;
    const take = Math.min(amountPaise, pendingPaise);

    const payment = await tx.payment.create({
      data: {
        borrowerId: record.loan.borrowerId,
        loanId: record.loanId,
        amount: fromPaise(amountPaise),
        paymentDate: new Date(),
      },
    });
    const newPaid = toPaise(record.paidAmount) + take;
    await tx.interestRecord.update({
      where: { id: record.id },
      data: { paidAmount: fromPaise(newPaid), status: newPaid >= toPaise(record.amount) ? 'PAID' : 'PARTIALLY_PAID' },
    });
    await tx.paymentAllocation.create({
      data: { paymentId: payment.id, interestRecordId: record.id, amount: fromPaise(take) },
    });
    if (amountPaise > take) {
      const { leftoverPaise } = await applyPaymentFIFO(tx, { paymentId: payment.id, borrowerId: record.loan.borrowerId, loanId: record.loanId, amountPaise: amountPaise - take });
      // a closed loan has no months ahead: refuse rather than record money that lands nowhere
      if (leftoverPaise > 0) throw new ValidationError(`Only ₹${((amountPaise - leftoverPaise) / 100).toLocaleString('en-IN')} can go to this loan's months`);
    }
    return nameMonths(tx, payment.id);
  });

  return res.json({ message: 'Payment recorded', sms: await sendReceipt(req, 'loan', payment.id) });
}

// Notes that name the months a payment paid, e.g. "For: Apr 2026, May 2026 (part)" (same wording as the app).
async function nameMonths(tx, paymentId) {
  const allocs = await tx.paymentAllocation.findMany({ where: { paymentId }, include: { interestRecord: true }, orderBy: { id: 'asc' } });
  const months = allocs.map((a) => `${monthLabel(toDateOnly(a.interestRecord.dueDate).slice(0, 7))}${toPaise(a.interestRecord.paidAmount) < toPaise(a.interestRecord.amount) ? ' (part)' : ''}`);
  return tx.payment.update({ where: { id: paymentId }, data: { notes: `For: ${months.join(', ')}` } });
}

module.exports = {
  createLoan,
  updateLoan,
  deleteLoan,
  clearInterestRecord,
  nameMonths,
};
