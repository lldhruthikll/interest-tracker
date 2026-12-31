const { toPaise, fromPaise } = require('../lib/money');
const { todayIST, toDateOnly, toDbDate, periodOf, addMonths, clampDay, isValidDateStr } = require('../lib/dates');

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// ponytail: an early payment clears at most 120 months ahead; anything past that stays unallocated as before.
const AHEAD_MONTHS = 120;

// '2026-11-05' → 'November 2026'
const periodNameOf = (due) => `${MONTH_NAMES[Number(due.slice(5, 7)) - 1]} ${due.slice(0, 4)}`;

const recordData = (loan, due) => ({
  loanId: loan.id,
  dueDate: toDbDate(due),
  periodName: periodNameOf(due),
  amount: loan.monthlyInterest,
});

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

/**
 * Synchronises interest records for a specific loan up to today (IST). db: forOwner(...) client or its tx.
 */
async function syncLoanInterestRecords(db, loanId) {
  const loan = await db.loan.findUnique({
    where: { id: Number(loanId) },
    include: { interestRecords: true },
  });

  if (!loan || loan.status === 'CLOSED') {
    return;
  }

  const existing = new Set(loan.interestRecords.map((r) => toDateOnly(r.dueDate)));

  for (const due of getDueDatesForLoan(toDateOnly(loan.startDate), todayIST())) {
    if (existing.has(due)) continue;
    await db.interestRecord.create({ data: recordData(loan, due) });
  }
}

/**
 * Synchronises interest records for all active loans.
 */
async function syncAllActiveLoans(db) {
  const activeLoans = await db.loan.findMany({
    where: { status: 'ACTIVE' },
  });

  for (const loan of activeLoans) {
    await syncLoanInterestRecords(db, loan.id);
  }
}

/**
 * Syncs dues, then allocates amountPaise of an existing payment FIFO (oldest due first).
 * Must run inside a transaction (tx). Returns { allocations, leftoverPaise }.
 */
async function applyPaymentFIFO(tx, { paymentId, borrowerId, loanId, amountPaise }) {
  if (loanId) {
    await syncLoanInterestRecords(tx, loanId);
  } else {
    const loans = await tx.loan.findMany({ where: { borrowerId, status: 'ACTIVE' } });
    for (const l of loans) {
      await syncLoanInterestRecords(tx, l.id);
    }
  }

  const pendingRecords = await tx.interestRecord.findMany({
    where: {
      status: { in: ['PENDING', 'PARTIALLY_PAID'] },
      loan: { borrowerId, ...(loanId ? { id: loanId } : {}) },
    },
  });

  // Paid early: months not on the ledger yet (after today, across the loans paid) take money too, in date order
  // with the unpaid ones, so a gap can't open before a part-paid month ahead. They are created as they are reached.
  const today = todayIST();
  const horizon = clampDay(addMonths(periodOf(today), AHEAD_MONTHS), 28);
  const loans = await tx.loan.findMany({
    where: { borrowerId, status: 'ACTIVE', monthlyInterest: { gt: 0 }, ...(loanId ? { id: loanId } : {}) },
    include: { interestRecords: { select: { dueDate: true } } },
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
  for (const slot of slots) {
    if (left <= 0) break;
    let record = slot.record;
    const amountDue = toPaise(record ? record.amount : slot.loan.monthlyInterest);
    const take = Math.min(left, amountDue - (record ? toPaise(record.paidAmount) : 0));
    if (take <= 0) continue;
    const paid = (record ? toPaise(record.paidAmount) : 0) + take;
    const data = { paidAmount: fromPaise(paid), status: paid >= amountDue ? 'PAID' : 'PARTIALLY_PAID' };
    record = record
      ? await tx.interestRecord.update({ where: { id: record.id }, data })
      : await tx.interestRecord.create({ data: { ...recordData(slot.loan, slot.due), ...data } });
    allocations.push(await tx.paymentAllocation.create({
      data: { paymentId, interestRecordId: record.id, amount: fromPaise(take) },
    }));
    left -= take;
  }

  return { allocations, leftoverPaise: left };
}

/**
 * Records a payment and allocates it to the oldest pending interest records first (FIFO).
 */
async function allocatePaymentFIFO(db, { borrowerId, loanId, amountPaise, notes, paymentDate = new Date() }) {
  return await db.$transaction(async (tx) => {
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

    return {
      payment,
      allocations,
      remainingPayment: leftoverPaise / 100, // If > 0, customer overpaid or paid ahead of due dates
    };
  });
}

module.exports = {
  periodNameOf,
  getDueDatesForLoan,
  syncLoanInterestRecords,
  syncAllActiveLoans,
  applyPaymentFIFO,
  allocatePaymentFIFO,
};
