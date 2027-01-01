const { toPaise, fromPaise } = require('../lib/money');
const { HttpError } = require('../lib/errors');
const { todayIST, toDateOnly, toDbDate, periodOf, addMonths, clampDay, isValidDateStr } = require('../lib/dates');

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// ponytail: an early payment clears at most 120 months ahead; anything past that stays unallocated as before.
const AHEAD_MONTHS = 120;

// '2026-11-05' → 'November 2026'
const periodNameOf = (due) => `${MONTH_NAMES[Number(due.slice(5, 7)) - 1]} ${due.slice(0, 4)}`;

// Loan include every interest calculation needs: principal repayments, oldest first.
const REPAYMENTS = { repayments: { orderBy: [{ date: 'asc' }, { id: 'asc' }] } };

const daysBetween = (a, b) => Math.round((toDbDate(b) - toDbDate(a)) / 86400000);

// Due dates either side of a date: from < date <= to. The loan's start date counts as the first `from`.
function monthAround(loan, date) {
  const day = Number(toDateOnly(loan.startDate).slice(8, 10));
  const same = clampDay(periodOf(date), day);
  return date <= same ? { from: clampDay(addMonths(periodOf(date), -1), day), to: same }
    : { from: same, to: clampDay(addMonths(periodOf(date), 1), day) };
}

// Monthly interest in force after 0, 1, 2... principal repayments, in paise; the latest is the loan's own figure, which can be edited.
function ratesNow(loan) {
  if (!loan.repayments) throw new Error('interest: loan loaded without its repayments');
  return [...loan.repayments.map((r) => toPaise(r.interestBefore)), toPaise(loan.monthlyInterest)];
}

// The same for a month already on the ledger: it keeps the interest it was billed at when the loan's own figure is edited
// later. A repayment made since lowers it in the same proportion as the loan's.
function ratesOf(loan, record) {
  if (!record.rates) return ratesNow(loan);
  const rates = [...record.rates];
  for (const r of loan.repayments.slice(rates.length - 1)) rates.push(Math.round((rates.at(-1) * toPaise(r.interestAfter)) / (toPaise(r.interestBefore) || 1)));
  return rates;
}

// Interest from `from` up to `until`, in a month that runs from..to. Repayments inside it split it by days, and only
// then (or when until < to) is it rounded to the rupee.
function chargePaise(loan, { from, to }, until = to, rates = ratesNow(loan)) {
  const reps = loan.repayments.map((r) => ({ date: toDateOnly(r.date) }));
  const done = reps.filter((r) => r.date <= from).length;
  const inside = reps.slice(done).filter((r) => r.date < until);
  if (!inside.length && until === to) return rates[done];
  const cuts = [from, ...inside.map((r) => r.date), until];
  const total = cuts.slice(1).reduce((s, d, i) => s + rates[done + i] * daysBetween(cuts[i], d), 0) / daysBetween(from, to);
  return Math.round(total / 100) * 100;
}

// What the month due on `due` ('YYYY-MM-DD') costs.
const interestDuePaise = (loan, due) => chargePaise(loan, monthAround(loan, due));

// What a month on the ledger costs. Its `amount` can be more: a month never costs less than what was paid on it.
const monthPrice = (loan, record) => chargePaise(loan, monthAround(loan, toDateOnly(record.dueDate)), undefined, ratesOf(loan, record));

// Interest since the last due date, for a loan closed on `date`. 0 on a due date: that month is a due of its own.
// record: that month, when it is on the ledger already (closing on an earlier day, or paid early); it keeps the interest it was billed at.
function runningPaise(loan, date, record) {
  const m = monthAround(loan, date);
  return date === m.to || date <= toDateOnly(loan.startDate) ? 0 : chargePaise(loan, m, date, record ? ratesOf(loan, record) : undefined);
}

const recordData = (loan, due) => ({
  loanId: loan.id,
  dueDate: toDbDate(due),
  periodName: periodNameOf(due),
  amount: fromPaise(interestDuePaise(loan, due)),
  rates: ratesNow(loan),
});

const statusOf = (paidPaise, amountPaise) => (paidPaise <= 0 ? 'PENDING' : paidPaise >= amountPaise ? 'PAID' : 'PARTIALLY_PAID');

/**
 * Due dates ('YYYY-MM-DD') for a loan from the month after start up to targetDateStr (inclusive).
 * Start 2026-03-15 → 2026-04-15, 2026-05-15, ...; days past month end clamp (Jan 31 → Feb 28).
 */
function getDueDatesForLoan(startDateStr, targetDateStr = todayIST()) {
  if (!isValidDateStr(targetDateStr)) throw new Error(`getDueDatesForLoan: invalid targetDateStr ${targetDateStr}`); // else loops forever
  const day = Number(startDateStr.slice(8, 10));
  const dueDates = [];
  for (let period = addMonths(periodOf(startDateStr), 1); ; period = addMonths(period, 1)) {
    const due = clampDay(period, day);
    if (due > targetDateStr) break;
    dueDates.push(due);
  }
  return dueDates;
}

const MONTHS = { interestRecords: { select: { dueDate: true } } };
function missingMonths(loan) {
  if (loan?.status !== 'ACTIVE') return [];
  const have = new Set(loan.interestRecords.map((r) => toDateOnly(r.dueDate)));
  return getDueDatesForLoan(toDateOnly(loan.startDate), todayIST()).filter((due) => !have.has(due));
}

/**
 * Adds a loan's months up to today (IST) that are not on the ledger yet. db: forOwner(...) client or its tx.
 */
async function syncLoanInterestRecords(db, loanId) {
  const where = { id: Number(loanId) };
  if (!missingMonths(await db.loan.findUnique({ where, include: MONTHS })).length) return;
  // Look again with the loan locked: a start date edit or a closing may have finished between the two reads above, and
  // its old months would be written back.
  const add = async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Loan" WHERE id = ${where.id} FOR NO KEY UPDATE`;
    const loan = await tx.loan.findUnique({ where, include: { ...MONTHS, ...REPAYMENTS } });
    const missing = missingMonths(loan);
    if (missing.length) await tx.interestRecord.createMany({ data: missing.map((due) => recordData(loan, due)), skipDuplicates: true });
  };
  await (db.$transaction ? db.$transaction(add) : add(db)); // a tx client has no $transaction
}

/**
 * The same for all active loans.
 */
async function syncAllActiveLoans(db) {
  const loans = await db.loan.findMany({ where: { status: 'ACTIVE' }, include: MONTHS,
    orderBy: { id: 'asc' } }); // one lock order everywhere: loans by id, then agreements by id
  for (const loan of loans) if (missingMonths(loan).length) await syncLoanInterestRecords(db, loan.id);
}

/**
 * Syncs dues, then allocates amountPaise of an existing payment FIFO (oldest due first).
 * Must run inside a transaction (tx). Returns { allocations, leftoverPaise }.
 */
async function applyPaymentFIFO(tx, { paymentId, borrowerId, loanId, amountPaise }) {
  if (loanId) {
    await syncLoanInterestRecords(tx, loanId);
  } else {
    const loans = await tx.loan.findMany({ where: { borrowerId, status: 'ACTIVE' }, orderBy: { id: 'asc' } });
    for (const l of loans) {
      await syncLoanInterestRecords(tx, l.id);
    }
  }

  // for the borrower as a whole, a closed loan's old unpaid months take money only when there is no active loan:
  // no list or total counts them as owed
  const active = !loanId && await tx.loan.count({ where: { borrowerId, status: 'ACTIVE' } });
  const pendingRecords = await tx.interestRecord.findMany({
    where: {
      status: { in: ['PENDING', 'PARTIALLY_PAID'] },
      loan: { borrowerId, ...(loanId && { id: loanId }), ...(active && { status: 'ACTIVE' }) },
    },
  });

  // Paid early: months not on the ledger yet (after today, across the loans paid) take money too, in date order
  // with the unpaid ones, so a gap can't open before a part-paid month ahead. They are created as they are reached.
  const today = todayIST();
  const horizon = clampDay(addMonths(periodOf(today), AHEAD_MONTHS), 28);
  const loans = await tx.loan.findMany({
    where: { borrowerId, status: 'ACTIVE', monthlyInterest: { gt: 0 }, ...(loanId ? { id: loanId } : {}) },
    include: { interestRecords: { select: { dueDate: true } }, ...REPAYMENTS },
  });
  const slots = [
    ...pendingRecords.map((record) => ({ due: toDateOnly(record.dueDate), loanId: record.loanId, id: record.id, record })),
    ...loans.flatMap((loan) => {
      const have = new Set(loan.interestRecords.map((r) => toDateOnly(r.dueDate)));
      return getDueDatesForLoan(toDateOnly(loan.startDate), horizon)
        .filter((due) => due > today && !have.has(due)).map((due) => ({ due, loanId: loan.id, id: Infinity, loan }));
    }),
  ].sort((x, y) => x.due.localeCompare(y.due) || x.loanId - y.loanId || x.id - y.id);

  let left = amountPaise;
  const allocations = [];
  const own = new Map((await tx.paymentAllocation.findMany({ where: { paymentId } })).map((a) => [a.interestRecordId, a])); // a restore may have put some on a month already
  for (const slot of slots) {
    if (left <= 0) break;
    let record = slot.record;
    const amountDue = record ? toPaise(record.amount) : interestDuePaise(slot.loan, slot.due);
    const take = Math.min(left, amountDue - (record ? toPaise(record.paidAmount) : 0));
    if (take <= 0) continue;
    const paid = (record ? toPaise(record.paidAmount) : 0) + take;
    const data = { paidAmount: fromPaise(paid), status: paid >= amountDue ? 'PAID' : 'PARTIALLY_PAID' };
    record = record
      ? await tx.interestRecord.update({ where: { id: record.id }, data })
      : await tx.interestRecord.create({ data: { ...recordData(slot.loan, slot.due), ...data } });
    const same = own.get(record.id);
    allocations.push(same ? await tx.paymentAllocation.update({ where: { id: same.id }, data: { amount: fromPaise(toPaise(same.amount) + take) } })
      : await tx.paymentAllocation.create({ data: { paymentId, interestRecordId: record.id, amount: fromPaise(take) } }));
    left -= take;
  }

  return { allocations, leftoverPaise: left };
}

/**
 * Records a payment and allocates it to the oldest pending interest records first (FIFO).
 */
async function allocatePaymentFIFO(db, { borrowerId, loanId, amountPaise, notes, paymentDate = new Date(), early }) {
  return await db.$transaction(async (tx) => {
    await lockLoans(tx, borrowerId);
    if (loanId && (await tx.loan.findUnique({ where: { id: loanId } })).closedOn) throw new HttpError(409, 'This loan is closed. Re-open it to record a payment.');
    // early: the month "Mark paid early" showed
    const month = early && loanId && await tx.interestRecord.findFirst({ where: { loanId, dueDate: toDbDate(early), paidAmount: { gt: 0 } } });
    if (month) throw new HttpError(409, `${month.periodName} was paid since this page was loaded. Refresh the page.`);
    const payment = await tx.payment.create({
      data: {
        borrowerId,
        loanId: loanId || null,
        amount: fromPaise(amountPaise),
        paymentDate: new Date(paymentDate),
        notes: notes || null,
      },
    });

    const { allocations, leftoverPaise } = await applyPaymentFIFO(tx, {
      paymentId: payment.id, borrowerId, loanId, amountPaise,
    });
    await refuseLost(tx, { borrowerId, loanId, leftoverPaise });

    return {
      payment,
      allocations,
      remainingPayment: leftoverPaise / 100, // If > 0, customer overpaid or paid ahead of due dates
    };
  });
}

/**
 * Reverses the effect of a payment's allocations on interest records.
 * Must be called inside a Prisma transaction (tx).
 */
async function reversePaymentAllocations(paymentId, tx) {
  const allocations = await tx.paymentAllocation.findMany({
    where: { paymentId },
  });

  for (const alloc of allocations) {
    // Sum allocations from all OTHER payments for this interest record
    const otherAllocations = await tx.paymentAllocation.findMany({
      where: {
        interestRecordId: alloc.interestRecordId,
        paymentId: { not: paymentId },
      },
    });

    const interestRecord = await tx.interestRecord.findUnique({
      where: { id: alloc.interestRecordId },
    });

    if (!interestRecord) continue;

    const newPaidPaise = otherAllocations.reduce((sum, a) => sum + toPaise(a.amount), 0);
    // a month created early by a prepayment (not due yet) goes away again once no money is on it
    if (newPaidPaise <= 0 && toDateOnly(interestRecord.dueDate) > todayIST()) {
      await tx.interestRecord.delete({ where: { id: alloc.interestRecordId } });
      continue;
    }
    // a month that stayed above its price after a principal repayment, only because it was paid, now takes that price
    const loan = await tx.loan.findUnique({ where: { id: interestRecord.loanId }, include: REPAYMENTS });
    const amountPaise = Math.max(monthPrice(loan, interestRecord), newPaidPaise);
    await tx.interestRecord.update({
      where: { id: alloc.interestRecordId },
      data: { paidAmount: fromPaise(newPaidPaise), amount: fromPaise(amountPaise), status: statusOf(newPaidPaise, amountPaise) },
    });
  }
}

// Months ahead go when the payment on them is deleted or changed. Before that money is applied again they come back at the
// interest they were billed at. months: [{ loanId, dueDate, rates }]. Call the returned function afterwards: it drops the unused ones.
async function bringBackMonths(tx, months) {
  for (const m of months.filter((x) => x.rates)) {
    const loan = await tx.loan.findUnique({ where: { id: m.loanId }, include: REPAYMENTS });
    const dueDate = new Date(m.dueDate);
    const due = toDateOnly(dueDate);
    if (loan?.status !== 'ACTIVE') continue;
    const { from, to } = monthAround(loan, due);
    if (to !== due || from < toDateOnly(loan.startDate)) continue; // the start date was changed since
    const old = await tx.interestRecord.findFirst({ where: { loanId: loan.id, dueDate } });
    if (old && toPaise(old.paidAmount) > 0) continue;
    const rates = m.rates.slice(0, loan.repayments.length + 1);
    const data = { rates, amount: fromPaise(monthPrice(loan, { dueDate, rates })) };
    if (old) await tx.interestRecord.update({ where: { id: old.id }, data });
    else await tx.interestRecord.create({ data: { ...recordData(loan, due), ...data } });
  }
  return () => tx.interestRecord.deleteMany({ where: { loanId: { in: months.map((m) => m.loanId) }, paidAmount: 0, dueDate: { gt: toDbDate(todayIST()) } } });
}

// A payment, an edit and a closing on the same borrower wait for each other. Call after requireOwned: raw SQL is not owner-scoped.
// NO KEY UPDATE: with FOR UPDATE, a page load adding the same new month waits for this lock while this waits for that month.
const lockLoans = (tx, borrowerId) => tx.$queryRaw`SELECT id FROM "Loan" WHERE "borrowerId" = ${borrowerId} ORDER BY id FOR NO KEY UPDATE`;

// Money beyond the 120 months ahead stays unallocated on an active loan. With no active loan it would land nowhere and
// never show in a total, so refuse it.
async function refuseLost(tx, { borrowerId, loanId, leftoverPaise }) {
  if (leftoverPaise <= 0 || await tx.loan.count({ where: { borrowerId, status: 'ACTIVE', ...(loanId && { id: loanId }) } })) return;
  throw new HttpError(409, `₹${(leftoverPaise / 100).toLocaleString('en-IN')} of this has no month to go to: there is no active loan. Add or re-open a loan first.`);
}

const setMonth = (tx, r, amount) => tx.interestRecord.update({ where: { id: r.id },
  data: { amount: fromPaise(amount), status: statusOf(toPaise(r.paidAmount), amount) } });

const monthsAfter = (tx, loanId, date) => tx.interestRecord.findMany({ where: { loanId, dueDate: { gt: toDbDate(date) } }, orderBy: { dueDate: 'asc' } });

/**
 * After a repayment, its undo or a re-opening: months due after `date` take their price. A month with more than that
 * already paid keeps what was paid as its amount, so nothing is left to pay on it; those are returned as `kept`.
 */
async function repriceAfter(tx, loanId, date) {
  const loan = await tx.loan.findUnique({ where: { id: loanId }, include: REPAYMENTS });
  const kept = [];
  for (const r of await monthsAfter(tx, loanId, date)) {
    const want = monthPrice(loan, r);
    const paid = toPaise(r.paidAmount);
    if (paid > want) kept.push({ dueDate: toDateOnly(r.dueDate), amount: paid / 100 });
    await setMonth(tx, r, Math.max(want, paid));
  }
  return kept;
}

// The months of this loan in the copies of deleted payments, so that a restore later fits the loan as it is then.
async function editCopies(tx, loan, change) {
  for (const c of await tx.changeLog.findMany({ where: { entity: 'Payment', action: 'DELETED', restoredAt: null, snapshot: { path: ['row', 'borrowerId'], equals: loan.borrowerId } } })) {
    const months = (c.snapshot.months ?? []).map((m) => (m.loanId === loan.id ? { ...m, ...change(m) } : m));
    await tx.changeLog.update({ where: { id: c.id }, data: { snapshot: { ...c.snapshot, months } } });
  }
}

/**
 * The start date was corrected from `oldStart`: the first month stays the first, the second the second, each on its new
 * due day with what was paid on it, so nothing is charged twice. Months not due yet with nothing paid go; sync adds missing ones.
 */
async function moveMonths(tx, loanId, oldStart) {
  const loan = await tx.loan.findUnique({ where: { id: loanId }, include: { ...REPAYMENTS, interestRecords: { orderBy: { dueDate: 'asc' } } } });
  const start = toDateOnly(loan.startDate);
  const at = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  // out of the way first: two months of one loan can't share a due date, not even in between
  await tx.$executeRaw`UPDATE "InterestRecord" SET "dueDate" = "dueDate" + 365000 WHERE "loanId" = ${loanId}`;
  const nth = (n) => clampDay(addMonths(periodOf(start), n), Number(start.slice(8, 10)));
  await editCopies(tx, loan, (m) => ({ dueDate: toDbDate(nth(at(String(m.dueDate)) - at(oldStart))) }));
  const dropped = { ...loan.droppedMonths }; // { which month: rates }, in case the date is put back
  let n = 0;
  for (const r of loan.interestRecords) {
    n = Math.max(n + 1, at(toDateOnly(r.dueDate)) - at(oldStart));
    const due = nth(n);
    const paid = toPaise(r.paidAmount);
    if (!paid && due > todayIST()) { dropped[n] = r.rates; await tx.interestRecord.delete({ where: { id: r.id } }); continue; }
    delete dropped[n];
    const amount = Math.max(monthPrice(loan, { ...r, dueDate: toDbDate(due) }), paid);
    await tx.interestRecord.update({ where: { id: r.id }, data: { dueDate: toDbDate(due), periodName: periodNameOf(due), amount: fromPaise(amount), status: statusOf(paid, amount) } });
  }
  for (const [k, rates] of Object.entries(dropped)) {
    const due = nth(Number(k));
    if (due > todayIST() || !rates) continue;
    const record = { rates: rates.slice(0, loan.repayments.length + 1), dueDate: toDbDate(due) };
    await tx.interestRecord.create({ data: { ...recordData(loan, due), rates: record.rates, amount: fromPaise(monthPrice(loan, record)) } });
    delete dropped[k];
  }
  if (Object.keys(dropped).length || loan.droppedMonths) await tx.loan.update({ where: { id: loanId }, data: { droppedMonths: dropped } });
}

module.exports = {
  REPAYMENTS,
  monthAround,
  interestDuePaise,
  runningPaise,
  statusOf,
  reversePaymentAllocations,
  repriceAfter,
  moveMonths,
  editCopies,
  monthsAfter,
  bringBackMonths,
  lockLoans,
  refuseLost,
  periodNameOf,
  getDueDatesForLoan,
  syncLoanInterestRecords,
  syncAllActiveLoans,
  applyPaymentFIFO,
  allocatePaymentFIFO,
};
