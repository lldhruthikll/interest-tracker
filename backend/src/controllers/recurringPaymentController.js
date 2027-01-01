// Recurring payments: every write ends in syncAgreement, which rebuilds allocations from scratch.
const { parseAmountPaise, toPaise, fromPaise } = require('../lib/money');
const { HttpError, ValidationError, parseId } = require('../lib/errors');
const { todayIST, toDateOnly, toDbDate, isValidDateStr } = require('../lib/dates');
const { requireOwned } = require('../lib/ownerDb');
const { OPENING, lockAgreement, syncAgreement, agreementBalances } = require('../services/recurringSync');
const { linkRepayment } = require('./debtController');
const { sendReceipt } = require('../services/receiptSms');
const { logDelete } = require('../services/history');

const METHODS = ['CASH', 'UPI', 'BANK', 'CHEQUE']; // ADVANCE is created only by settlement

function validate(agreement, { amount, paymentDate, method, notes }) {
  const amountPaise = parseAmountPaise(amount);
  if (!METHODS.includes(method)) throw new ValidationError(`Method must be one of ${METHODS.join(', ')}`);
  if (!isValidDateStr(paymentDate)) throw new ValidationError('paymentDate must be a valid YYYY-MM-DD date');
  if (paymentDate < toDateOnly(agreement.startDate)) throw new ValidationError('Payment date is before the agreement start');
  if (paymentDate > todayIST()) throw new ValidationError('Payment date cannot be in the future');
  if (notes != null && typeof notes !== 'string') throw new ValidationError('Notes must be text');
  return { amount: fromPaise(amountPaise), paymentDate: toDbDate(paymentDate), method, notes: notes || null };
}

// taken: money was taken off (edit, delete). The months it leaves unpaid follow the rent in force, like any unpaid month at a rent change.
async function finish(tx, agreementId, payment, repayment = null, taken = false) {
  await syncAgreement(tx, agreementId);
  await syncAgreement(tx, agreementId, taken ? { repriceFrom: OPENING } : {}); // the first one found out which months are unpaid now
  return { payment, repayment, balances: await agreementBalances(tx, agreementId) };
}

// requireOwned, then lock and re-read: status checks must not race a concurrent move-out.
async function lockedAgreement(tx, id) {
  await requireOwned(tx, 'agreement', id);
  await lockAgreement(tx, id);
  return tx.agreement.findUnique({ where: { id } });
}

// A settled (ENDED) ledger is closed: editing its payments would undo refunds already made.
async function requireEditable(tx, id) {
  let p = await requireOwned(tx, 'recurringPayment', id);
  if (p.method === 'ADVANCE') throw new ValidationError('Advance-applied payments are managed by settlement');
  const agreement = await lockedAgreement(tx, p.agreementId);
  if (agreement.status === 'ENDED') throw new HttpError(409, 'Agreement is settled; its payments cannot be changed');
  p = await requireOwned(tx, 'recurringPayment', id); // again: another edit may have finished while this one waited
  return { old: p, agreement };
}

async function createPayment(req, res) {
  const { agreementId, amount, paymentDate = todayIST(), method = 'CASH', notes, repayTo } = req.body;
  const out = await req.db.$transaction(async (tx) => {
    const agreement = await lockedAgreement(tx, parseId(agreementId));
    const data = validate(agreement, { amount, paymentDate, method, notes });
    if (agreement.status === 'ENDED') {
      // its payments can't be edited later, so a wrong link could never be fixed
      if (repayTo) throw new ValidationError('Agreement has ended; this payment cannot be passed on to someone you owe');
      // no credit after settlement: there is no later step to refund it
      await syncAgreement(tx, agreement.id);
      if (toPaise(data.amount) > (await agreementBalances(tx, agreement.id)).unpaidPaise) {
        throw new ValidationError('Agreement has ended; payment is more than the unpaid amount');
      }
    }
    const payment = await tx.recurringPayment.create({ data: { ...data, agreementId: agreement.id } });
    return finish(tx, agreement.id, payment, repayTo ? await linkRepayment(tx, payment, repayTo) : null);
  });
  out.sms = await sendReceipt(req, 'rent', out.payment.id); // after commit: a failed text never undoes the payment
  res.status(201).json(out);
}

async function updatePayment(req, res) {
  const id = parseId(req.params.id);
  const out = await req.db.$transaction(async (tx) => {
    const { old, agreement } = await requireEditable(tx, id);
    const pick = (k, v) => (req.body[k] !== undefined ? req.body[k] : v);
    const data = validate(agreement, {
      amount: pick('amount', fromPaise(toPaise(old.amount))),
      paymentDate: pick('paymentDate', toDateOnly(old.paymentDate)),
      method: pick('method', old.method),
      notes: pick('notes', old.notes),
    });
    const payment = await tx.recurringPayment.update({ where: { id }, data });
    return finish(tx, agreement.id, payment, await linkRepayment(tx, payment, req.body.repayTo, old), toPaise(data.amount) < toPaise(old.amount));
  });
  res.json(out);
}

async function deletePayment(req, res) {
  const id = parseId(req.params.id);
  const out = await req.db.$transaction(async (tx) => {
    const { old } = await requireEditable(tx, id);
    const link = await tx.debtEntry.findUnique({ where: { paymentId: id } });
    // what the months due so far cost and when they were due, for a restore. Months still ahead follow the rent and due day of their time.
    const paid = await tx.recurringDue.findMany({ where: { agreementId: old.agreementId, period: { not: OPENING }, paidAmount: { gt: 0 }, dueDate: { lte: toDbDate(todayIST()) } }, select: { period: true, amount: true, dueDate: true } });
    await logDelete(tx, 'RecurringPayment', old, { row: old, creditorId: link?.creditorId, passedOn: link?.amount, months: paid });
    await tx.recurringPayment.delete({ where: { id } });
    return finish(tx, old.agreementId, null, null, true);
  });
  res.json(out);
}

module.exports = { createPayment, updatePayment, deletePayment };
