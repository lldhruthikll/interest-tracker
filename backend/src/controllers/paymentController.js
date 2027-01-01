const { allocatePaymentFIFO, applyPaymentFIFO, reversePaymentAllocations, bringBackMonths, lockLoans, refuseLost } = require('../services/interestService');
const { toPaise, fromPaise, parseAmountPaise } = require('../lib/money');
const { todayIST, istDate, toDateOnly, isValidDateStr } = require('../lib/dates');
const { HttpError, ValidationError, parseId, fields } = require('../lib/errors');
const { requireOwned } = require('../lib/ownerDb');
const { sendReceipt } = require('../services/receiptSms');
const { logDelete } = require('../services/history');
const { nameMonths } = require('./loanController');

// A date sent with a payment: a real day, not in the future, not before the loan it is for (or the borrower's first).
async function paidOn(db, value, { borrowerId, loanId }) {
  const at = typeof value === 'string' && isValidDateStr(value.slice(0, 10)) ? new Date(value) : new Date(NaN);
  if (isNaN(at)) throw new ValidationError('Enter a valid payment date');
  if (istDate(at) > todayIST()) throw new ValidationError('Payment date cannot be in the future');
  const first = await db.loan.findFirst({ where: { borrowerId, ...(loanId && { id: loanId }) }, orderBy: { startDate: 'asc' } });
  if (first && istDate(at) < toDateOnly(first.startDate)) throw new ValidationError('Payment date is before the loan started');
  return at;
}

async function recordPayment(req, res) {
  const { borrowerId, loanId, amount, paymentDate } = req.body;

  if (!borrowerId || !amount) throw new ValidationError('Borrower ID and Amount are required');
  const amountPaise = parseAmountPaise(amount);

  const borrower = await requireOwned(req.db, 'borrower', parseId(borrowerId));
  const loan = loanId ? await requireOwned(req.db, 'loan', parseId(loanId)) : null;
  if (loan && loan.borrowerId !== borrower.id) throw new ValidationError('Loan does not belong to this borrower');

  const result = await allocatePaymentFIFO(req.db, {
    borrowerId: borrower.id,
    loanId: loan ? loan.id : null,
    amountPaise,
    ...fields(req.body, { notes: 'opt' }),
    paymentDate: paymentDate ? await paidOn(req.db, paymentDate, { borrowerId: borrower.id, loanId: loan?.id }) : new Date(),
    early: isValidDateStr(req.body.early) ? req.body.early : undefined,
  });

  if (req.body.nameMonths && result.allocations.length) await req.db.$transaction((tx) => nameMonths(tx, result.payment.id)); // "Mark paid early"

  return res.status(201).json({
    message: 'Payment recorded and allocated successfully',
    payment: result.payment,
    allocatedRecordsCount: result.allocations.length,
    remainingUnallocatedPayment: result.remainingPayment,
    sms: await sendReceipt(req, 'loan', result.payment.id),
  });
}

async function getPaymentHistory(req, res) {
  const { borrowerId, loanId } = req.query;

  const where = {};
  if (borrowerId) where.borrowerId = parseId(borrowerId);
  if (loanId) where.loanId = parseId(loanId);

  const payments = await req.db.payment.findMany({
    where,
    orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
    include: {
      borrower: {
        select: { name: true, phone: true },
      },
      loan: {
        select: { principal: true, monthlyInterest: true },
      },
      allocations: {
        include: {
          interestRecord: {
            select: { periodName: true, dueDate: true, amount: true },
          },
        },
      },
    },
  });

  return res.json(payments);
}

// Money on a loan closed through a settlement is final: changing it would undo what was agreed on that day.
async function refuseSettled(tx, payment) {
  const settled = await tx.loan.count({ where: { closedOn: { not: null }, OR: [{ id: payment.loanId ?? 0 },
    { interestRecords: { some: { allocations: { some: { paymentId: payment.id } } } } }] } });
  if (settled) throw new HttpError(409, 'This payment is on a closed loan. Re-open the loan to change it.');
}

// Paise of a payment that are on no month.
async function unallocated(tx, payment) {
  const { _sum } = await tx.paymentAllocation.aggregate({ where: { paymentId: payment.id }, _sum: { amount: true } });
  return toPaise(payment.amount) - toPaise(_sum.amount ?? 0);
}

const AUTO_NOTE = /^For: \w{3,4} \d{4}( \(part\))?(, \w{3,4} \d{4}( \(part\))?)*$/; // nameMonths
// The months a payment is on, and how much of it is on each.
const monthsPaid = async (tx, paymentId) => (await tx.paymentAllocation.findMany({ where: { paymentId }, orderBy: { id: 'asc' },
  include: { interestRecord: { select: { loanId: true, dueDate: true, rates: true, amount: true } } } }))
  .map(({ amount, interestRecord: { amount: price, ...month } }) => ({ ...month, price, amount }));

async function deletePayment(req, res) {
  const id = parseId(req.params.id);

  await req.db.$transaction(async (tx) => {
    await lockLoans(tx, (await requireOwned(tx, 'payment', id)).borrowerId);
    const payment = await requireOwned(tx, 'payment', id); // after the lock: another edit may have just finished
    await refuseSettled(tx, payment);
    await logDelete(tx, 'Payment', payment, { row: payment, unallocated: await unallocated(tx, payment),
      months: await monthsPaid(tx, id) });
    await reversePaymentAllocations(id, tx);
    // PaymentAllocation rows cascade-delete when payment is deleted
    await tx.payment.delete({ where: { id } });
  });

  return res.json({ message: 'Payment deleted and interest records reverted successfully' });
}

async function updatePayment(req, res) {
  const id = parseId(req.params.id);
  const { amount, paymentDate } = req.body;
  const wanted = amount === undefined ? null : parseAmountPaise(amount); // left out = not changed

  // Reverse old allocations, update the payment, then re-run FIFO, all in one transaction.
  await req.db.$transaction(async (tx) => {
    await lockLoans(tx, (await requireOwned(tx, 'payment', id)).borrowerId);
    const payment = await requireOwned(tx, 'payment', id); // after the lock: another edit may have just finished
    await refuseSettled(tx, payment);
    const sameDay = !paymentDate || String(paymentDate).slice(0, 10) === istDate(payment.paymentDate); // an old date may stay as it is
    const at = sameDay ? payment.paymentDate : await paidOn(tx, paymentDate, payment);
    const before = await unallocated(tx, payment);
    const amountPaise = wanted ?? toPaise(payment.amount);
    const moves = amountPaise !== toPaise(payment.amount); // a new note or date leaves the money on the months it paid
    let dropUnused;
    if (moves) {
      const months = await monthsPaid(tx, id);
      await reversePaymentAllocations(id, tx);
      await tx.paymentAllocation.deleteMany({ where: { paymentId: id } });
      dropUnused = await bringBackMonths(tx, months);
    }
    await tx.payment.update({
      where: { id },
      data: {
        amount: fromPaise(amountPaise),
        ...fields(req.body, { notes: 'opt' }),
        paymentDate: at,
      },
    });
    if (!moves) return;
    const { leftoverPaise } = await applyPaymentFIFO(tx, {
      paymentId: id,
      borrowerId: payment.borrowerId,
      loanId: payment.loanId,
      amountPaise,
    });
    await dropUnused();
    // the note Mark paid wrote names the months; another amount can pay other ones
    if (AUTO_NOTE.test(payment.notes ?? '') && (req.body.notes ?? payment.notes) === payment.notes) await nameMonths(tx, id);
    await refuseLost(tx, { ...payment, leftoverPaise: leftoverPaise - before }); // what was already on no month may stay so
  });

  return res.json({ message: 'Payment updated and reallocated successfully' });
}

module.exports = {
  recordPayment,
  getPaymentHistory,
  deletePayment,
  updatePayment,
  refuseSettled,
};
