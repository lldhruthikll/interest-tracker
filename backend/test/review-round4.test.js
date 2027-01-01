// Bugs found by review round 4 (2027-01-01), each pinned by one test.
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

test('archiving and moving someone in at the same moment: one of them is refused', async () => {
  for (let i = 0; i < 18; i++) {
    const { c, p, u, g } = await rent({ startDate: '2026-12-01' }); await prisma.agreement.delete({ where: { id: g } });
    const [add, arch] = await Promise.all([call('POST', '/agreements', { unitId: u, amount: 5000, newPayer: { name: 'N', phone: '2' }, startDate: '2026-11-01', dueDay: 5, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' }),
      wait(i / 2).then(() => call('PUT', [`/categories/${c}`, `/places/${p}`, `/units/${u}`][i % 3], { archived: true }))]);
    assert.ok([[201, 409], [400, 200]].some(([x, y]) => add.status === x && arch.status === y), `${i}: ${add.status} ${arch.status}`);
  }
});

test('deleting a person while a line is added: the line is in the copy, or refused', async () => {
  for (let i = 0; i < 16; i++) {
    const { id } = await ok('POST', '/creditors', { name: 'P', phone: '1', amount: 1000, date: '2026-12-01' });
    const [add, del] = await Promise.all([call('POST', `/creditors/${id}/entries`, { type: 'BORROWED', amount: 500, date: '2026-12-02' }), wait(i / 2).then(() => call('DELETE', `/creditors/${id}`))]);
    assert.equal(del.status, 200); await restoreLast('Creditor');
    const back = (await ok('GET', '/creditors')); const list = back.creditors ?? back;
    const left = list.find((x) => x.id === id).left;
    assert.equal(left, add.status === 201 ? 1500 : 1000, `${i}: ${add.status}`);
    await ok('DELETE', `/creditors/${id}`);
  }
});

test('an undone repayment is forgotten everywhere: deleted payments and dropped months come back at the right interest', async () => {
  at('2026-06-20');
  const { b, l } = await loan({ principal: 100000, startDate: '2026-04-10' });
  await lend(b, 2000);
  await ok('POST', `/loans/${l}/repayments`, { amount: 50000, date: '2026-06-10' });
  const { payment } = await lend(b, 500);
  await ok('DELETE', `/payments/${payment.id}`); await ok('DELETE', `/loans/${l}/repayments/last`);
  await ok('POST', `/loans/${l}/repayments`, { amount: 10000, date: '2026-06-10' });
  at('2026-07-12'); await restoreLast('Payment');
  assert.deepEqual((await months(b))['2026-07-10'], [900, 500]);

  at('2026-05-20');
  const two = await loan({ principal: 100000, startDate: '2026-03-10' });
  await ok('POST', `/loans/${two.l}/repayments`, { amount: 50000, date: '2026-05-15' });
  at('2026-06-20'); assert.deepEqual((await months(two.b))['2026-06-10'], [581, 0]);
  await ok('PUT', `/loans/${two.l}`, { startDate: '2026-03-25' }); await ok('DELETE', `/loans/${two.l}/repayments/last`);
  await ok('POST', `/loans/${two.l}/repayments`, { amount: 10000, date: '2026-05-15' }); await ok('PUT', `/loans/${two.l}`, { startDate: '2026-03-10' });
  assert.deepEqual((await months(two.b))['2026-06-10'], [916, 0]);
});

test('Analytics: a loan closed the old way owes nothing, and All time starts at a kept advance', async () => {
  const { b, l } = await loan({ startDate: '2026-08-10' }); await lend(b, 1400);
  await prisma.loan.update({ where: { id: l }, data: { status: 'CLOSED' } });
  const a = await ok('GET', '/reports/analytics?from=2026-08&to=2026-12&ledger=lending');
  assert.deepEqual([a.total.billed, a.total.paid], [1400, 1400]); assert.ok(!JSON.stringify(a).includes('"unpaid"'));
  at('2026-10-10'); const { c, g } = await rent({ startDate: '2026-10-10', firstMonthRule: 'FREE', advanceAmount: 10000 }, { name: 'History' });
  at('2026-10-25'); await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-10-25', retained: { amount: 4000 } });
  at('2026-12-18');
  const kept = await prisma.advanceEntry.findFirst({ where: { type: 'RETAINED' } }); assert.ok(kept);
  const all = await ok('GET', `/reports/analytics?ledger=category:${c}`);
  assert.deepEqual([all.from, all.total.advanceKept], ['2026-10', 4000]);
  const buf = Buffer.from(await (await fetch(`${srv.url}/api/reports/all`, { headers: { Authorization: `Bearer ${ta}` } })).arrayBuffer());
  assert.ok(!require('xlsx').read(buf).SheetNames.some((x) => x.toLowerCase() === 'history')); // Excel refuses that name
});

test('restoring one of two deleted rent payments leaves a rent change on the month it does not pay; restoring both gives all back', async () => {
  const setup = async () => { const { g } = await rent({ amount: 10000 }); return [g, (await pay(g, 10000, '2026-11-05')).payment.id, (await pay(g, 10000, '2026-12-05')).payment.id]; };
  const restore = async (id) => ok('POST', `/history/${(await ok('GET', '/history')).rows.find((h) => h.canRestore && h.entity === 'RecurringPayment' && h.entityId === id).id}/restore`);
  const raise = (g, effectiveFrom) => ok('POST', `/agreements/${g}/rates`, { effectiveFrom, amount: 12000 });
  const [g, x, y] = await setup();
  await ok('DELETE', `/recurring-payments/${x}`); await ok('DELETE', `/recurring-payments/${y}`); await raise(g, '2026-12');
  await restore(x);
  assert.deepEqual(await dues(g), { '2026-11': [10000, 10000], '2026-12': [12000, 0] });
  for (const order of [[0, 1], [1, 0]]) for (const back of [[0, 1], [1, 0]]) {
    const [h, ...ids] = await setup(); await raise(h, '2026-11');
    for (const i of order) await ok('DELETE', `/recurring-payments/${ids[i]}`);
    await restore(ids[back[0]]);
    assert.deepEqual(await dues(h), { '2026-11': [10000, 10000], '2026-12': [12000, 0] }, `${order} ${back}`);
    await restore(ids[back[1]]);
    assert.deepEqual(await dues(h), { '2026-11': [10000, 10000], '2026-12': [10000, 10000] }, `${order} ${back}`);
  }
});
