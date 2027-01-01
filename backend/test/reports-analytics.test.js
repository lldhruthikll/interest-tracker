// Analytics page: figures worked out by hand, and equal to Overview and Profit where they show the same thing.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
const prisma = require('../src/config/db');
const { resetDb, startServer, api } = require('./helpers');

let srv, ta, tb, cat;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); await prisma.$disconnect(); });
const call = async (token, method, path, body, status = 200) => {
  const r = await api(srv.url, `/api${path}`, { method, token, body });
  assert.equal(r.status, status, `${method} ${path} → ${JSON.stringify(r.body)}`);
  return r.body;
};
const A = (...x) => call(ta, ...x);
const get = (q) => A('GET', `/reports/analytics${q}`);

test.beforeEach(async () => {
  await resetDb();
  process.env.FAKE_TODAY = '2026-11-20';
  const mk = (username) => prisma.user.create({ data: { username, password: 'x', name: username, role: 'MEMBER' } });
  [ta, tb] = [await mk('a'), await mk('b')].map((u) => jwt.sign({ userId: u.id }, process.env.JWT_SECRET));
  // ₹1,000 a month on ₹50,000, due on the 10th from August: on the day, 5 days late, 2 days early, then ₹400 two days late
  const b = await A('POST', '/borrowers', { name: 'Borrower', phone: '1' }, 201);
  await A('POST', '/loans', { borrowerId: b.id, principal: 50000, monthlyInterest: 1000, startDate: '2026-07-10' }, 201);
  for (const [paymentDate, amount] of [['2026-08-10', 1000], ['2026-09-15', 1000], ['2026-10-08', 1000], ['2026-11-12', 400]]) await A('POST', '/payments', { borrowerId: b.id, amount, paymentDate }, 201);
  // ₹5,000 rent due on the 5th from October: October paid on the day, November unpaid. A second shop is empty. ₹700 spent.
  cat = await A('POST', '/categories', { name: 'Rent', placeLabel: 'Building', unitLabel: 'Shop', payerLabel: 'Tenant' }, 201);
  const p = await A('POST', `/categories/${cat.id}/places`, { name: 'Main' }, 201);
  const u = await A('POST', `/places/${p.id}/units`, { name: 'S1', defaultAmount: 5000 }, 201);
  await A('POST', `/places/${p.id}/units`, { name: 'S2', defaultAmount: 3000 }, 201);
  const g = await A('POST', '/agreements', { unitId: u.id, amount: 5000, newPayer: { name: 'Tenant', phone: '2' }, startDate: '2026-10-01', dueDay: 5, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' }, 201);
  await A('POST', '/recurring-payments', { agreementId: g.id, amount: 5000, paymentDate: '2026-10-05', method: 'UPI', notes: '' }, 201);
  await A('POST', `/categories/${cat.id}/expenses`, { amount: 700, date: '2026-11-02', description: 'Paint' }, 201);
});

test('lending: collected, billed, on time and average delay', async () => {
  const d = await get('?from=2026-09&to=2026-11&ledger=lending');
  assert.deepEqual([d.total.collected, d.total.billed, d.total.paid, d.total.onTime, d.total.payments], [2400, 3000, 2400, 1000, 3]);
  assert.equal(d.total.delay.toFixed(4), (5800 / 2400).toFixed(4)); // (1000×5 + 1000×0 + 400×2) / 2400
  assert.equal(d.previous, null); // June is before the first record
  assert.deepEqual(d.months.map((m) => m.collected), [1000, 1000, 400]);
  assert.deepEqual(d.timing.filter((t) => t.amount).map((t) => [t.label, t.amount, t.count]), [['Early', 1000, 1], ['1 to 3 days late', 400, 1], ['4 to 7 days late', 1000, 1]]);
  assert.deepEqual(Object.values(d.people[0].cells).map((c) => c.state), ['late', 'ontime', 'partial']);
  assert.equal(d.loans[0].rate, 0.24);
  assert.equal(d.loans[0].earned, 3400);
  assert.deepEqual(d.units, []);
});

test('the period before is cut at the same day of the month', async () => {
  const d = await get('?from=2026-10&to=2026-11&ledger=lending');
  assert.equal(d.previous.end, '2026-09-20');
  assert.deepEqual([d.total.collected, d.previous.collected], [1400, 2000]);
});

test('all ledgers: unpaid by age, vacancy, costs and the months ahead', async () => {
  const d = await get('?from=2026-10&to=2026-11');
  assert.deepEqual([d.total.collected, d.total.expenses, d.total.profit], [6400, 700, 5700]);
  assert.deepEqual(d.outstanding.ageing.filter((x) => x.amount), [{ label: '8 to 30 days', amount: 5600, count: 2 }]);
  assert.deepEqual(d.units.map((u) => [u.name, u.tenant, u.collected]), [['S1', 'Tenant', 5000], ['S2', null, 0]]);
  assert.deepEqual(d.months.map((m) => m.occupied), [1, 1]);
  assert.deepEqual(d.methods, [{ method: 'UPI', amount: 5000 }, { method: 'NONE', amount: 1400 }]);
  assert.equal(d.byDay[4], 5000);
  assert.deepEqual(d.forecast.slice(0, 2).map((f) => f.byLedger), [{ lending: 0, [`category:${cat.id}`]: 0 }, { lending: 1000, [`category:${cat.id}`]: 5000 }]);
  const parts = d.ledgers.reduce((s, l) => s + l.collected, 0);
  assert.equal(parts, d.total.collected);
});

test('money due today and not paid yet does not count as late', async () => {
  process.env.FAKE_TODAY = '2026-12-10';
  const d = await get('?from=2026-12&to=2026-12&ledger=lending');
  assert.deepEqual([d.total.billed, d.total.dueToday, d.people[0].dueToday, d.people[0].onTime], [1000, 1000, 1000, null]);
});

test('equals Overview and Profit', async () => {
  const [d, o, p] = [await get(''), await A('GET', '/overview'), await A('GET', '/reports/profit?year=2026')];
  assert.equal(d.from, '2026-07');
  assert.deepEqual([d.outstanding.total, d.outstanding.overdue], [o.totals.pending, o.totals.overdue]);
  assert.equal(d.total.collected, o.collectedTotal);
  assert.deepEqual([d.total.collected, d.total.expenses, d.total.profit], [p.total.collected, p.total.expenses, p.total.profit]);
  assert.equal(d.months.at(-1).collected, o.totals.received);
});

test('bad ranges are refused, and nobody sees another account', async () => {
  for (const q of ['?from=2026-13', '?from=2026-11&to=2026-10', '?from=2027-01', '?from=2020-01&to=2026-11', '?ledger=x', '?ledger=category:999999']) await A('GET', `/reports/analytics${q}`, undefined, 400);
  const other = await call(tb, 'GET', '/reports/analytics');
  assert.deepEqual([other.total.collected, other.people, other.units, other.outstanding.total], [0, [], [], 0]);
  await call(tb, 'GET', `/reports/analytics?ledger=category:${cat.id}`, undefined, 400);
});

test('Excel file has every table', async () => {
  const res = await fetch(`${srv.url}/api/reports/analytics/export?from=2026-10&to=2026-11`, { headers: { Authorization: `Bearer ${ta}` } });
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()));
  assert.deepEqual(book.SheetNames, ['Summary', 'Months', 'Ledgers', 'People', 'Loans', 'Units', 'Expenses']);
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Summary)[0]['This period'], 6400);
});
