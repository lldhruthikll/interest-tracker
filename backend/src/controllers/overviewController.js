// Read side across ledgers: combined Overview and calendar. Ledger keys: 'lending', 'category:<id>'.
// Received = allocations dated by payment date (IST month). A deposit never counts; advance applied to rent does (spec §7).
// Retained advance is reported apart as advanceRetained, never in received.
const { toPaise } = require('../lib/money');
const { ValidationError } = require('../lib/errors');
const { todayIST, istDate, addDays, addMonths, toDateOnly, toDbDate, periodOf, isValidDateStr } = require('../lib/dates');
const { buildSchedule } = require('../services/schedule');
const { getDueDatesForLoan, periodNameOf, syncAllActiveLoans, interestDuePaise, REPAYMENTS } = require('../services/interestService');
const { OPENING, scheduleInput, syncOwner, agreementBalances } = require('../services/recurringSync');
const { debtSummary } = require('./debtController');
const { expenseTotals } = require('./expenseController');

const istPeriod = (ts) => istDate(ts).slice(0, 7);
const rupees = (paise) => paise / 100;
const { dueMessage } = require('../services/collect');
const { normalizePhone, monthLabel, dayLabel } = require('./reminderController');
const LENDING = { key: 'lending', name: 'Lending' };
const catKey = (id) => `category:${id}`;

function monthParam(v) {
  if (v === undefined) return periodOf(todayIST());
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v))) throw new ValidationError('month must be YYYY-MM');
  return v;
}

// Every due on or between from..to ('YYYY-MM-DD') as {date, ledgerKey, ledgerName, title, amountPaise, paidPaise, status, link}:
// persisted lending records / recurring dues, plus not-yet-persisted ones from the schedules (SCHEDULED).
// activeOnly drops closed loans' records (money-owed views); calendar keeps them.
async function dueItems(tx, cats, from, to, { activeOnly = false } = {}) {
  const items = [];
  const range = { gte: toDbDate(from), lte: toDbDate(to) };
  const records = await tx.interestRecord.findMany({
    where: { dueDate: range, status: { not: 'WAIVED' }, ...(activeOnly && { loan: { status: 'ACTIVE' } }) },
    orderBy: { loanId: 'asc' }, include: { loan: { include: { borrower: true } } } });
  const seen = new Set(records.map((r) => `${r.loanId}|${toDateOnly(r.dueDate)}`));
  const lend = (date, loan, title, amountPaise, paidPaise, status) => items.push({ date, ledgerKey: LENDING.key,
    ledgerName: LENDING.name, title: `${loan.borrower.name} - ${title}`, amountPaise, paidPaise, status,
    link: `/lending/borrowers/${loan.borrowerId}`, person: loan.borrower, label: monthLabel(date.slice(0, 7)) });
  for (const r of records) {
    // a loan closed before closing settled it can have unpaid months left: nobody owes them, only what was paid counts
    const open = r.loan.status === 'ACTIVE';
    if (open || toPaise(r.paidAmount) > 0) lend(toDateOnly(r.dueDate), r.loan, r.periodName, toPaise(open ? r.amount : r.paidAmount), toPaise(r.paidAmount), open ? r.status : 'PAID');
  }
  for (const loan of await tx.loan.findMany({ where: { status: 'ACTIVE' }, orderBy: { id: 'asc' }, include: { borrower: true, ...REPAYMENTS } })) {
    for (const date of getDueDatesForLoan(toDateOnly(loan.startDate), to)) {
      if (date >= from && !seen.has(`${loan.id}|${date}`)) lend(date, loan, periodNameOf(date), interestDuePaise(loan, date), 0, 'SCHEDULED');
    }
  }

  const inCats = { unit: { place: { categoryId: { in: cats.map((c) => c.id) } } } };
  const name = new Map(cats.map((c) => [c.id, c.name]));
  const rec = (date, a, period, amountPaise, paidPaise, status) => {
    const id = a.unit.place.categoryId;
    items.push({ date, ledgerKey: catKey(id), ledgerName: name.get(id), title: `${a.unit.name} - ${a.payer.name}`,
      amountPaise, paidPaise, status, link: `/agreements/${a.id}`, person: a.payer, unitName: a.unit.name,
      label: period === OPENING ? 'Previous balance' : monthLabel(period) });
  };
  const ag = { include: { unit: { include: { place: true } }, payer: true } };
  for (const d of await tx.recurringDue.findMany({ where: { dueDate: range, agreement: inCats }, include: { agreement: ag } })) {
    rec(toDateOnly(d.dueDate), d.agreement, d.period, toPaise(d.amount), toPaise(d.paidAmount), d.status);
  }
  const active = await tx.agreement.findMany({ where: { status: 'ACTIVE', ...inCats },
    include: { ...ag.include, rateChanges: true, dues: { select: { period: true } } } });
  for (const a of active) {
    const have = new Set(a.dues.map((d) => d.period));
    for (const s of buildSchedule(scheduleInput(a), to)) {
      if (s.dueDate >= from && !have.has(s.period)) rec(s.dueDate, a, s.period, s.amountPaise, 0, 'SCHEDULED');
    }
  }
  // same day: by name, so the lists don't reshuffle after an edit
  return items.sort((x, y) => x.date.localeCompare(y.date) || x.title.localeCompare(y.title) || x.link.localeCompare(y.link));
}

const unpaid = (i) => i.amountPaise - i.paidPaise;
const listItem = (i, amountPaise) => ({ ledgerKey: i.ledgerKey, ledgerName: i.ledgerName, title: i.title,
  date: i.date, amount: rupees(amountPaise), link: i.link, name: i.person.name, phone: i.person.phone, unitName: i.unitName });

// Still-unpaid dues for the Upcoming list. credit: { agreement link: paise } goes to that tenant's next due first;
// a borrower's loans due the same day become one line, as one payment covers them all.
function upcomingList(items, credit) {
  const out = new Map();
  for (const i of items) {
    const used = Math.min(credit[i.link] ?? 0, unpaid(i));
    if (used) credit[i.link] -= used;
    const left = unpaid(i) - used;
    if (left <= 0) continue;
    const key = `${i.link}|${i.date}`;
    const row = out.get(key);
    if (row) { row.left += left; row.n += 1; } else out.set(key, { i, left, n: 1 });
  }
  return [...out.values()].map(({ i, left, n }) => listItem(n > 1 ? { ...i, title: `${i.title} (${n} loans)` } : i, left));
}

async function getOverview(req, res) {
  const month = monthParam(req.query.month);
  const n = req.query.months === undefined ? 12 : Number(req.query.months);
  if (!Number.isInteger(n) || n < 1 || n > 24) throw new ValidationError('months must be a whole number from 1 to 24');
  const today = todayIST();
  const periods = Array.from({ length: n }, (_, i) => addMonths(month, i - n + 1));

  const out = await req.db.$transaction(async (tx) => {
    await syncAllActiveLoans(tx);
    await syncOwner(tx);
    const cats = await tx.category.findMany({ where: { archived: false }, orderBy: { id: 'asc' } });
    const ledgers = [LENDING, ...cats.map((c) => ({ key: catKey(c.id), name: c.name }))];

    // received[key][period] in paise. ponytail: fetches every allocation in the window; SQL GROUP BY if it gets slow.
    const received = Object.fromEntries(ledgers.map((l) => [l.key, Object.fromEntries(periods.map((p) => [p, 0]))]));
    // earlier[period]: the part of that month's receipts that paid dues of earlier months (catch-up)
    const earlier = Object.fromEntries(periods.map((p) => [p, 0]));
    const add = (key, period, amount, duePeriod) => {
      if (received[key]?.[period] === undefined) return;
      received[key][period] += toPaise(amount);
      if (duePeriod < period) earlier[period] += toPaise(amount);
    };
    const lendingAllocs = await tx.paymentAllocation.findMany({
      where: { payment: { paymentDate: { gte: new Date(`${periods[0]}-01T00:00:00+05:30`), lt: new Date(`${addMonths(month, 1)}-01T00:00:00+05:30`) } } },
      select: { amount: true, payment: { select: { paymentDate: true } }, interestRecord: { select: { dueDate: true } } } });
    for (const a of lendingAllocs) add(LENDING.key, istPeriod(a.payment.paymentDate), a.amount, toDateOnly(a.interestRecord.dueDate).slice(0, 7));
    const recAllocs = await tx.recurringAllocation.findMany({
      where: { payment: { paymentDate: { gte: toDbDate(`${periods[0]}-01`), lt: toDbDate(`${addMonths(month, 1)}-01`) } } },
      select: { amount: true, payment: { select: { paymentDate: true } },
        due: { select: { period: true, agreement: { select: { unit: { select: { place: { select: { categoryId: true } } } } } } } } } });
    for (const a of recAllocs) add(catKey(a.due.agreement.unit.place.categoryId), toDateOnly(a.payment.paymentDate).slice(0, 7), a.amount, a.due.period);

    const retained = Object.fromEntries(ledgers.map((l) => [l.key, 0]));
    const kept = await tx.advanceEntry.findMany({ where: { type: 'RETAINED',
      date: { gte: toDbDate(`${month}-01`), lt: toDbDate(`${addMonths(month, 1)}-01`) } },
      select: { amount: true, agreement: { select: { unit: { select: { place: { select: { categoryId: true } } } } } } } });
    for (const e of kept) if (retained[catKey(e.agreement.unit.place.categoryId)] !== undefined) retained[catKey(e.agreement.unit.place.categoryId)] += toPaise(e.amount);

    const owed = await dueItems(tx, cats, '1970-01-01', today, { activeOnly: true });
    const sumOf = (key, f) => owed.filter((i) => i.ledgerKey === key && unpaid(i) > 0 && f(i)).reduce((s, i) => s + unpaid(i), 0);
    const rows = ledgers.map((l) => ({ ...l, received: received[l.key][month], advanceRetained: retained[l.key], pending: sumOf(l.key, (i) => i.date <= today),
      overdue: sumOf(l.key, (i) => i.date < today) }));

    let advances = 0; let credit = 0; const creditOf = {};
    for (const a of await tx.agreement.findMany({ where: { unit: { place: { categoryId: { in: cats.map((c) => c.id) } } } }, orderBy: { id: 'asc' } })) {
      const b = await agreementBalances(tx, a.id);
      advances += b.advanceHeldPaise; credit += b.creditPaise;
      creditOf[`/agreements/${a.id}`] = b.creditPaise;
    }
    // from today: a due is overdue only from the next day
    const soon = upcomingList(await dueItems(tx, cats, today, addDays(today, 7), { activeOnly: true }), creditOf);
    const lent = await tx.loan.aggregate({ where: { status: 'ACTIVE' }, _sum: { principal: true } });
    const debts = await debtSummary(tx, month);
    // all time, same rule and ledgers as received (allocations; archived categories left out)
    const lendingAll = await tx.paymentAllocation.aggregate({ _sum: { amount: true } });
    const recAll = await tx.recurringAllocation.aggregate({ _sum: { amount: true },
      where: { due: { agreement: { unit: { place: { category: { archived: false } } } } } } });
    const collectedPaise = toPaise(lendingAll._sum.amount ?? 0) + toPaise(recAll._sum.amount ?? 0);
    const expenses = await expenseTotals(tx, { OR: [{ categoryId: null }, { category: { archived: false } }] }, month);
    return { collectedPaise, expenses, rows, advances, credit, received, earlier, ledgers, soon, owed, lentOutPaise: toPaise(lent._sum.principal ?? 0), debts };
  }, { timeout: 30000 });

  // one message per person or unit, naming every month they owe
  const messageFor = (link) => {
    const own = out.owed.filter((i) => i.link === link);
    const byLabel = new Map();
    for (const i of own) byLabel.set(i.label, (byLabel.get(i.label) ?? 0) + unpaid(i));
    return dueMessage({ owner: req.user, name: own[0].person.name, phone: own[0].person.phone, unitName: own[0].unitName, normalizePhone, dayLabel,
      items: [...byLabel].map(([label, paise]) => ({ label, paise })) });
  };
  const sum = (f) => out.rows.reduce((s, l) => s + f(l), 0);
  const { totals: d, creditors } = out.debts;
  res.json({
    month,
    ledgers: out.rows.map((l) => ({ key: l.key, name: l.name, received: rupees(l.received), advanceRetained: rupees(l.advanceRetained), pending: rupees(l.pending), overdue: rupees(l.overdue) })),
    totals: { received: rupees(sum((l) => l.received)), advanceRetained: rupees(sum((l) => l.advanceRetained)), pending: rupees(sum((l) => l.pending)), overdue: rupees(sum((l) => l.overdue)) },
    collectedTotal: rupees(out.collectedPaise),
    expenses: out.expenses,
    owedBack: { advances: rupees(out.advances), credit: rupees(out.credit) },
    lentOut: rupees(out.lentOutPaise),
    debts: { owed: d.owed, repaidThisMonth: d.repaidThisMonth,
      people: creditors.filter((c) => c.left > 0).map((c) => ({ id: c.id, name: c.name, left: c.left })) },
    trend: periods.map((period) => ({ period, earlier: rupees(out.earlier[period]),
      byLedger: Object.fromEntries(out.ledgers.map((l) => [l.key, rupees(out.received[l.key][period])])) })),
    upcoming: out.soon.map((i) => (i.date === today ? { ...i, whatsapp: messageFor(i.link) } : i)),
    overdueList: out.owed.filter((i) => i.date < today && unpaid(i) > 0).map((i) => ({ ...listItem(i, unpaid(i)), whatsapp: messageFor(i.link) })),
  });
}

async function getCalendar(req, res) {
  const { from, to, ledger } = req.query;
  if (!isValidDateStr(from) || !isValidDateStr(to)) throw new ValidationError('from and to must be YYYY-MM-DD dates');
  if (to < from) throw new ValidationError('to must not be before from');
  if (to > addDays(from, 366)) throw new ValidationError('range is limited to 366 days');
  if (ledger !== undefined && ledger !== 'lending' && !/^category:[1-9]\d{0,9}$/.test(ledger)) throw new ValidationError('invalid ledger');

  const items = await req.db.$transaction(async (tx) => {
    await syncAllActiveLoans(tx);
    await syncOwner(tx);
    const cats = await tx.category.findMany({ where: { archived: false } });
    return dueItems(tx, cats, from, to);
  }, { timeout: 30000 });
  res.json(items.filter((i) => ledger === undefined || i.ledgerKey === ledger).map((i) => ({
    date: i.date, ledgerKey: i.ledgerKey, ledgerName: i.ledgerName, title: i.title, amount: rupees(i.amountPaise),
    paid: rupees(i.paidPaise), status: i.status, link: i.link })));
}

// The rows behind one Overview figure, by the same rules as getOverview, so they always add up to it.
async function getBreakdown(req, res) {
  const month = monthParam(req.query.month);
  const { card } = req.query;
  const today = todayIST(); const from = `${month}-01`; const to = `${addMonths(month, 1)}-01`;
  const live = { unit: { place: { category: { archived: false } } } };
  const agr = { include: { payer: true, unit: { include: { place: { include: { category: true } } } } } };
  const where = (a) => `${a.unit.place.category.name}, ${a.unit.name}`;
  const day = (d) => dayLabel(toDateOnly(d));
  const VIEWS = {
    async received(tx) {
      const rows = new Map();
      const add = (key, name, note, amount) => { const r = rows.get(key) || { name, note, paise: 0 }; r.paise += toPaise(amount); rows.set(key, r); };
      for (const a of await tx.paymentAllocation.findMany({ where: { payment: { paymentDate: { gte: new Date(`${from}T00:00:00+05:30`), lt: new Date(`${to}T00:00:00+05:30`) } } },
        include: { payment: { include: { borrower: true } } }, orderBy: { id: 'desc' } })) add(`l${a.paymentId}`, a.payment.borrower.name, `Lending, ${dayLabel(istDate(a.payment.paymentDate))}`, a.amount);
      for (const a of await tx.recurringAllocation.findMany({ where: { payment: { paymentDate: { gte: toDbDate(from), lt: toDbDate(to) } }, due: { agreement: live } },
        include: { payment: true, due: { include: { agreement: agr } } }, orderBy: { id: 'desc' } })) add(`r${a.paymentId}`, a.due.agreement.payer.name, `${where(a.due.agreement)}, ${day(a.payment.paymentDate)}`, a.amount);
      return [...rows.values()];
    },
    async total(tx, cats) {
      const out = [{ name: 'Lending', note: 'Interest', paise: toPaise((await tx.paymentAllocation.aggregate({ _sum: { amount: true } }))._sum.amount ?? 0) }];
      for (const c of cats) out.push({ name: c.name, note: 'Since you started', paise: toPaise((await tx.recurringAllocation.aggregate({ _sum: { amount: true }, where: { due: { agreement: { unit: { place: { categoryId: c.id } } } } } }))._sum.amount ?? 0) });
      return out;
    },
    async expenses(tx) {
      return (await tx.expense.findMany({ where: { OR: [{ categoryId: null }, { category: { archived: false } }] }, include: { category: true }, orderBy: [{ date: 'desc' }, { id: 'desc' }] }))
        .map((e) => ({ name: e.description, note: `${e.category?.name ?? 'Lending'}, ${day(e.date)}`, paise: toPaise(e.amount) }));
    },
    async owed(tx, cats, keep) {
      const rows = new Map();
      for (const i of await dueItems(tx, cats, '1970-01-01', today, { activeOnly: true })) {
        if (unpaid(i) <= 0 || !keep(i)) continue;
        const r = rows.get(i.link) || { name: i.person.name, where: i.ledgerName + (i.unitName ? `, ${i.unitName}` : ''), since: i.date, paise: 0 };
        r.paise += unpaid(i); rows.set(i.link, r);
      }
      return [...rows.values()].map((r) => ({ ...r, note: `${r.where}, ${r.since === today ? 'due today' : `since ${dayLabel(r.since)}`}` }));
    },
    pending: (tx, cats) => VIEWS.owed(tx, cats, () => true),
    overdue: (tx, cats) => VIEWS.owed(tx, cats, (i) => i.date < today),
    async back(tx) {
      const out = [];
      for (const a of await tx.agreement.findMany({ where: live, ...agr, orderBy: { id: 'asc' } })) {
        const b = await agreementBalances(tx, a.id);
        if (b.advanceHeldPaise) out.push({ name: a.payer.name, note: `${where(a)}, advance`, paise: b.advanceHeldPaise });
        if (b.creditPaise) out.push({ name: a.payer.name, note: `${where(a)}, credit`, paise: b.creditPaise });
      }
      return out;
    },
    async kept(tx) {
      return (await tx.advanceEntry.findMany({ where: { type: 'RETAINED', date: { gte: toDbDate(from), lt: toDbDate(to) }, agreement: live }, include: { agreement: agr } }))
        .map((e) => ({ name: e.agreement.payer.name, note: `${where(e.agreement)}, ${day(e.date)}`, paise: toPaise(e.amount) }));
    },
    async lent(tx) {
      return (await tx.loan.findMany({ where: { status: 'ACTIVE' }, include: { borrower: true }, orderBy: { id: 'asc' } }))
        .map((l) => ({ name: l.borrower.name, note: `Since ${day(l.startDate)}`, paise: toPaise(l.principal) }));
    },
    owe: async (tx) => (await debtSummary(tx, month)).creditors.filter((c) => c.left > 0).map((c) => ({ name: c.name, note: 'Left to repay', paise: toPaise(c.left) })),
  };
  if (card === 'owed' || !Object.hasOwn(VIEWS, String(card))) throw new ValidationError('Unknown figure');
  const rows = await req.db.$transaction(async (tx) => {
    await syncAllActiveLoans(tx); await syncOwner(tx);
    return VIEWS[card](tx, await tx.category.findMany({ where: { archived: false }, orderBy: { id: 'asc' } }));
  }, { timeout: 30000 });
  res.json(rows.map(({ name, note, paise }) => ({ name, note, amount: rupees(paise) })));
}

module.exports = { monthParam, getOverview, getCalendar, getBreakdown, dueItems };
