// Expenses per category (optionally per place) and the all-time "total collected" figures.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const { resetDb, startServer, api } = require('./helpers');

let srv, ta, tb, ids;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); await prisma.$disconnect(); });

const as = (token) => async (method, path, body, status = 200) => {
  const r = await api(srv.url, `/api${path}`, { method, token, body });
  assert.equal(r.status, status, `${method} ${path} → ${JSON.stringify(r.body)}`);
  return r.body;
};
const A = (...x) => as(ta)(...x);
const B = (...x) => as(tb)(...x);
const dash = (q = '') => A('GET', `/categories/${ids.cat}/dashboard${q}`);
const spend = (body, status = 201) => A('POST', `/categories/${ids.cat}/expenses`, { amount: 5000, date: '2026-11-04', description: 'Gate repair', ...body }, status);

test.beforeEach(async () => {
  await resetDb();
  process.env.FAKE_TODAY = '2026-11-04';
  const mk = (username) => prisma.user.create({ data: { username, password: 'x', name: username, role: 'MEMBER' } });
  [ta, tb] = [await mk('a'), await mk('b')].map((u) => jwt.sign({ userId: u.id }, process.env.JWT_SECRET));
  // lending ₹2,000 received in October; parking: Lot A ₹1,500 in October + ₹1,000 in November, Lot B ₹700 in November
  const bor = await A('POST', '/borrowers', { name: 'Bor', phone: '1' }, 201);
  await A('POST', '/loans', { borrowerId: bor.id, principal: 10000, monthlyInterest: 2000, startDate: '2026-09-05' }, 201);
  await A('POST', '/payments', { borrowerId: bor.id, amount: 2000, paymentDate: '2026-10-06' }, 201);
  const cat = await A('POST', '/categories', { name: 'Parking', placeLabel: 'Lot', unitLabel: 'Pass', payerLabel: 'Regular' }, 201);
  const lot = async (name, amount) => {
    const p = await A('POST', `/categories/${cat.id}/places`, { name }, 201);
    const u = await A('POST', `/places/${p.id}/units`, { name: `${name}-1`, defaultAmount: amount }, 201);
    const g = await A('POST', '/agreements', { unitId: u.id, amount, newPayer: { name, phone: '9' }, startDate: '2026-10-01', dueDay: 1,
      timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' }, 201);
    return { place: p.id, agreement: g.id };
  };
  const [a, b] = [await lot('Lot A', 1500), await lot('Lot B', 700)];
  const pay = (agreementId, amount, paymentDate) => A('POST', '/recurring-payments', { agreementId, amount, paymentDate, method: 'CASH' }, 201);
  await pay(a.agreement, 1500, '2026-10-02');
  await pay(a.agreement, 1000, '2026-11-02');
  await pay(b.agreement, 700, '2026-11-03');
  ids = { cat: cat.id, a, b };
});

test('total collected is all time, per category and per place, beside this month', async () => {
  const s = (await dash()).stats;
  assert.deepEqual([s.collectedThisMonth, s.collectedTotal], [1700, 3200]);
  const la = (await dash(`?placeId=${ids.a.place}`)).stats;
  assert.deepEqual([la.collectedThisMonth, la.collectedTotal], [1000, 2500]);
  const o = await A('GET', '/overview?months=1'); // the chart window must not limit the total
  assert.deepEqual([o.totals.received, o.collectedTotal], [1700, 5200]);
});

test('expenses: listed newest first, summed all time and this month, never reduce collected', async () => {
  await spend({ amount: 1200, date: '2026-10-12', description: 'Light bulbs', placeId: ids.a.place });
  const e = await spend({ description: '  Gate repair  ' });
  assert.deepEqual([e.amount, e.date, e.description, e.placeId], [5000, '2026-11-04', 'Gate repair', null]);
  const d = await dash();
  assert.deepEqual(d.expenses.map((x) => [x.date, x.description, x.placeId, x.placeName, x.amount]), [
    ['2026-11-04', 'Gate repair', null, null, 5000], ['2026-10-12', 'Light bulbs', ids.a.place, 'Lot A', 1200]]);
  assert.deepEqual([d.stats.expensesTotal, d.stats.expensesThisMonth, d.stats.collectedTotal, d.stats.collectedThisMonth], [6200, 5000, 3200, 1700]);
  const o = await A('GET', '/overview');
  assert.deepEqual([o.expenses, o.collectedTotal], [{ total: 6200, thisMonth: 5000 }, 5200]);
});

test('place filter shows only that place\'s expenses', async () => {
  await spend({});
  await spend({ amount: 1200, placeId: ids.a.place });
  const la = await dash(`?placeId=${ids.a.place}`);
  assert.deepEqual([la.expenses.length, la.stats.expensesTotal], [1, 1200]);
  const lb = await dash(`?placeId=${ids.b.place}`);
  assert.deepEqual([lb.expenses, lb.stats.expensesTotal], [[], 0]);
});

test('edit and delete an expense', async () => {
  const e = await spend({ placeId: ids.a.place });
  const u = await A('PUT', `/expenses/${e.id}`, { amount: '99.50', date: '2026-10-31', description: 'Paint', placeId: null });
  assert.deepEqual([u.amount, u.date, u.description, u.placeId], [99.5, '2026-10-31', 'Paint', null]);
  assert.equal((await dash()).stats.expensesTotal, 99.5);
  await A('DELETE', `/expenses/${e.id}`);
  assert.deepEqual((await dash()).expenses, []);
});

test('expense validation', async () => {
  for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 'x' }, { amount: '1.234' }, { date: '2026-11-05' }, { date: '2026-02-30' },
    { description: ' ' }, { description: undefined }, { placeId: 'x' }]) await spend(bad, 400);
  const other = await A('POST', '/categories', { name: 'Rent', placeLabel: 'Building', unitLabel: 'Shop', payerLabel: 'Tenant' }, 201);
  const p = await A('POST', `/categories/${other.id}/places`, { name: 'Elsewhere' }, 201);
  await spend({ placeId: p.id }, 404); // a place of another category
  assert.deepEqual((await dash()).expenses, []);
});

test('another member cannot see, add, edit or delete expenses', async () => {
  const e = await spend({});
  const body = { amount: 1, date: '2026-11-01', description: 'x' };
  await B('POST', `/categories/${ids.cat}/expenses`, body, 404);
  await B('PUT', `/expenses/${e.id}`, body, 404);
  await B('DELETE', `/expenses/${e.id}`, undefined, 404);
  const own = await B('POST', '/categories', { name: 'Own', unitLabel: 'U', payerLabel: 'P' }, 201);
  await B('POST', `/categories/${own.id}/expenses`, { ...body, placeId: ids.a.place }, 404);
  const o = await B('GET', '/overview');
  assert.deepEqual([o.collectedTotal, o.expenses], [0, { total: 0, thisMonth: 0 }]);
  assert.equal((await dash()).stats.expensesTotal, 5000);
});

test('a category or place with expenses cannot be deleted', async () => {
  const c = await A('POST', '/categories', { name: 'Empty', placeLabel: 'Lot', unitLabel: 'Pass', payerLabel: 'Regular' }, 201);
  const p = await A('POST', `/categories/${c.id}/places`, { name: 'L' }, 201);
  const e = await A('POST', `/categories/${c.id}/expenses`, { amount: 10, date: '2026-11-01', description: 'x', placeId: p.id }, 201);
  await A('DELETE', `/places/${p.id}`, undefined, 409);
  await A('DELETE', `/categories/${c.id}`, undefined, 409);
  await A('DELETE', `/expenses/${e.id}`);
  await A('DELETE', `/categories/${c.id}`);
});

test('archiving a place keeps its history in the category totals', async () => {
  await spend({ amount: 300, placeId: ids.b.place });
  await A('POST', `/agreements/${ids.b.agreement}/move-out`, { endDate: '2026-11-04', applyAdvance: false, retained: null });
  await A('PUT', `/places/${ids.b.place}`, { archived: true });
  const d = await dash();
  assert.deepEqual([d.stats.collectedTotal, d.stats.expensesTotal, d.expenses[0].placeName], [3200, 300, 'Lot B']);
  assert.equal((await A('GET', '/overview')).collectedTotal, 5200);
});

test('lending dashboard: received this month matches the overview, total collected is all time', async () => {
  let s = (await A('GET', '/dashboard')).summary;
  assert.deepEqual([s.receivedThisMonth, s.collectedTotal, s.expensesTotal, s.expensesThisMonth], [0, 2000, 0, 0]); // paid in October
  process.env.FAKE_TODAY = '2026-11-06';
  const [bor] = await A('GET', '/borrowers');
  await A('POST', '/payments', { borrowerId: bor.id, amount: 500, paymentDate: '2026-11-05' }, 201);
  s = (await A('GET', '/dashboard')).summary;
  assert.deepEqual([s.receivedThisMonth, s.collectedTotal], [500, 2500]);
  const o = await A('GET', '/overview');
  assert.equal(o.ledgers.find((l) => l.key === 'lending').received, 500);
});

test('lending expenses: kept apart from categories, counted in the overview, editable, owner-scoped', async () => {
  await spend({});
  const e = await A('POST', '/lending/expenses', { amount: 900, date: '2026-11-01', description: 'Legal fee' }, 201);
  await A('POST', '/lending/expenses', { amount: 100, date: '2026-10-01', description: 'Stamp paper' }, 201);
  await A('POST', '/lending/expenses', { amount: 1, date: '2026-11-01', description: 'x', placeId: ids.a.place }, 404); // lending has no places
  await A('POST', '/lending/expenses', { amount: 0, date: '2026-11-01', description: 'x' }, 400);
  let d = await A('GET', '/dashboard');
  assert.deepEqual(d.expenses.map((x) => [x.description, x.amount]), [['Legal fee', 900], ['Stamp paper', 100]]);
  assert.deepEqual([d.summary.expensesTotal, d.summary.expensesThisMonth, d.summary.collectedTotal], [1000, 900, 2000]);
  assert.equal((await dash()).stats.expensesTotal, 5000);
  assert.deepEqual((await A('GET', '/overview')).expenses, { total: 6000, thisMonth: 5900 });

  await A('PUT', `/expenses/${e.id}`, { amount: 800, date: '2026-11-01', description: 'Legal fee' });
  await B('DELETE', `/expenses/${e.id}`, undefined, 404);
  const b = await B('GET', '/dashboard');
  assert.deepEqual([b.expenses, b.summary.expensesTotal, b.summary.collectedTotal], [[], 0, 0]);
  await A('DELETE', `/expenses/${e.id}`);
  d = await A('GET', '/dashboard');
  assert.deepEqual([d.expenses.length, d.summary.expensesTotal], [1, 100]);
});

test('a newly created category has the totals and accepts expenses straight away', async () => {
  const c = await A('POST', '/categories', { name: 'Brand new', unitLabel: 'Unit', payerLabel: 'Payer' }, 201);
  await A('POST', `/categories/${c.id}/expenses`, { amount: 50, date: '2026-11-04', description: 'Setup' }, 201);
  const { stats, expenses } = await A('GET', `/categories/${c.id}/dashboard`);
  assert.deepEqual([stats.collectedTotal, stats.expensesTotal, stats.expensesThisMonth, expenses.length], [0, 50, 50, 1]);
});
