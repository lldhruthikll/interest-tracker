// Sequences around repayments, closing and restoring that used to leave a wrong or lost amount.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const { resetDb, startServer, api } = require('./helpers');

let srv; let token; let b; let l;
const call = (method, path, body) => api(srv.url, `/api${path}`, { method, token, body });
async function ok(method, path, body) {
  const r = await call(method, path, body);
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
test.before(async () => { srv = await startServer(); });
test.after(async () => { delete process.env.FAKE_TODAY; await srv.close(); await prisma.$disconnect(); });
// 50,000 at 1,000 a month, due on the 10th from Oct. 20,000 back on 20 Dec makes Jan 729.
test.beforeEach(async () => {
  await resetDb();
  process.env.FAKE_TODAY = '2026-12-20';
  const u = await prisma.user.create({ data: { username: 'a', password: 'x', name: 'A', role: 'ADMIN' } });
  token = jwt.sign({ userId: u.id }, process.env.JWT_SECRET);
  b = (await ok('POST', '/borrowers', { name: 'Asha', phone: '1' })).id;
  l = (await ok('POST', '/loans', { borrowerId: b, principal: 50000, monthlyInterest: 1000, startDate: '2026-09-10' })).id;
});
const pay = async (amount, extra) => (await ok('POST', '/payments', { borrowerId: b, amount, paymentDate: process.env.FAKE_TODAY, ...extra })).payment;
const months = async () => (await prisma.interestRecord.findMany({ where: { loanId: l }, orderBy: { dueDate: 'asc' } }))
  .map((r) => [r.dueDate.toISOString().slice(0, 10), Number(r.amount), Number(r.paidAmount), r.status]);
const repay = () => ok('POST', `/loans/${l}/repayments`, { amount: 20000, date: '2026-12-20' });
const settle = (body) => ok('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 0, ...body });
const deleted = async () => (await ok('GET', '/history')).rows.find((h) => h.action === 'DELETED');

test('a month part-paid above its new price is settled, and undo brings the old price back', async () => {
  await pay(3800);
  const r = await repay();
  assert.deepEqual((await months()).at(-1), ['2027-01-10', 800, 800, 'PAID']);
  assert.deepEqual(r.kept, [{ dueDate: '2027-01-10', amount: 800 }]);
  await ok('DELETE', `/loans/${l}/repayments/last`);
  assert.deepEqual((await months()).at(-1), ['2027-01-10', 1000, 800, 'PARTIALLY_PAID']);
});

test('correcting or deleting the payment on such a month uses the new price', async () => {
  process.env.FAKE_TODAY = '2027-01-12';
  const p = await pay(4000);
  await repay();
  assert.deepEqual((await months()).at(-1), ['2027-01-10', 1000, 1000, 'PAID']);
  await ok('PUT', `/payments/${p.id}`, { amount: 3729 });
  assert.deepEqual((await months()).at(-1), ['2027-01-10', 729, 729, 'PAID']);
  await ok('DELETE', `/payments/${p.id}`);
  assert.deepEqual((await months()).at(-1), ['2027-01-10', 729, 0, 'PENDING']);
});

test('undo and re-open keep the price of months paid before an interest change', async () => {
  await pay(5000);
  await ok('PUT', `/loans/${l}`, { monthlyInterest: 1200 });
  const before = await months();
  assert.deepEqual(before.at(-1), ['2027-02-10', 1000, 1000, 'PAID']);
  await repay(); await ok('DELETE', `/loans/${l}/repayments/last`);
  assert.deepEqual(await months(), before);
  await settle(); await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  assert.deepEqual(await months(), before);
});

test('re-open keeps the price of an unpaid month from before an interest change', async () => {
  await ok('PUT', `/loans/${l}`, { monthlyInterest: 1200 });
  const before = await months();
  await settle({ date: '2026-11-15' }); await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  assert.deepEqual(await months(), before);
});

test('money that no month can take is refused, not saved out of sight', async () => {
  const p = await pay(1000);
  await ok('DELETE', `/payments/${p.id}`);
  await settle();
  assert.equal((await call('POST', '/payments', { borrowerId: b, amount: 500, paymentDate: '2026-12-20' })).status, 409);
  const h = await deleted();
  assert.equal((await call('POST', `/history/${h.id}/restore`)).status, 409);
  assert.equal(await prisma.payment.count(), 0);
  assert.equal((await deleted()).canRestore, true);
  await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  await ok('POST', `/history/${h.id}/restore`);
  assert.equal((await ok('GET', '/overview')).collectedTotal, 1000);
});

test('a restored creditor counts no more than the rent payment passed on to them', async () => {
  const c = await ok('POST', '/categories', { name: 'Shops', unitLabel: 'Shop', payerLabel: 'Tenant' });
  const place = await ok('POST', `/categories/${c.id}/places`, { name: 'Shops' });
  const u = await ok('POST', `/places/${place.id}/units`, { name: 'S1', defaultAmount: 5000 });
  const a = await ok('POST', '/agreements', { unitId: u.id, amount: 5000, newPayer: { name: 'Ravi', phone: '2' }, startDate: '2026-12-01', dueDay: 1, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' });
  const cr = await ok('POST', '/creditors', { name: 'Uncle', amount: 9000, date: '2026-11-01' });
  const { payment } = await ok('POST', '/recurring-payments', { agreementId: a.id, amount: 5000, paymentDate: '2026-12-02', method: 'UPI', repayTo: { creditorId: cr.id } });
  await ok('DELETE', `/creditors/${cr.id}`);
  await ok('PUT', `/recurring-payments/${payment.id}`, { amount: 3000, paymentDate: '2026-12-02', method: 'UPI', repayTo: null });
  await ok('POST', `/history/${(await deleted()).id}/restore`);
  assert.equal((await ok('GET', `/creditors/${cr.id}`)).left, 6000);
});

test('closing on a day that already has an off-schedule month says so', async () => {
  await pay(2000);
  await ok('PUT', `/loans/${l}`, { startDate: '2026-09-15' });
  // a paid month left on the old day, as start date edits did before paid months moved with them
  await prisma.interestRecord.updateMany({ where: { loanId: l, dueDate: new Date('2026-11-15') }, data: { dueDate: new Date('2026-11-10') } });
  const r = await call('POST', `/loans/${l}/settle/preview`, { date: '2026-11-10' });
  assert.equal(r.status, 400); assert.match(r.body.error, /another date/);
});

test('two devices at once: a payment or an edit never lands on a loan being closed', async () => {
  for (let i = 0; i < 6; i++) {
    const [s, p, e] = await Promise.all([
      call('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 0 }),
      call('POST', '/payments', { borrowerId: b, loanId: l, amount: 100, paymentDate: '2026-12-20' }),
      call('PUT', `/loans/${l}`, { principal: 50000 })]);
    for (const r of [s, p, e]) assert.ok([200, 201, 409].includes(r.status), JSON.stringify(r));
    assert.equal(s.status, 200);
    assert.equal(Number((await prisma.loan.findUnique({ where: { id: l } })).principal), 0);
    for (const x of await prisma.payment.findMany({ include: { allocations: true } })) assert.equal(x.allocations.length > 0, true, 'every payment is on a month');
    await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
    assert.equal(Number((await prisma.loan.findUnique({ where: { id: l } })).principal), 50000);
  }
});
