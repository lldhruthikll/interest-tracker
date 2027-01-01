// Bugs found by review round 2 (2027-01-01), each pinned by one test.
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

test('Mark paid and Undo sent again after a lost answer happen once', async () => {
  const { b, l } = await loan();
  const [m] = (await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords;
  for (let i = 0; i < 2; i++) await ok('PUT', `/interest-records/${m.id}/clear`, { amount: 300 }, ta, { 'X-Once': 'p' });
  assert.equal(await prisma.payment.count(), 1);
  for (const amount of [10000, 20000]) await ok('POST', `/loans/${l}/repayments`, { amount, date: '2026-12-15' });
  for (let i = 0; i < 2; i++) await ok('DELETE', `/loans/${l}/repayments/last`, undefined, ta, { 'X-Once': 'u' });
  assert.equal(await prisma.principalRepayment.count(), 1);
});

test('restoring a rent payment keeps a previous balance corrected since', async () => {
  const { g } = await rent({ previousBalance: 5000 });
  const { payment } = await pay(g, 5000, '2026-12-05');
  await ok('DELETE', `/recurring-payments/${payment.id}`);
  await ok('PUT', `/agreements/${g}/previous-balance`, { amount: 3000 });
  await restoreLast('RecurringPayment');
  assert.deepEqual(await dues(g), { '0000-00': [3000, 3000], '2026-11': [5000, 2000], '2026-12': [5000, 0] });
});

test('two edits of one payment at once leave it matching its months and what was passed on', async () => {
  const { b, l } = await loan({ startDate: '2026-06-10' });
  const p = (await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 2000 })).payment;
  const { g } = await rent(); const cr = await ok('POST', '/creditors', { name: 'R', amount: 40000, date: '2026-11-01' });
  const r = (await pay(g, 2000, '2026-12-05', { repayTo: { creditorId: cr.id } })).payment;
  for (let i = 0; i < 8; i++) {
    await Promise.all([ok('PUT', `/payments/${p.id}`, { amount: 3000 }), ok('PUT', `/payments/${p.id}`, { amount: 2000, notes: `x${i}` }),
      ok('PUT', `/recurring-payments/${r.id}`, { amount: 3000 }), ok('PUT', `/recurring-payments/${r.id}`, { amount: 5000 })]);
    const now = await prisma.payment.findUnique({ where: { id: p.id }, include: { allocations: true } });
    assert.equal(now.allocations.reduce((s, x) => s + Number(x.amount), 0), Number(now.amount));
    const rp = await prisma.recurringPayment.findUnique({ where: { id: r.id }, include: { debtEntry: true } });
    assert.equal(Number(rp.debtEntry.amount), Number(rp.amount));
  }
});

test('more edits at once than database connections all go through', async () => {
  const { b, l } = await loan({ startDate: '2026-01-10' });
  const list = [];
  for (let i = 0; i < 40; i++) list.push((await ok('POST', '/borrowers', { name: `B${i}`, phone: '1' })).id);
  const t = Date.now();
  await Promise.all(list.map(async (id) => ok('PUT', `/borrowers/${id}`, { name: 'x' })));
  assert.ok(Date.now() - t < 4000);
  assert.ok(b && l);
});

test('a restored Mark paid payment goes back to the month it paid', async () => {
  const { b } = await loan({ startDate: '2026-07-10' });
  const month = async () => (await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords.map((r) => Number(r.paidAmount));
  await ok('PUT', `/interest-records/${(await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords[1].id}/clear`);
  const p = await prisma.payment.findFirst();
  await ok('DELETE', `/payments/${p.id}`);
  await restoreLast('Payment');
  assert.deepEqual(await month(), [0, 1000, 0, 0, 0]);
});

test('text that can\'t be saved is refused everywhere; a deleted person is named as the reason', async () => {
  const { g } = await rent(); const cr = await ok('POST', '/creditors', { name: 'R', amount: 400, date: '2026-11-01' });
  for (const bad of ['a\u0000', '\ud800', 'x'.repeat(5001)]) {
    for (const [path, body] of [['/borrowers', { name: 'a', phone: '1', notes: bad }], ['/recurring-payments', { agreementId: g, amount: 1, notes: bad }],
      [`/creditors/${cr.id}/entries`, { type: 'BORROWED', amount: 1, notes: bad }], ['/admin/members', { username: 'abc', name: bad, password: 'password-1' }], ['/auth/login', { username: bad, password: 'x' }]]) {
      assert.equal((await call('POST', path, body)).status, 400, path);
    }
  }
  assert.equal((await call('GET', '/search?q=%00ab')).status, 400);
  await ok('POST', '/borrowers', { name: 'अनिता 😀', phone: '1' });
  const e = await ok('POST', `/creditors/${cr.id}/entries`, { type: 'REPAID', amount: 100, date: '2026-12-01' });
  await ok('DELETE', `/debt-entries/${e.id}`); await ok('DELETE', `/creditors/${cr.id}`);
  const h = (await ok('GET', '/history')).rows.find((x) => x.entity === 'DebtEntry' && x.canRestore);
  const r = await call('POST', `/history/${h.id}/restore`);
  assert.equal(r.status, 409); assert.match(r.body.error, /belonged to/);
});

test('two loans of one person due the same day make one text', async () => {
  process.env.JOB_SECRET = 'k'; process.env.SMS_SERVICE_ACCOUNT_JSON = '{}'; process.env.SMS_DEVICE_TOKEN = 'd'; process.env.SMS_SECRET = 's';
  const push = require('../src/lib/smsPush'); const real = push.sendSms; const sent = []; push.sendSms = async (m) => { sent.push(m.text); };
  try {
    at('2026-12-10'); const { b } = await loan();
    await ok('POST', '/loans', { borrowerId: b, principal: 100, monthlyInterest: 700, startDate: '2026-10-10' });
    await ok('PUT', `/borrowers/${b}`, { phone: '9000012345' });
    await ok('PUT', '/me/preferences', { smsReminders: true });
    assert.equal((await fetch(`${srv.url}/api/jobs/rent-reminders`, { method: 'POST', headers: { 'X-Job-Key': 'k' } })).status, 200);
    assert.deepEqual(sent, ['Hi Asha, your Dec 2026 interest of Rs 1,700 is due today. Earlier unpaid interest: Rs 1,700. Total due: Rs 3,400.']);
  } finally { push.sendSms = real; }
});

test('deleting and restoring a payment leaves every month at the price it had', async () => {
  const { g } = await rent({ startDate: '2026-10-01', amount: 1000 }); const ids = [];
  for (const d of ['2026-10-05', '2026-11-05', '2026-12-05']) ids.push((await pay(g, 1000, d)).payment.id);
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-12', amount: 1500 });
  const before = await dues(g);
  await ok('DELETE', `/recurring-payments/${ids[1]}`); await restoreLast('RecurringPayment');
  assert.deepEqual(await dues(g), before);
});

test('restoring a payment, then its person, never takes what is owed below zero', async () => {
  const { g } = await rent({ amount: 1000 });
  const cr = await ok('POST', '/creditors', { name: 'R', amount: 1000, date: '2026-11-01' });
  const { payment } = await pay(g, 1000, '2026-12-05', { repayTo: { creditorId: cr.id } });
  await ok('DELETE', `/recurring-payments/${payment.id}`);
  await ok('POST', `/creditors/${cr.id}/entries`, { type: 'REPAID', amount: 1000, date: '2026-12-10' });
  await ok('DELETE', `/creditors/${cr.id}`);
  await restoreLast('RecurringPayment'); await restoreLast('Creditor');
  assert.equal((await ok('GET', `/creditors/${cr.id}`)).left, 0);
});

test('a month unpaid again takes the new due day, even one still ahead', async () => {
  const { g } = await rent({ startDate: '2026-12-01' });
  const { payment } = await pay(g, 5000, '2026-12-05');
  await ok('PUT', `/agreements/${g}/billing`, { dueDay: 25 });
  await ok('DELETE', `/recurring-payments/${payment.id}`);
  assert.deepEqual(await dues(g), {});
  at('2026-12-25'); const [d] = (await ok('GET', `/agreements/${g}`)).dues;
  assert.deepEqual([d.dueDate.slice(0, 10), Number(d.paidAmount)], ['2026-12-25', 0]);
});

test('a move-in still ahead can be cancelled: no rent, advance back, place free', async () => {
  const { g, u } = await rent({ startDate: '2027-03-10', advanceAmount: 9000, advanceDate: '2026-12-18' });
  assert.equal((await call('POST', `/agreements/${g}/move-out`, { endDate: '2027-03-11' })).status, 400);
  const b = await ok('POST', `/agreements/${g}/move-out`, { endDate: '2027-03-10', lastMonthRule: 'FULL' });
  assert.deepEqual([b.duePaise, b.advanceHeldPaise, await prisma.advanceEntry.count({ where: { type: 'REFUNDED', amount: 9000, date: new Date('2026-12-18') } })], [0, 0, 1]);
  await ok('POST', '/agreements', { unitId: u, amount: 1, newPayer: { name: 'N', phone: '2' }, startDate: '2026-12-18', dueDay: 1, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' });
});

// Principal 1,00,000 at 2,000 a month; today is 2026-12-18.
const big = (startDate) => loan({ startDate, principal: 100000, monthlyInterest: 2000 });
const months = async (b) => Object.fromEntries((await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords.map((r) => [r.dueDate.slice(0, 10), [Number(r.amount), Number(r.paidAmount), r.periodName]]));
const owed = async (b) => (await ok('GET', `/borrowers/${b}`)).totalPendingAmount ?? Object.values(await months(b)).reduce((s, [a, p]) => s + a - p, 0);
const lastPayment = async () => (await prisma.payment.findFirst({ orderBy: { id: 'desc' } })).id;

test('a corrected start date keeps the first month the first: nothing is charged twice', async () => {
  const { b, l } = await big('2026-10-31');
  await ok('POST', '/payments', { borrowerId: b, amount: 1100 });
  await ok('PUT', `/loans/${l}`, { startDate: '2026-11-01' });
  assert.deepEqual(await months(b), { '2026-12-01': [2000, 1100, 'December 2026'] });
  await ok('DELETE', `/payments/${await lastPayment()}`);
  assert.deepEqual(await months(b), { '2026-12-01': [2000, 0, 'December 2026'] });
  await ok('PUT', `/loans/${l}`, { startDate: '2026-09-15' }); // earlier: one more month
  assert.deepEqual(Object.keys(await months(b)), ['2026-10-15', '2026-11-15', '2026-12-15']);
});

test('principal returned, start date changed, payment deleted: the lower interest stays', async () => {
  const { b, l } = await big('2026-10-10');
  await ok('POST', '/payments', { borrowerId: b, amount: 4000 });
  await ok('POST', `/loans/${l}/repayments`, { amount: 50000, date: '2026-10-10' });
  await ok('PUT', `/loans/${l}`, { startDate: '2026-10-09' });
  await ok('DELETE', `/payments/${await lastPayment()}`);
  // 9 Oct to 9 Nov: one day of 31 at 2,000, the rest at 1,000
  assert.deepEqual(Object.values(await months(b)).map((m) => m[0]), [1032, 1000]);
});

test('undoing a repayment after the payment is gone gives the price, not what had been paid', async () => {
  const { b, l } = await big('2026-11-05');
  await ok('POST', '/payments', { borrowerId: b, amount: 2000 });
  for (const amount of [50000, 25000]) await ok('POST', `/loans/${l}/repayments`, { amount, date: '2026-11-05' });
  await ok('DELETE', `/payments/${await lastPayment()}`);
  assert.equal((await months(b))['2026-12-05'][0], 500);
  await ok('DELETE', `/loans/${l}/repayments/last`);
  assert.equal((await months(b))['2026-12-05'][0], 1000);
});

test('unpaid months keep the interest they were billed at through a start date fix and a backdated repayment', async () => {
  const { b, l } = await big('2026-08-10');
  await ok('PUT', `/loans/${l}`, { monthlyInterest: 3000 });
  await ok('PUT', `/loans/${l}`, { startDate: '2026-08-11' });
  assert.deepEqual(Object.values(await months(b)).map((m) => m[0]), [2000, 2000, 2000, 2000]);
  await ok('PUT', `/loans/${l}`, { startDate: '2026-08-10' });
  await ok('POST', `/loans/${l}/repayments`, { amount: 10000, date: '2026-08-20' });
  // 10 of 31 days at 2,000, then 10% less
  assert.deepEqual(Object.values(await months(b)).map((m) => m[0]), [1865, 1800, 1800, 1800]);
  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-10', principalReturned: 90000, interestReceived: 0 });
  await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  await ok('DELETE', `/loans/${l}/repayments/last`);
  assert.deepEqual(Object.values(await months(b)).map((m) => m[0]), [2000, 2000, 2000, 2000]);
});

test('an edit from an old page can not undo a principal repayment', async () => {
  const { b, l } = await big('2026-10-10');
  await ok('POST', `/loans/${l}/repayments`, { amount: 50000, date: '2026-12-15' });
  const was = { principal: 100000, monthlyInterest: 2000 };
  assert.equal((await call('PUT', `/loans/${l}`, { principal: 90000, was })).status, 409);
  await ok('PUT', `/loans/${l}`, { notes: 'x' });
  assert.equal(Number((await prisma.loan.findUnique({ where: { id: l } })).principal), 50000);
  assert.ok(b);
});

test('a month part-paid ahead is not owed in Excel; the next due date skips paid months; phone search', async () => {
  const { b } = await big('2026-10-25');
  await ok('POST', '/payments', { borrowerId: b, amount: 4500 }); // 25 Nov, 25 Dec, 500 on 25 Jan
  const res = await fetch(`${srv.url}/api/reports/excel`, { headers: { Authorization: `Bearer ${ta}` } });
  const wb = require('xlsx').read(Buffer.from(await res.arrayBuffer()));
  const rows = (n) => require('xlsx').utils.sheet_to_json(wb.Sheets[wb.SheetNames.find((s) => s.startsWith(n))]);
  assert.ok(!JSON.stringify(rows('Pending')).includes('January 2027'));
  assert.equal(rows('Loans')[0]['Total Pending Interest (₹)'], 0);
  await ok('PUT', `/borrowers/${b}`, { name: 'Rao 1', phone: '9000000011' });
  for (const q of ['Rao 1 ', ' rao', '90000 00011', '+91 90000 00011']) {
    const list = await ok('GET', `/borrowers?search=${encodeURIComponent(q)}`);
    assert.deepEqual(list.map((x) => x.nextDueDate.slice(0, 10)), ['2027-01-25'], q);
  }
  assert.equal((await ok('GET', '/borrowers?search=zz')).length, 0);
});
