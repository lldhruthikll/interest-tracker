// Settings → Change history: the list, and putting a deleted record back from its copy.
const { HttpError, NotFound, ValidationError, parseId } = require('../lib/errors');
const { toPaise, fromPaise } = require('../lib/money');
const { todayIST } = require('../lib/dates');
const { requireOwned } = require('../lib/ownerDb');
const { applyPaymentFIFO, bringBackMonths, lockLoans, refuseLost, statusOf } = require('../services/interestService');
const { OPENING, lockAgreement, syncAgreement, reallocate } = require('../services/recurringSync');
const { linkRepayment, lockCreditor, leftPaise } = require('./debtController');
const { refuseSettled } = require('./paymentController');

async function listHistory(req, res) {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new ValidationError('limit must be a whole number from 1 to 200');
  const rows = await req.db.changeLog.findMany({ where: req.query.before ? { id: { lt: parseId(req.query.before) } } : {},
    orderBy: { id: 'desc' }, take: limit + 1 });
  res.json({ more: rows.length > limit, rows: rows.slice(0, limit).map(({ snapshot, ownerId, ...r }) => ({ ...r, canRestore: !!snapshot && !r.restoredAt })) });
}

// The copy of a deleted row that has not been restored yet.
const copyOf = (tx, entity, entityId) => tx.changeLog.findFirst({ where: { entity, entityId, action: 'DELETED', restoredAt: null }, orderBy: { id: 'desc' } });
const setCopy = (tx, log, more) => tx.changeLog.update({ where: { id: log.id }, data: { snapshot: { ...log.snapshot, ...more } } });

// Each puts the rows back under their old ids and rebuilds what is derived from them.
const RESTORE = {
  // its group may have been deleted since, and a group can't be restored
  Expense: async (tx, { row }) => tx.expense.create({ data: { ...row, placeId: row.placeId && ((await tx.place.findUnique({ where: { id: row.placeId } }))?.id ?? null) } }),
  Borrower: (tx, { row }) => tx.borrower.create({ data: row }),
  async Payment(tx, { row, unallocated, months = [] }) {
    await requireOwned(tx, 'borrower', row.borrowerId);
    await lockLoans(tx, row.borrowerId);
    await refuseSettled(tx, row);
    await tx.payment.create({ data: row });
    // back on the months it paid, as far as they are still unpaid; the rest goes oldest first
    const dropUnused = await bringBackMonths(tx, months);
    let left = toPaise(row.amount);
    for (const m of months) {
      const r = await tx.interestRecord.findFirst({ where: { loanId: m.loanId, dueDate: new Date(m.dueDate), loan: { status: 'ACTIVE' } } });
      if (!r) continue;
      const [price, had] = [toPaise(r.amount), toPaise(r.paidAmount)];
      // paid before a principal repayment made it cheaper: it stood at what was paid on it, and does again
      const top = had < price ? Math.max(price, Math.min(toPaise(m.price ?? r.amount), had + toPaise(m.amount))) : price;
      const take = Math.min(left, toPaise(m.amount), top - had);
      if (take <= 0) continue;
      const paid = had + take; const amount = Math.max(price, paid);
      await tx.interestRecord.update({ where: { id: r.id }, data: { paidAmount: fromPaise(paid), amount: fromPaise(amount), status: statusOf(paid, amount) } });
      await tx.paymentAllocation.create({ data: { paymentId: row.id, interestRecordId: r.id, amount: fromPaise(take) } });
      left -= take;
    }
    const { leftoverPaise } = await applyPaymentFIFO(tx, { paymentId: row.id, borrowerId: row.borrowerId, loanId: row.loanId, amountPaise: left });
    await dropUnused();
    await refuseLost(tx, { ...row, leftoverPaise: leftoverPaise - unallocated });
  },
  async RecurringPayment(tx, { row, creditorId, passedOn, months = [] }) {
    await requireOwned(tx, 'agreement', row.agreementId);
    await lockAgreement(tx, row.agreementId);
    if ((await tx.agreement.findUnique({ where: { id: row.agreementId } })).status === 'ENDED') throw new HttpError(409, 'Agreement is settled; its payments cannot be changed');
    const held = await tx.recurringDue.findMany({ where: { agreementId: row.agreementId, paidAmount: { gt: 0 } }, select: { period: true } });
    const payment = await tx.recurringPayment.create({ data: row });
    await syncAgreement(tx, row.agreementId);
    // Months that were due when it was deleted go back to the price and due date they had, unless other money has paid them since.
    // The previous balance is whatever it is now.
    const back = months.filter((m) => !held.some((h) => h.period === m.period));
    const inBack = { agreementId: row.agreementId, period: { in: back.map((m) => m.period) } };
    const was = new Map((await tx.recurringDue.findMany({ where: inBack })).map((d) => [d.period, d]));
    for (const { period, amount, dueDate } of back) {
      const data = { amount, dueDate: new Date(dueDate) };
      await tx.recurringDue.upsert({ where: { agreementId_period: { agreementId: row.agreementId, period } }, update: data, create: { ...data, agreementId: row.agreementId, period } });
    }
    if (back.length) {
      await reallocate(tx, row.agreementId); // first, so a sync doesn't take them for unpaid
      // A month this money didn't reach keeps today's price. Another deleted payment may have paid it: its copy takes the old price along.
      const idle = await tx.recurringDue.findMany({ where: { ...inBack, paidAmount: 0 } });
      for (const { id, period } of idle) {
        const d = was.get(period);
        if (d) await tx.recurringDue.update({ where: { id }, data: { amount: d.amount, dueDate: d.dueDate } });
        else await tx.recurringDue.delete({ where: { id } });
      }
      const pass = back.filter((m) => idle.some((d) => d.period === m.period));
      if (pass.length) for (const c of await tx.changeLog.findMany({ where: { entity: 'RecurringPayment', action: 'DELETED', restoredAt: null, snapshot: { path: ['row', 'agreementId'], equals: row.agreementId } } })) {
        const has = c.snapshot.months ?? [];
        await setCopy(tx, c, { months: [...has, ...pass.filter((m) => !has.some((h) => h.period === m.period))] });
      }
      await syncAgreement(tx, row.agreementId);
    }
    if (!creditorId) return;
    if (await tx.creditor.findUnique({ where: { id: creditorId } })) {
      const left = await leftPaise(tx, creditorId);
      if (left > 0) await linkRepayment(tx, { ...payment, amount: fromPaise(Math.min(toPaise(passedOn ?? row.amount), toPaise(row.amount))) }, { creditorId });
      return;
    }
    // the person is deleted too: their copy gets this line, so restoring them brings it back
    const gone = await copyOf(tx, 'Creditor', creditorId);
    if (gone) await setCopy(tx, gone, { entries: [...gone.snapshot.entries, { ownerId: row.ownerId, creditorId, type: 'REPAID', amount: passedOn ?? row.amount, date: row.paymentDate, paymentId: row.id }] });
  },
  async Creditor(tx, { row, entries }) {
    await tx.creditor.create({ data: row });
    // rent passed on can't take the debt below zero: it may have been repaid in another way since
    let left = entries.reduce((s, e) => s + (e.type === 'BORROWED' ? 1 : e.paymentId ? 0 : -1) * toPaise(e.amount), 0);
    for (const e of entries) {
      // a line that came from a rent payment returns only if that payment still exists and is not passed on elsewhere
      const from = e.paymentId && await tx.recurringPayment.findUnique({ where: { id: e.paymentId } });
      if (e.paymentId && !from) {
        // the payment is deleted too: its copy remembers who it was passed on to
        const gone = await copyOf(tx, 'RecurringPayment', e.paymentId);
        if (gone) await setCopy(tx, gone, { creditorId: row.id, passedOn: e.amount });
        continue;
      }
      if (from && await tx.debtEntry.findUnique({ where: { paymentId: e.paymentId } })) continue;
      // nor for more than that payment is now
      const amount = from ? Math.min(toPaise(e.amount), toPaise(from.amount), left) : toPaise(e.amount);
      if (amount <= 0) continue;
      if (from) left -= amount;
      await tx.debtEntry.create({ data: { ...e, amount: fromPaise(amount) } });
    }
  },
  async DebtEntry(tx, { row }) {
    await requireOwned(tx, 'creditor', row.creditorId);
    if (row.type === 'REPAID' && toPaise(row.amount) > await leftPaise(tx, row.creditorId)) throw new HttpError(409, 'That repayment is now more than what is still owed');
    await tx.debtEntry.create({ data: row });
  },
};

// Taken before the history row, in the order every other change takes them: those lock the loans, the agreement or the person
// first and may then write to the copies of deleted payments.
const LOCK = {
  Payment: (tx, { row }) => lockLoans(tx, row.borrowerId),
  RecurringPayment: (tx, { row }) => lockAgreement(tx, row.agreementId),
  DebtEntry: (tx, { row }) => lockCreditor(tx, row.creditorId),
};

const GONE = 'What this belonged to has been deleted since. If that has a Restore button in this list, restore it first.';

async function restore(req, res) {
  const id = parseId(req.params.id);
  try {
    await req.db.$transaction(async (tx) => {
      const log = await requireOwned(tx, 'changeLog', id);
      if (log.snapshot) await LOCK[log.entity]?.(tx, log.snapshot);
      // conditional update = the lock: two clicks can't restore twice
      const claimed = log.snapshot && await tx.changeLog.updateMany({ where: { id, restoredAt: null }, data: { restoredAt: new Date() } });
      if (!claimed?.count) throw new HttpError(409, 'This was already restored, or has nothing to restore');
      const { snapshot } = await tx.changeLog.findUnique({ where: { id } }); // again: it may have changed while this waited
      await RESTORE[log.entity](tx, snapshot);
      await tx.changeLog.create({ data: { action: 'RESTORED', entity: log.entity, entityId: log.entityId, title: log.title } });
    });
  } catch (e) {
    if (e.code === 'P2003') throw new HttpError(409, GONE);
    if (e instanceof NotFound && e.message !== 'ChangeLog not found') throw new HttpError(409, GONE);
    throw e;
  }
  res.json({ restored: true });
}

module.exports = { listHistory, restore };
