// Bugs found by review round 5 (2027-01-01), each pinned by one test.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const { resetDb, startServer, api } = require('./helpers');

let srv, ta, uid;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); await prisma.$disconnect(); });
const call = (method, path, body, token = ta, headers = {}) => fetch(`${srv.url}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: body && JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
const ok = async (...x) => { const r = await call(...x); assert.ok(r.status < 300, `${x[0]} ${x[1]} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const at = (d) => { process.env.FAKE_TODAY = d; };

test.beforeEach(async () => {
  await resetDb(); at('2026-12-18');
  const u = await prisma.user.create({ data: { username: 'a', password: await require('bcryptjs').hash('password-1', 4), name: 'a', role: 'ADMIN' } });
  uid = u.id; ta = jwt.sign({ userId: u.id, v: 0 }, process.env.JWT_SECRET);
});

async function rent(over = {}, cat = {}) {
  const c = await ok('POST', '/categories', { name: 'Rent', placeLabel: 'Building', unitLabel: 'Shop', payerLabel: 'Tenant', ...cat });
  const p = await ok('POST', `/categories/${c.id}/places`, { name: 'Main' });
  const u = await ok('POST', `/places/${p.id}/units`, { name: 'S1', defaultAmount: 5000 });
  const g = await ok('POST', '/agreements', { unitId: u.id, amount: 5000, newPayer: { name: 'Ravi', phone: '+91 98765 43210' }, startDate: '2026-11-01', dueDay: 5, timing: 'IN_ADVANCE', firstMonthRule: 'PRORATED', lastMonthRule: 'PRORATED', ...over });
  return { c: c.id, p: p.id, u: u.id, g: g.id };
}
const pay = (g, amount, paymentDate, more) => ok('POST', '/recurring-payments', { agreementId: g, amount, paymentDate, method: 'CASH', ...more });
const dues = async (g) => Object.fromEntries((await ok('GET', `/agreements/${g}`)).dues.map((d) => [d.period, [Number(d.amount), Number(d.paidAmount)]]));
async function loan(over = {}) {
  const b = await ok('POST', '/borrowers', { name: 'Asha', phone: '1' });
  const l = await ok('POST', '/loans', { borrowerId: b.id, principal: 50000, monthlyInterest: 1000, startDate: '2026-10-10', ...over });
  return { b: b.id, l: l.id };
}

const restoreLast = async (entity) => ok('POST', `/history/${(await ok('GET', '/history')).rows.find((h) => h.canRestore && h.entity === entity).id}/restore`);

const months = async (b) => Object.fromEntries((await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords.map((r) => [r.dueDate.slice(0, 10), [Number(r.amount), Number(r.paidAmount)]]));
const lend = (b, amount) => ok('POST', '/payments', { borrowerId: b, amount });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const copyId = async (entity, entityId) => (await ok('GET', '/history')).rows.find((x) => x.canRestore && x.entity === entity && x.entityId === entityId).id;

test('two repayments to a person restored at once: never more than is owed', async () => {
  for (let i = 0; i < 8; i++) {
    const { id } = await ok('POST', '/creditors', { name: 'P', phone: '1', amount: 100, date: '2026-12-01' });
    const line = { type: 'REPAID', amount: 80, date: '2026-12-02' }; const ids = [];
    for (let k = 0; k < 2; k++) { const e = await ok('POST', `/creditors/${id}/entries`, line); const entry = (await prisma.debtEntry.findFirst({ where: { creditorId: id, type: 'REPAID' } })); assert.ok(e); await ok('DELETE', `/debt-entries/${entry.id}`); ids.push(await copyId('DebtEntry', entry.id)); }
    const out = await Promise.all([call('POST', `/history/${ids[0]}/restore`), i % 2 ? call('POST', `/history/${ids[1]}/restore`) : call('POST', `/creditors/${id}/entries`, line)]);
    assert.equal(out.filter((r) => r.status < 300).length, 1, JSON.stringify(out.map((r) => r.status)));
    assert.equal((await ok('GET', `/creditors/${id}`)).left, 20);
  }
});

test('a restore and another change on the same loan or tenant take turns', async () => {
  for (let i = 0; i < 6; i++) {
    const { b, l } = await loan({ principal: 10000, monthlyInterest: 100, startDate: '2026-06-10' });
    const { payment } = await lend(b, 100); await ok('DELETE', `/payments/${payment.id}`);
    await ok('POST', `/loans/${l}/repayments`, { amount: 1000, date: '2026-12-10' });
    const copy = await copyId('Payment', payment.id);
    assert.deepEqual((await Promise.all([call('POST', `/history/${copy}/restore`), call('DELETE', `/loans/${l}/repayments/last`)])).map((r) => r.status), [200, 200]);
    const { g } = await rent({ startDate: '2026-10-01', amount: 100 }); const ids = [(await pay(g, 100, '2026-10-05')).payment.id, (await pay(g, 100, '2026-11-05')).payment.id];
    for (const p of ids) await ok('DELETE', `/recurring-payments/${p}`);
    const copies = [await copyId('RecurringPayment', ids[0]), await copyId('RecurringPayment', ids[1])];
    assert.deepEqual((await Promise.all(copies.map((c) => call('POST', `/history/${c}/restore`)))).map((r) => r.status), [200, 200]);
    assert.deepEqual(await dues(g), { '2026-10': [100, 100], '2026-11': [100, 100], '2026-12': [100, 0] });
  }
});

test('a rent payment restored later: months that were still ahead follow the rent of their time', async () => {
  at('2026-01-10'); const { g } = await rent({ startDate: '2026-01-01', amount: 5000 });
  const { payment } = await pay(g, 15000, '2026-01-10'); await ok('DELETE', `/recurring-payments/${payment.id}`);
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-02', amount: 6000 });
  at('2026-03-10'); await restoreLast('RecurringPayment');
  assert.deepEqual(await dues(g), { '2026-01': [5000, 5000], '2026-02': [6000, 6000], '2026-03': [6000, 4000] });
});

test('saving the same billing settings again changes nothing', async () => {
  const { g } = await rent({ startDate: '2026-10-10', firstMonthRule: 'FREE' });
  await pay(g, 5000, '2026-11-05'); await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-11', amount: 6000 });
  await ok('PUT', `/agreements/${g}/billing`, { firstMonthRule: 'FULL' }); const first = await dues(g);
  assert.deepEqual(first, { '2026-10': [5000, 5000], '2026-11': [6000, 0], '2026-12': [6000, 0] });
  await ok('PUT', `/agreements/${g}/billing`, { firstMonthRule: 'FULL' }); assert.deepEqual(await dues(g), first);
});

test('a second group cannot come back into a category without a top level', async () => {
  const { c } = await rent(); const p2 = await ok('POST', `/categories/${c}/places`, { name: 'South' });
  await ok('PUT', `/places/${p2.id}`, { archived: true }); await ok('PUT', `/categories/${c}`, { placeLabel: '' });
  assert.equal((await call('PUT', `/places/${p2.id}`, { archived: false })).status, 409);
  await ok('PUT', `/categories/${c}`, { placeLabel: 'Building' }); await ok('PUT', `/places/${p2.id}`, { archived: false });
});

test('delete and restore puts a month back at the price it was paid at, in one line', async () => {
  const { b, l } = await loan({ principal: 50000 }); const { payment } = await lend(b, 1500);
  await ok('POST', `/loans/${l}/repayments`, { amount: 25000, date: '2026-10-10' });
  const before = await months(b); assert.deepEqual(before, { '2026-11-10': [1000, 1000], '2026-12-10': [500, 500] });
  await ok('DELETE', `/payments/${payment.id}`); assert.deepEqual(await months(b), { '2026-11-10': [500, 0], '2026-12-10': [500, 0] });
  await restoreLast('Payment'); assert.deepEqual(await months(b), before);
  assert.equal(await prisma.paymentAllocation.count(), 2);
  // part of it on a month the rest goes to as well
  const two = await loan(); const p = (await lend(two.b, 1200)).payment; await ok('DELETE', `/payments/${p.id}`); await ok('PUT', `/loans/${two.l}`, { monthlyInterest: 800 });
  await restoreLast('Payment'); const rows = await prisma.paymentAllocation.findMany({ where: { paymentId: p.id } });
  assert.equal(new Set(rows.map((r) => r.interestRecordId)).size, rows.length);
});

test('a deleted payment comes back on the same months after the start date was corrected', async () => {
  const { b, l } = await loan({ startDate: '2026-09-10' });
  const recs = (await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords.map((r) => [r.dueDate.slice(0, 10), r.id]).sort();
  await ok('PUT', `/interest-records/${recs[1][1]}/clear`); const p = await prisma.payment.findFirst(); await ok('DELETE', `/payments/${p.id}`);
  await ok('PUT', `/loans/${l}`, { startDate: '2026-09-15' }); await restoreLast('Payment');
  assert.deepEqual(await months(b), { '2026-10-15': [1000, 0], '2026-11-15': [1000, 1000], '2026-12-15': [1000, 0] });
});

test('an out-of-date tab cannot undo another repayment, pay the next month instead, or put an old amount back', async () => {
  const { b, l } = await loan({ startDate: '2026-11-10' });
  for (const amount of [1000, 2000]) await ok('POST', `/loans/${l}/repayments`, { amount, date: '2026-12-15' });
  const reps = (await ok('GET', `/borrowers/${b}`)).loans[0].repayments;
  await ok('DELETE', `/loans/${l}/repayments/last?id=${reps.at(-1).id}`);
  assert.equal((await call('DELETE', `/loans/${l}/repayments/last?id=${reps.at(-1).id}`)).status, 409);
  await ok('DELETE', `/loans/${l}/repayments/last?id=${reps[0].id}`);
  await lend(b, 1000); const early = (await ok('GET', `/borrowers/${b}`)).loans[0].upcomingDueDate;
  const body = { borrowerId: b, loanId: l, amount: 1000, paymentDate: '2026-12-18', nameMonths: true, early };
  const { payment } = await ok('POST', '/payments', body); assert.equal((await call('POST', '/payments', body)).status, 409);
  await ok('PUT', `/payments/${payment.id}`, { amount: 900 }); await ok('PUT', `/payments/${payment.id}`, { notes: 'hello' });
  const now = await prisma.payment.findUnique({ where: { id: payment.id } }); assert.deepEqual([Number(now.amount), now.notes], [900, 'hello']);
});

test('search takes % and _ as they are; interest never rounds down to nothing', async () => {
  for (const name of ['Ravi', '50% shop', 'a_b']) await ok('POST', '/borrowers', { name, phone: '1' });
  assert.deepEqual((await ok('GET', '/search?q=0%25')).borrowers.map((x) => x.name), ['50% shop']);
  assert.deepEqual((await ok('GET', '/search?q=a_')).borrowers.map((x) => x.name), ['a_b']);
  const names = async (url) => (await ok('GET', url)).map((x) => x.name);
  for (const name of ['Ravi T', '50% tenant']) await ok('POST', '/payers', { name, phone: '1' });
  assert.deepEqual(await names('/borrowers?search=%25'), ['50% shop']); assert.deepEqual(await names('/borrowers?search=_'), ['a_b']);
  assert.deepEqual(await names('/payers?search=%25'), ['50% tenant']); assert.deepEqual(await names('/payers?search=_'), []);
  const { b, l } = await loan({ principal: 1000000, monthlyInterest: 1, startDate: '2026-10-10' });
  await ok('POST', `/loans/${l}/repayments`, { amount: 999999, date: '2026-12-15' }); await ok('POST', `/loans/${l}/repayments`, { amount: 0.5, date: '2026-12-16' });
  at('2027-01-11'); await months(b); assert.equal(Number((await prisma.loan.findUnique({ where: { id: l } })).monthlyInterest), 0.01);
});
