const { syncAllActiveLoans, syncLoanInterestRecords, getDueDatesForLoan, interestDuePaise, REPAYMENTS } = require('../services/interestService');
const { toPaise } = require('../lib/money');
const { todayIST, toDbDate, toDateOnly, periodOf, addMonths, clampDay } = require('../lib/dates');
const { HttpError, parseId, ValidationError, fields } = require('../lib/errors');
const { requireOwned } = require('../lib/ownerDb');
const { dueMessage } = require('../services/collect');
const { normalizePhone, monthLabel, dayLabel } = require('./reminderController');
const { logDelete } = require('../services/history');
const { phoneIds, literal } = require('./searchController');

// A loan's next due date that is not paid yet, today (IST) counting as not yet passed. The first is a month after the start.
function nextDueFor(loan, today) {
  const paid = new Set(loan.interestRecords.filter((r) => r.status === 'PAID').map((r) => toDateOnly(r.dueDate)));
  const thisMonth = clampDay(periodOf(today), loan.dueDay);
  const next = thisMonth >= today ? thisMonth : clampDay(addMonths(periodOf(today), 1), loan.dueDay);
  const first = clampDay(addMonths(periodOf(toDateOnly(loan.startDate)), 1), loan.dueDay);
  let due = first > next ? first : next;
  while (paid.has(due)) due = clampDay(addMonths(periodOf(due), 1), loan.dueDay);
  return due;
}

const pendingPaise = (records) => records.reduce((sum, r) => sum + toPaise(r.amount) - toPaise(r.paidAmount), 0);
// a month part-paid ahead is not owed yet
const dueBy = (records, today) => records.filter((r) => toDateOnly(r.dueDate) <= today);

async function getBorrowers(req, res) {
  if (typeof (req.query.search ?? '') !== 'string') throw new ValidationError('search must be text');
  const search = (req.query.search ?? '').trim();

  const where = search
    ? {
        OR: [
          { name: { contains: literal(search), mode: 'insensitive' } },
          { phone: { contains: literal(search) } },
          { id: { in: await phoneIds(req.db, 'borrower', search) } },
        ],
      }
    : {};

  await syncAllActiveLoans(req.db);
  const borrowers = await req.db.borrower.findMany({
    where,
    orderBy: { name: 'asc' },
    include: {
      loans: {
        orderBy: { id: 'asc' },
        include: {
          interestRecords: true,
        },
      },
      payments: {
        orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
        take: 5,
      },
    },
  });

  const formattedBorrowers = borrowers.map((borrower) => {
      let totalPrincipal = 0; // paise
      let totalMonthlyInterest = 0; // paise
      let totalPendingInterest = 0; // paise
      let activeLoansCount = 0;
      let earliestNextDueDate = null;
      const today = todayIST();

      for (const loan of borrower.loans) {
        if (loan.status === 'ACTIVE') {
          activeLoansCount++;
          totalPrincipal += toPaise(loan.principal);
          totalMonthlyInterest += toPaise(loan.monthlyInterest);

          totalPendingInterest += pendingPaise(dueBy(loan.interestRecords, today));

          const nextDue = nextDueFor(loan, today);
          if (!earliestNextDueDate || nextDue < earliestNextDueDate) {
            earliestNextDueDate = nextDue;
          }
        }
      }

      return {
        id: borrower.id,
        name: borrower.name,
        phone: borrower.phone,
        address: borrower.address,
        notes: borrower.notes,
        createdAt: borrower.createdAt,
        activeLoansCount,
        totalPrincipal: totalPrincipal / 100,
        totalMonthlyInterest: totalMonthlyInterest / 100,
        totalPendingInterest: totalPendingInterest / 100,
        nextDueDate: earliestNextDueDate && toDbDate(earliestNextDueDate),
      };
    });

  return res.json(formattedBorrowers);
}

const profileInclude = {
  loans: {
    orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    include: {
      interestRecords: {
        orderBy: { dueDate: 'asc' },
      },
      ...REPAYMENTS,
    },
  },
  payments: {
    orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
    include: {
      allocations: {
        include: {
          interestRecord: true,
        },
      },
    },
  },
};

async function getBorrowerById(req, res) {
  const id = parseId(req.params.id);

  const borrower = await req.db.borrower.findUnique({ where: { id }, include: { loans: true } });
  if (!borrower) {
    return res.status(404).json({ error: 'Borrower not found' });
  }

  // Sync active loans
  for (const loan of borrower.loans) {
    if (loan.status === 'ACTIVE') {
      await syncLoanInterestRecords(req.db, loan.id);
    }
  }

  // Re-fetch borrower with synced records
  const updatedBorrower = await req.db.borrower.findUnique({ where: { id }, include: profileInclude });

  let totalPrincipal = 0; // paise
  let totalMonthlyInterest = 0; // paise
  let totalPendingAmount = 0; // paise
  let earliestNextDueDate = null;
  const today = todayIST();

  const formattedLoans = updatedBorrower.loans.map((loan) => {
    const isLoanActive = loan.status === 'ACTIVE';
    if (isLoanActive) {
      totalPrincipal += toPaise(loan.principal);
      totalMonthlyInterest += toPaise(loan.monthlyInterest);
    }

    const pendingForLoan = pendingPaise(loan.interestRecords);
    if (isLoanActive) {
      totalPendingAmount += pendingPaise(dueBy(loan.interestRecords, today));
    }

    const nextDue = nextDueFor(loan, today);

    if (isLoanActive && (!earliestNextDueDate || nextDue < earliestNextDueDate)) {
      earliestNextDueDate = nextDue;
    }

    // The coming months that are not on the ledger, in the order money goes to them. A month paid ahead can have a gap before it.
    const have = new Set(loan.interestRecords.map((r) => toDateOnly(r.dueDate)));
    const last = [today, ...have].sort().pop();
    const free = isLoanActive ? getDueDatesForLoan(toDateOnly(loan.startDate), clampDay(addMonths(periodOf(last), 4), 31)).filter((due) => due > today && !have.has(due)) : [];

    return {
      ...loan,
      upcomingDueDate: (pendingForLoan === 0 && free[0]) || null, // for "Mark paid early", once everything on the ledger is paid
      // the next months not on the ledger yet: a principal repayment can make the first one cost less than the rest
      upcoming: free.slice(0, 3).map((dueDate) => ({ dueDate, amount: interestDuePaise(loan, dueDate) / 100 })),
      pendingAmount: pendingPaise(dueBy(loan.interestRecords, today)) / 100,
      nextDueDate: toDbDate(nextDue),
    };
  });

  // months due up to today on active loans, oldest first; two loans due the same month become one
  const owed = new Map();
  for (const r of updatedBorrower.loans.filter((l) => l.status === 'ACTIVE').flatMap((l) => l.interestRecords)
    .filter((r) => toDateOnly(r.dueDate) <= today).sort((x, y) => x.dueDate - y.dueDate)) {
    const label = monthLabel(toDateOnly(r.dueDate).slice(0, 7));
    owed.set(label, (owed.get(label) ?? 0) + toPaise(r.amount) - toPaise(r.paidAmount));
  }

  return res.json({
    ...updatedBorrower,
    whatsapp: dueMessage({ owner: req.user, name: borrower.name, phone: borrower.phone, normalizePhone, dayLabel,
      items: [...owed].map(([label, paise]) => ({ label, paise })) }),
    loans: formattedLoans,
    summary: {
      totalPrincipal: totalPrincipal / 100,
      totalMonthlyInterest: totalMonthlyInterest / 100,
      totalPendingAmount: totalPendingAmount / 100,
      nextDueDate: earliestNextDueDate && toDbDate(earliestNextDueDate),
    },
  });
}

async function createBorrower(req, res) {
  const newBorrower = await req.db.borrower.create({ data: fields(req.body, { name: 'text', phone: 'text', address: 'opt', notes: 'opt' }) });

  return res.status(201).json(newBorrower);
}

async function updateBorrower(req, res) {
  const id = parseId(req.params.id);
  // Not owned -> P2025 -> 404
  const updated = await req.db.borrower.update({
    where: { id },
    data: fields(req.body, { name: 'text', phone: 'text', address: 'opt', notes: 'opt', smsReminders: 'bool' }, true),
  });

  return res.json(updated);
}

async function deleteBorrower(req, res) {
  const id = parseId(req.params.id);
  await req.db.$transaction(async (tx) => {
    const row = await requireOwned(tx, 'borrower', id);
    await tx.$queryRaw`SELECT id FROM "Borrower" WHERE id = ${id} FOR UPDATE`; // a loan being added right now waits, then fails
    if (await tx.loan.count({ where: { borrowerId: id } }) || await tx.payment.count({ where: { borrowerId: id } })) {
      throw new HttpError(409, 'This borrower has loans or payments, so they cannot be deleted. Close their loans instead.');
    }
    await logDelete(tx, 'Borrower', row, { row });
    await tx.borrower.delete({ where: { id } });
  });
  return res.json({ message: 'Borrower deleted successfully' });
}

module.exports = {
  getBorrowers,
  getBorrowerById,
  createBorrower,
  updateBorrower,
  deleteBorrower,
};
