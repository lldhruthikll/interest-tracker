// Analytics: every figure for a range of months and one ledger or all, by the same rules as Overview and Profit:
// collected = allocations by payment date; outstanding = unpaid up to today on active loans and live categories.
// ponytail: loads the owner's whole history and counts in memory; move to SQL sums if it gets slow (tens of thousands of dues).
const XLSX = require('xlsx');
const { toPaise } = require('../lib/money');
const { ValidationError } = require('../lib/errors');
const { todayIST, istDate, addDays, addMonths, toDateOnly, periodOf, clampDay } = require('../lib/dates');
const { syncAllActiveLoans } = require('../services/interestService');
const { OPENING, syncOwner, agreementBalances } = require('../services/recurringSync');
const { dueItems } = require('./overviewController');

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_MONTHS = 60;
const AHEAD = 6;
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
const endOf = (p) => clampDay(p, 31);
const TIMING = [['Early', -Infinity, -1], ['On the day', 0, 0], ['1 to 3 days late', 1, 3], ['4 to 7 days late', 4, 7], ['8 to 15 days late', 8, 15], ['16 to 30 days late', 16, 30], ['Over 30 days late', 31, Infinity]];
const AGEING = [['1 to 7 days', 1, 7], ['8 to 30 days', 8, 30], ['31 to 60 days', 31, 60], ['61 to 90 days', 61, 90], ['Over 90 days', 91, Infinity]];
const inBuckets = (defs, items) => defs.map(([label, lo, hi]) => {
  const own = items.filter((i) => i.days >= lo && i.days <= hi);
  return { label, amount: sum(own, (i) => i.paise) / 100, count: own.length };
});

// Every month billed, on both kinds of ledger, with the payments that went into it.
async function loadDues(tx) {
  const pay = { include: { payment: true } };
  // nobody owes the unpaid months of a closed loan: only what was paid on them counts
  const records = (await tx.interestRecord.findMany({ orderBy: { id: 'asc' }, include: { loan: { include: { borrower: true } }, allocations: pay } }))
    .map((r) => (r.loan.status === 'ACTIVE' ? r : { ...r, amount: r.paidAmount })).filter((r) => r.loan.status === 'ACTIVE' || toPaise(r.amount) > 0);
  const recurring = await tx.recurringDue.findMany({ orderBy: { id: 'asc' }, include: { allocations: pay,
    agreement: { include: { payer: true, unit: { include: { place: { include: { category: true } } } } } } } });
  return [
    ...records.map((r) => ({ ledger: 'lending', link: `/lending/borrowers/${r.loan.borrowerId}`, name: r.loan.borrower.name, loanId: r.loanId, billable: r.status !== 'WAIVED',
      counts: r.loan.status === 'ACTIVE' && r.status !== 'WAIVED', due: toDateOnly(r.dueDate), paise: toPaise(r.amount), paid: toPaise(r.paidAmount),
      allocs: r.allocations.map((a) => ({ date: istDate(a.payment.paymentDate), paise: toPaise(a.amount), method: 'NONE', payment: `l${a.paymentId}` })) })),
    ...recurring.map((d) => ({ ledger: `category:${d.agreement.unit.place.categoryId}`, link: `/agreements/${d.agreementId}`, name: d.agreement.payer.name,
      unitId: d.agreement.unitId, unitName: d.agreement.unit.name, billable: d.period !== OPENING, counts: !d.agreement.unit.place.category.archived,
      due: toDateOnly(d.dueDate), paise: toPaise(d.amount), paid: toPaise(d.paidAmount),
      allocs: d.allocations.map((a) => ({ date: toDateOnly(a.payment.paymentDate), paise: toPaise(a.amount), method: a.payment.method, payment: `r${a.paymentId}` })) })),
  ];
}

async function analyse(req) {
  const { from, to, ledger } = req.query;
  const today = todayIST(); const now = periodOf(today);
  for (const [k, v] of [['from', from], ['to', to]]) if (v !== undefined && !PERIOD.test(String(v))) throw new ValidationError(`${k} must be YYYY-MM`);
  if (ledger !== undefined && !/^(lending|category:[1-9]\d{0,9})$/.test(String(ledger))) throw new ValidationError('invalid ledger');

  await req.db.$transaction(async (tx) => { await syncAllActiveLoans(tx); await syncOwner(tx); });
  // one unchanging view of the data: a payment deleted between two reads would leave its months pointing at nothing
  const raw = await req.db.$transaction(async (tx) => {
    const cats = await tx.category.findMany({ orderBy: { id: 'asc' } });
    const held = {}; const credit = {};
    const agreements = await tx.agreement.findMany({ orderBy: { id: 'asc' }, include: { payer: true, unit: { include: { place: true } } } });
    for (const a of agreements) {
      const b = await agreementBalances(tx, a.id);
      held[a.id] = b.advanceHeldPaise; credit[`/agreements/${a.id}`] = b.creditPaise;
    }
    return { cats, agreements, held, credit, dues: await loadDues(tx),
      expenses: await tx.expense.findMany({ orderBy: [{ amount: 'desc' }, { id: 'asc' }] }),
      kept: await tx.advanceEntry.findMany({ where: { type: 'RETAINED' }, include: { agreement: { include: { unit: { include: { place: true } } } } } }),
      loans: await tx.loan.findMany({ orderBy: { id: 'asc' }, include: { borrower: true, repayments: true } }),
      units: await tx.unit.findMany({ where: { archived: false, place: { archived: false, category: { archived: false } } }, orderBy: { id: 'asc' }, include: { place: true } }),
      debts: await tx.debtEntry.findMany({ orderBy: { id: 'asc' } }),
      ahead: await dueItems(tx, cats.filter((c) => !c.archived), addDays(today, 1), endOf(addMonths(now, AHEAD)), { activeOnly: true }) };
  }, { timeout: 30000, isolationLevel: 'RepeatableRead' });
  if (ledger && ledger !== 'lending' && !raw.cats.some((c) => `category:${c.id}` === ledger)) throw new ValidationError('invalid ledger');

  const mine = (key) => !ledger || key === ledger;
  const catKey = (id) => (id ? `category:${id}` : 'lending');
  const ledgers = [{ key: 'lending', name: 'Lending', archived: false }, ...raw.cats.map((c) => ({ key: catKey(c.id), name: c.name, archived: c.archived }))];
  const dues = raw.dues.filter((d) => mine(d.ledger));
  const money = dues.flatMap((d) => d.allocs.map((a) => ({ ...a, d, days: days(d.due, a.date) }))); // each payment part, with the month it paid
  const expenses = raw.expenses.map((e) => ({ key: catKey(e.categoryId), date: toDateOnly(e.date), paise: toPaise(e.amount), name: e.description })).filter((e) => mine(e.key));
  const kept = raw.kept.map((e) => ({ key: catKey(e.agreement.unit.place.categoryId), date: toDateOnly(e.date), paise: toPaise(e.amount) })).filter((e) => mine(e.key));
  const loans = mine('lending') ? raw.loans : [];
  const returns = loans.flatMap((l) => l.repayments.map((r) => ({ key: 'lending', date: toDateOnly(r.date), paise: toPaise(r.amount), lost: toPaise(r.writtenOff) })));

  const first = [now, ...dues.map((d) => d.due), ...money.map((m) => m.date), ...expenses.map((e) => e.date), ...kept.map((e) => e.date), ...loans.map((l) => toDateOnly(l.startDate))].reduce((a, b) => (a < b ? a : b)).slice(0, 7);
  const last = !to || to > now ? now : to;
  const start = from ?? (first < last ? first : last);
  if (start > last) throw new ValidationError('from must not be after to, or in the future');
  const periods = []; for (let p = start; p <= last && (!from || periods.length <= MAX_MONTHS); p = addMonths(p, 1)) periods.push(p);
  if (from && periods.length > MAX_MONTHS) throw new ValidationError(`choose ${MAX_MONTHS} months or fewer`);

  // Due today and not paid yet: not late, so it is left out of the on-time share.
  const waitingToday = (list) => sum(list.filter((d) => d.due === today), (d) => Math.max(0, d.paise - d.paid));

  // Totals between two dates, both included. Only months already due count as billed.
  const totals = (a, b, key) => {
    const on = (d) => d >= a && d <= b;
    const own = (k) => !key || k === key;
    const got = money.filter((m) => own(m.d.ledger) && on(m.date));
    const billed = dues.filter((d) => own(d.ledger) && d.billable && on(d.due) && d.due <= today);
    const parts = billed.flatMap((d) => d.allocs.map((x) => ({ paise: x.paise, days: days(d.due, x.date) })));
    const t = { collected: sum(got, (m) => m.paise), billed: sum(billed, (d) => d.paise), paid: sum(billed, (d) => Math.min(d.paid, d.paise)),
      dueToday: waitingToday(billed), onTime: sum(parts.filter((x) => x.days <= 0), (x) => x.paise), expenses: sum(expenses.filter((e) => own(e.key) && on(e.date)), (e) => e.paise),
      advanceKept: sum(kept.filter((e) => own(e.key) && on(e.date)), (e) => e.paise), writtenOff: sum(returns.filter((r) => own(r.key) && on(r.date)), (r) => r.lost) };
    const partSum = sum(parts, (x) => x.paise);
    return { ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v / 100])), profit: (t.collected + t.advanceKept - t.expenses - t.writtenOff) / 100,
      delay: partSum ? sum(parts, (x) => x.paise * Math.max(0, x.days)) / partSum : null, payments: new Set(got.map((m) => m.payment)).size };
  };

  const a = `${start}-01`; const b = endOf(last) < today ? endOf(last) : today;
  // The period before, cut at the same day of the month, so a month in progress is compared fairly. None when records don't go back that far.
  const n = periods.length; const prevStart = addMonths(start, -n); const prevLast = addMonths(last, -n);
  const prevEnd = b === endOf(last) ? endOf(prevLast) : [endOf(prevLast), `${prevLast}-${b.slice(8)}`].sort()[0];
  const previous = prevStart >= first ? { from: prevStart, to: prevLast, end: prevEnd, ...totals(`${prevStart}-01`, prevEnd) } : null;

  const units = raw.units.filter((u) => mine(catKey(u.place.categoryId)));
  const rents = raw.agreements.filter((g) => mine(catKey(g.unit.place.categoryId)));
  // today: whoever is moved in now, as on the category page; earlier days: by the dates
  const livesOn = (g, d) => (d === today ? g.status === 'ACTIVE' : toDateOnly(g.startDate) <= d && (!g.endDate || toDateOnly(g.endDate) >= d));
  const owed = (d) => sum(raw.debts.filter((e) => toDateOnly(e.date) <= d), (e) => (e.type === 'REPAID' ? -1 : 1) * toPaise(e.amount)) / 100;
  const months = periods.map((period) => {
    const d1 = `${period}-01`; const d2 = endOf(period); const d = d2 < today ? d2 : today;
    const there = units.filter((u) => istDate(u.createdAt) <= d || rents.some((g) => g.unitId === u.id && toDateOnly(g.startDate) <= d));
    return { period, ...totals(d1, d2),
      byLedger: Object.fromEntries(ledgers.filter((l) => mine(l.key)).map((l) => [l.key, sum(money.filter((m) => m.d.ledger === l.key && m.date >= d1 && m.date <= d2), (m) => m.paise) / 100])),
      lent: sum(loans.filter((l) => periodOf(toDateOnly(l.startDate)) === period), (l) => toPaise(l.principal) + sum(l.repayments, (r) => toPaise(r.amount) + toPaise(r.writtenOff))) / 100,
      returned: sum(returns.filter((r) => periodOf(r.date) === period), (r) => r.paise) / 100,
      units: there.length, occupied: there.filter((u) => rents.some((g) => g.unitId === u.id && livesOn(g, d))).length, owed: owed(d) };
  });

  const open = dues.filter((d) => d.counts && d.due <= today && d.paise > d.paid).map((d) => ({ d, paise: d.paise - d.paid, days: days(d.due, today) }));
  const inRange = money.filter((m) => m.date >= a && m.date <= b);
  const billed = dues.filter((d) => d.billable && d.due >= a && d.due <= b);

  // One row per borrower or tenant's agreement
  const people = [...new Set([...billed, ...open.map((o) => o.d)].map((d) => d.link))].map((link) => {
    const own = billed.filter((d) => d.link === link); const any = dues.find((d) => d.link === link);
    const parts = own.flatMap((d) => d.allocs.map((x) => ({ paise: x.paise, days: days(d.due, x.date) }))); const paidSum = sum(parts, (x) => x.paise);
    const bill = sum(own, (d) => d.paise); const wait = waitingToday(own);
    const cells = Object.fromEntries(periods.map((p) => {
      const list = own.filter((d) => periodOf(d.due) === p); if (!list.length) return [p, null];
      const amount = sum(list, (d) => d.paise); const paid = sum(list, (d) => Math.min(d.paid, d.paise));
      const late = Math.max(...list.flatMap((d) => (d.allocs.length ? d.allocs.map((x) => days(d.due, x.date)) : [0])));
      const waiting = list.filter((d) => d.paid < d.paise);
      const state = paid >= amount ? (late > 0 ? 'late' : 'ontime') : waiting.every((d) => d.due === today) ? 'due' : paid > 0 ? 'partial' : 'unpaid';
      return [p, { state, amount: amount / 100, paid: paid / 100, days: Math.max(0, late) }];
    }));
    return { link, name: any.name, unitName: any.unitName, ledger: any.ledger, billed: bill / 100, paid: sum(own, (d) => Math.min(d.paid, d.paise)) / 100,
      dueToday: wait / 100, onTime: bill > wait ? sum(parts.filter((x) => x.days <= 0), (x) => x.paise) / (bill - wait) : null, delay: paidSum ? sum(parts, (x) => x.paise * Math.max(0, x.days)) / paidSum : null,
      outstanding: sum(open.filter((o) => o.d.link === link), (o) => o.paise) / 100, cells };
  }).sort((x, y) => y.outstanding - x.outstanding || (y.delay ?? 0) - (x.delay ?? 0) || x.name.localeCompare(y.name));

  const methods = Object.entries(inRange.reduce((o, m) => ({ ...o, [m.method]: (o[m.method] ?? 0) + m.paise }), {})).map(([method, p]) => ({ method, amount: p / 100 })).sort((x, y) => y.amount - x.amount);
  const nameOf = (key) => ledgers.find((l) => l.key === key).name;
  // a tenant's credit goes to their next dues, so that part is not still to come
  const ahead = raw.ahead.filter((i) => mine(i.ledgerKey)).map((i) => {
    const used = Math.min(raw.credit[i.link] ?? 0, i.amountPaise - i.paidPaise);
    if (used > 0) raw.credit[i.link] -= used;
    return { ...i, paidPaise: i.paidPaise + Math.max(0, used) };
  });

  return {
    from: start, to: last, first, end: b, months, total: totals(a, b), previous,
    ledgers: ledgers.filter((l) => mine(l.key)).map((l) => ({ ...l, ...totals(a, b, l.key), outstanding: sum(open.filter((o) => o.d.ledger === l.key), (o) => o.paise) / 100 })),
    outstanding: { total: sum(open, (o) => o.paise) / 100, overdue: sum(open.filter((o) => o.days > 0), (o) => o.paise) / 100, ageing: inBuckets(AGEING, open) },
    timing: inBuckets(TIMING, billed.flatMap((d) => d.allocs.map((x) => ({ paise: x.paise, days: days(d.due, x.date) })))),
    byDay: Array.from({ length: 31 }, (_, i) => sum(inRange.filter((m) => Number(m.date.slice(8)) === i + 1), (m) => m.paise) / 100),
    methods, people,
    loans: loans.map((l) => {
      const own = dues.filter((d) => d.loanId === l.id); const principal = toPaise(l.principal);
      return { id: l.id, link: `/lending/borrowers/${l.borrowerId}`, name: l.borrower.name, status: l.status, start: toDateOnly(l.startDate), principal: principal / 100, interest: toPaise(l.monthlyInterest) / 100,
        rate: principal ? (toPaise(l.monthlyInterest) * 12) / principal : null, earned: sum(own.flatMap((d) => d.allocs), (x) => x.paise) / 100, outstanding: sum(open.filter((o) => o.d.loanId === l.id), (o) => o.paise) / 100 };
    }),
    units: units.map((u) => {
      const own = rents.filter((g) => g.unitId === u.id); const cur = own.find((g) => livesOn(g, today));
      return { id: u.id, name: u.name, place: u.place.name, ledger: catKey(u.place.categoryId), ledgerName: nameOf(catKey(u.place.categoryId)), rent: toPaise(u.defaultAmount) / 100, tenant: cur?.payer.name ?? null, link: cur ? `/agreements/${cur.id}` : null,
        since: cur ? toDateOnly(cur.startDate) : own.map((g) => g.endDate && toDateOnly(g.endDate)).filter(Boolean).sort().at(-1) ?? null,
        collected: sum(inRange.filter((m) => m.d.unitId === u.id), (m) => m.paise) / 100 };
    }),
    advancesHeld: sum(rents, (g) => raw.held[g.id]) / 100,
    expenses: expenses.filter((e) => e.date >= a && e.date <= b).map((e) => ({ name: e.name, ledger: nameOf(e.key), date: e.date, amount: e.paise / 100 })),
    forecast: Array.from({ length: AHEAD + 1 }, (_, i) => addMonths(now, i)).map((period) => ({ period,
      byLedger: Object.fromEntries(ledgers.filter((l) => mine(l.key)).map((l) => [l.key, sum(ahead.filter((i) => i.ledgerKey === l.key && periodOf(i.date) === period), (i) => i.amountPaise - i.paidPaise) / 100])) })),
  };
}

async function getAnalytics(req, res) { res.json(await analyse(req)); }

async function exportAnalytics(req, res) {
  const d = await analyse(req);
  const pct = (x) => (x == null ? '' : Math.round(x * 1000) / 10);
  const one = (x) => (x == null ? '' : Math.round(x * 10) / 10);
  const names = Object.fromEntries(d.ledgers.map((l) => [l.key, l.name]));
  const FIELDS = [['Collected', 'collected'], ['Billed', 'billed'], ['Billed and paid', 'paid'], ['Paid on time', 'onTime'], ['Expenses', 'expenses'], ['Advance kept', 'advanceKept'], ['Principal written off', 'writtenOff'], ['Profit', 'profit']];
  const row = (t) => Object.fromEntries(FIELDS.map(([h, k]) => [h, t[k]]));
  const book = XLSX.utils.book_new();
  const sheet = (name, rows) => XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: 'Nothing in this period' }]), name);
  sheet('Summary', [...FIELDS.map(([Figure, k]) => ({ Figure, 'This period': d.total[k], 'Period before': d.previous?.[k] ?? '' })), { Figure: 'Unpaid today', 'This period': d.outstanding.total }, { Figure: 'Overdue today', 'This period': d.outstanding.overdue }]);
  sheet('Months', d.months.map((m) => ({ Month: m.period, ...row(m) })));
  sheet('Ledgers', d.ledgers.map((l) => ({ Ledger: l.name, ...row(l), 'Unpaid today': l.outstanding })));
  sheet('People', d.people.map((p) => ({ Name: p.name, Ledger: names[p.ledger], Unit: p.unitName ?? '', Billed: p.billed, Paid: p.paid, 'Paid on time %': pct(p.onTime), 'Average days late': one(p.delay), 'Unpaid today': p.outstanding })));
  sheet('Loans', d.loans.map((l) => ({ Borrower: l.name, Status: l.status, Started: l.start, Principal: l.principal, 'Monthly interest': l.interest, 'Yearly rate %': pct(l.rate), 'Interest received': l.earned, 'Unpaid today': l.outstanding })));
  sheet('Units', d.units.map((u) => ({ Unit: u.name, Place: u.place, Category: u.ledgerName, Tenant: u.tenant ?? 'Vacant', 'Usual rent': u.rent, Collected: u.collected })));
  sheet('Expenses', d.expenses.map((e) => ({ Date: e.date, 'Spent on': e.name, Ledger: e.ledger, Amount: e.amount })));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="Analytics.xlsx"');
  res.send(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
}

module.exports = { getAnalytics, exportAnalytics };
