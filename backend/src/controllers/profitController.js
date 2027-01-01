// Profit report: one year by month and ledger. Money counts in the month it was received or spent.
const { ValidationError } = require('../lib/errors');
const { toPaise } = require('../lib/money');
const { todayIST, istDate, toDateOnly, toDbDate } = require('../lib/dates');

const KEYS = ['collected', 'advanceKept', 'expenses', 'writtenOff'];
const place = { select: { place: { select: { categoryId: true } } } };

async function getProfit(req, res) {
  const year = req.query.year ?? todayIST().slice(0, 4);
  if (!/^\d{4}$/.test(year)) throw new ValidationError('year must be a 4-digit year');
  const next = String(Number(year) + 1).padStart(4, '0');
  const days = { gte: toDbDate(`${year}-01-01`), lt: toDbDate(`${next}-01-01`) };
  const times = { gte: new Date(`${year}-01-01T00:00:00+05:30`), lt: new Date(`${next}-01-01T00:00:00+05:30`) };

  const cats = await req.db.category.findMany({ orderBy: { id: 'asc' } }); // archived ones too: what they earned still counts
  const ledgers = [{ key: 'lending', name: 'Lending', archived: false }, ...cats.map((c) => ({ key: `category:${c.id}`, name: c.name, archived: c.archived }))]
    .map((l) => ({ ...l, paise: Array.from({ length: 12 }, () => ({ collected: 0, advanceKept: 0, expenses: 0, writtenOff: 0 })) }));
  const byKey = new Map(ledgers.map((l) => [l.key, l]));
  const add = (categoryId, date, kind, amount) => {
    byKey.get(categoryId ? `category:${categoryId}` : 'lending').paise[Number(date.slice(5, 7)) - 1][kind] += toPaise(amount);
  };

  for (const a of await req.db.paymentAllocation.findMany({ where: { payment: { paymentDate: times } },
    select: { amount: true, payment: { select: { paymentDate: true } } } })) add(null, istDate(a.payment.paymentDate), 'collected', a.amount);
  for (const a of await req.db.recurringAllocation.findMany({ where: { payment: { paymentDate: days } },
    select: { amount: true, payment: { select: { paymentDate: true } }, due: { select: { agreement: { select: { unit: place } } } } } })) {
    add(a.due.agreement.unit.place.categoryId, toDateOnly(a.payment.paymentDate), 'collected', a.amount);
  }
  for (const e of await req.db.advanceEntry.findMany({ where: { type: 'RETAINED', date: days },
    select: { amount: true, date: true, agreement: { select: { unit: place } } } })) add(e.agreement.unit.place.categoryId, toDateOnly(e.date), 'advanceKept', e.amount);
  for (const e of await req.db.expense.findMany({ where: { date: days } })) add(e.categoryId, toDateOnly(e.date), 'expenses', e.amount);
  for (const r of await req.db.principalRepayment.findMany({ where: { date: days, writtenOff: { gt: 0 } } })) add(null, toDateOnly(r.date), 'writtenOff', r.writtenOff);

  const total = (rows) => Object.fromEntries(KEYS.map((k) => [k, rows.reduce((s, r) => s + r[k], 0)]));
  const view = (r) => ({ ...Object.fromEntries(KEYS.map((k) => [k, r[k] / 100])), profit: (r.collected + r.advanceKept - r.expenses - r.writtenOff) / 100 });
  const months = Array.from({ length: 12 }, (_, m) => total(ledgers.map((l) => l.paise[m])));
  res.json({ year: Number(year), total: view(total(months)), months: months.map(view),
    ledgers: ledgers.map(({ paise, ...l }) => ({ ...l, months: paise.map(view), total: view(total(paise)) })) });
}

module.exports = { getProfit };
