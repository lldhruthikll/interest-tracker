// Paying early / ahead, the Mark-paid amount, and every screen or job that reads those months:
// edits and deletes, closed loans, rent changes, move-out, reminders, receipts, dashboards, calendar, ceilings.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const smsPush = require('../src/lib/smsPush');
const { resetDb, startServer, api } = require('./helpers');

let srv, ta, tb, sms;
const realSend = smsPush.sendSms;
test.before(async () => { srv = await startServer(); });
test.after(async () => { smsPush.sendSms = realSend; await srv.close(); await prisma.$disconnect(); });

test.beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { JOB_SECRET: 'job-key', SMS_DEVICE_TOKEN: 'device', SMS_SECRET: 'secret',
    SMS_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'p', client_email: 'x@p', private_key: 'k' }) });
  sms = [];
  smsPush.sendSms = async (args) => { sms.push(args); return { id: args.id }; };
  const mk = (u) => prisma.user.create({ data: { username: u, password: 'x', name: u, role: 'MEMBER', smsReminders: true } });
  [ta, tb] = (await Promise.all([mk('a'), mk('b')])).map((u) => jwt.sign({ userId: u.id }, process.env.JWT_SECRET));
});

const as = (token) => async (method, path, body, status) => {
  const r = await api(srv.url, `/api${path}`, { method, token, body });
  if (status !== undefined) assert.equal(r.status, status, `${method} ${path} → ${JSON.stringify(r.body)}`);
  return r;
};
const A = (...args) => as(ta)(...args);
const call = (method, path, body, status, token = ta) => as(token)(method, path, body, status).then((r) => r.body);
const job = async () => (await fetch(`${srv.url}/api/jobs/rent-reminders`, { method: 'POST', headers: { 'X-Job-Key': 'job-key' } })).json();
const today = (d) => { process.env.FAKE_TODAY = d; };

// ---- lending helpers
async function borrowerWith(loans) {
  const b = await call('POST', '/borrowers', { name: 'Meena', phone: '9876543210' }, 201);
  const ids = [];
  for (const [startDate, monthlyInterest] of loans) ids.push((await call('POST', '/loans', { borrowerId: b.id, principal: 100000, monthlyInterest, startDate }, 201)).id);
  return { borrowerId: b.id, loanIds: ids };
}
const pay = (borrowerId, amount, loanId) => call('POST', '/payments', { borrowerId, amount, paymentDate: process.env.FAKE_TODAY, ...(loanId && { loanId }) }, 201);
async function ledger(borrowerId) { // { loanId: [[due, paid, status]] } oldest first
  const b = await call('GET', `/borrowers/${borrowerId}`, undefined, 200);
  return Object.fromEntries(b.loans.map((l) => [l.id, l.interestRecords.map((r) => [r.dueDate.slice(0, 10), Number(r.paidAmount), r.status])]));
}
const loanOf = async (borrowerId, loanId) => (await call('GET', `/borrowers/${borrowerId}`, undefined, 200)).loans.find((l) => l.id === loanId);

// ---- rent helpers
async function tenant({ startDate = '2026-09-01', dueDay = 5, amount = 7500, timing = 'IN_ADVANCE', previousBalance } = {}) {
  const cat = await call('POST', '/categories', { name: 'Rent', unitLabel: 'Flat', payerLabel: 'Tenant' }, 201);
  const place = await call('POST', `/categories/${cat.id}/places`, { name: 'B1' }, 201);
  const unit = await call('POST', `/places/${place.id}/units`, { name: 'F1', defaultAmount: amount }, 201);
  const a = await call('POST', '/agreements', { unitId: unit.id, newPayer: { name: 'Ravi', phone: '9840012345' }, startDate, dueDay, amount,
    timing, firstMonthRule: 'FULL', lastMonthRule: 'FULL', ...(previousBalance && { previousBalance }) }, 201);
  return { id: a.id, catId: cat.id };
}
const rent = (agreementId, amount, paymentDate = process.env.FAKE_TODAY) =>
  call('POST', '/recurring-payments', { agreementId, amount, paymentDate, method: 'UPI' }, 201);
async function dues(id) {
  const a = await call('GET', `/agreements/${id}`, undefined, 200);
  return { a, rows: a.dues.map((d) => [d.period, Number(d.amount), Number(d.paidAmount), d.status]) };
}
const receipt = (prefix, id) => sms.find((s) => s.id === `receipt-${prefix}-${id}`)?.text;

// ===================== lending

test('lending: auto-split fills months ahead by date across loans; a loanId keeps it to that loan', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [A1, B1] } = await borrowerWith([['2026-04-10', 1000], ['2026-04-20', 500]]);
  for (const amount of [1500, 1500]) assert.equal((await pay(borrowerId, amount)).remainingUnallocatedPayment, 0);
  assert.equal((await pay(borrowerId, 600, B1)).remainingUnallocatedPayment, 0);
  assert.deepEqual(await ledger(borrowerId), {
    [A1]: [['2026-05-10', 1000, 'PAID'], ['2026-06-10', 1000, 'PAID']],
    [B1]: [['2026-05-20', 500, 'PAID'], ['2026-06-20', 500, 'PAID'], ['2026-07-20', 500, 'PAID'], ['2026-08-20', 100, 'PARTIALLY_PAID']],
  });
});

test('lending: editing or deleting payments never leaves a gap before a part-paid month ahead', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-04-10', 1000]]);
  await pay(borrowerId, 1000); // May
  const p2 = (await pay(borrowerId, 2000)).payment.id; // June, July
  const p3 = (await pay(borrowerId, 500)).payment.id; // August, part
  const months = async () => (await ledger(borrowerId))[L];

  await call('PUT', `/payments/${p2}`, { amount: 1500 }, 200);
  assert.deepEqual(await months(), [['2026-05-10', 1000, 'PAID'], ['2026-06-10', 1000, 'PAID'], ['2026-07-10', 500, 'PARTIALLY_PAID'], ['2026-08-10', 500, 'PARTIALLY_PAID']]);

  await call('DELETE', `/payments/${p3}`, undefined, 200); // August had only p3's money and is not due: it goes
  assert.deepEqual(await months(), [['2026-05-10', 1000, 'PAID'], ['2026-06-10', 1000, 'PAID'], ['2026-07-10', 500, 'PARTIALLY_PAID']]);

  await call('PUT', `/payments/${p2}`, { amount: 3500 }, 200);
  assert.deepEqual((await months()).map((m) => m.slice(0, 2)), [['2026-05-10', 1000], ['2026-06-10', 1000], ['2026-07-10', 1000], ['2026-08-10', 1000], ['2026-09-10', 500]]);
});

test('lending: a closed loan takes no months ahead, and Mark paid refuses money that would land nowhere', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-04-10', 1000]]);
  await prisma.loan.update({ where: { id: L }, data: { status: 'CLOSED' } }); // closed before settlements existed
  const [may] = (await loanOf(borrowerId, L)).interestRecords;

  const r = await A('PUT', `/interest-records/${may.id}/clear`, { amount: 1500 }, 400);
  assert.match(r.body.error, /Only ₹1,000 can go to this loan's months/);
  assert.deepEqual((await ledger(borrowerId))[L], [['2026-05-10', 0, 'PENDING']]); // rolled back
  assert.equal(await prisma.payment.count(), 0);

  await call('PUT', `/interest-records/${may.id}/clear`, { amount: 1000 }, 200); // exactly the balance is fine
  const over = await A('POST', '/payments', { borrowerId, amount: 700, loanId: L, paymentDate: '2026-06-08' }, 409); // so does the general payment form
  assert.match(over.body.error, /no active loan/);
  assert.equal(await prisma.payment.count(), 1);
  assert.deepEqual((await ledger(borrowerId))[L], [['2026-05-10', 1000, 'PAID']]);
  assert.equal((await loanOf(borrowerId, L)).upcomingDueDate, null);
});

test('lending: the 120-month ceiling stops months ahead; the rest is reported unallocated', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-04-10', 100]]);
  const p = await pay(borrowerId, 13000);
  const recs = (await ledger(borrowerId))[L];
  assert.equal(recs.length, 122); // May 2026 + June 2026 … June 2036
  assert.equal(recs.at(-1)[0], '2036-06-10');
  assert.equal(p.remainingUnallocatedPayment, 800);
});

test('lending: paise stay exact across months paid ahead', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-04-10', 333.33]]);
  await pay(borrowerId, 333.33);
  const p = await pay(borrowerId, 1000);
  assert.deepEqual((await ledger(borrowerId))[L].slice(1), [['2026-06-10', 333.33, 'PAID'], ['2026-07-10', 333.33, 'PAID'], ['2026-08-10', 333.33, 'PAID'], ['2026-09-10', 0.01, 'PARTIALLY_PAID']]);
  const allocs = await prisma.paymentAllocation.findMany({ where: { paymentId: p.payment.id } });
  assert.equal(allocs.reduce((s, a) => s + Math.round(Number(a.amount) * 100), 0), 100000);
});

test('lending: receipt lists months cleared ahead; no reminder for a month paid early; a part-paid one is reminded for the rest', async () => {
  today('2026-06-08');
  const { borrowerId } = await borrowerWith([['2026-04-10', 1000]]);
  await pay(borrowerId, 1000);
  const p = await pay(borrowerId, 1500);
  assert.equal(receipt('loan', p.payment.id), 'Hi Meena, received Rs 1,500 interest on 8 Jun 2026.\nCleared: Jun 2026 Rs 1,000.\nPart paid: Jul 2026 Rs 500.\nNothing due now.');

  today('2026-06-10');
  sms = [];
  await job();
  assert.equal(sms.filter((s) => s.id.startsWith('interest-')).length, 0);

  today('2026-07-10');
  await job();
  const texts = sms.filter((s) => s.id.startsWith('interest-')).map((s) => s.text);
  assert.deepEqual(texts, ['Hi Meena, your Jul 2026 interest of Rs 500 is due today.']);
});

test('lending: Mark paid rejects bad amounts and other owners; it can clear a part-paid month ahead; notes name the month', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-04-10', 1000]]);
  const [may] = (await loanOf(borrowerId, L)).interestRecords;
  for (const amount of [-5, 'abc', 10.123]) await A('PUT', `/interest-records/${may.id}/clear`, { amount }, 400);
  await as(tb)('PUT', `/interest-records/${may.id}/clear`, { amount: 100 }, 404);

  await pay(borrowerId, 2500); // May, June, July 500
  const july = (await loanOf(borrowerId, L)).interestRecords.find((r) => r.dueDate.startsWith('2026-07'));
  await call('PUT', `/interest-records/${july.id}/clear`, undefined, 200); // no amount: what is left
  assert.deepEqual((await ledger(borrowerId))[L].at(-1), ['2026-07-10', 1000, 'PAID']);
  const last = await prisma.payment.findFirst({ orderBy: { id: 'desc' } });
  assert.equal(Number(last.amount), 500);
  assert.equal(last.notes, 'For: Jul 2026');
  await A('PUT', `/interest-records/${july.id}/clear`, { amount: 10 }, 400); // already paid
});

test('lending: upcomingDueDate follows months paid ahead; none while something is unpaid or the loan is closed', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-01-31', 1000]]); // month-end due day clamps
  const up = async () => (await loanOf(borrowerId, L)).upcomingDueDate;
  assert.equal(await up(), null); // Feb–May unpaid
  await pay(borrowerId, 4000);
  assert.equal(await up(), '2026-06-30');
  await pay(borrowerId, 2000); // June, July ahead
  assert.equal(await up(), '2026-08-31');
  await prisma.loan.update({ where: { id: L }, data: { status: 'CLOSED' } }); // closed before settlements existed
  assert.equal(await up(), null);
});

test('lending: dashboard and calendar show a month paid ahead once, as paid; never overdue', async () => {
  today('2026-06-08');
  const { borrowerId } = await borrowerWith([['2026-04-10', 1000]]);
  await pay(borrowerId, 2500); // May, June, July 500
  const d = await call('GET', '/dashboard', undefined, 200);
  assert.equal(d.summary.overdueCount, 0);
  assert.equal(d.summary.totalPendingInterest, 0); // the part-paid month ahead is not owed yet, as on the Overview
  assert.equal(d.upcoming.length, 0); // June 10 is within 7 days but fully paid
  const cal = await call('GET', '/calendar?from=2026-06-01&to=2026-07-31&ledger=lending', undefined, 200);
  assert.deepEqual(cal.map((i) => [i.date, i.status, i.paid]), [['2026-06-10', 'PAID', 1000], ['2026-07-10', 'PARTIALLY_PAID', 500]]);
});

test('lending: moving a loan\'s start date keeps every rupee already paid ahead', async () => {
  today('2026-06-08');
  const { borrowerId, loanIds: [L] } = await borrowerWith([['2026-04-10', 1000]]);
  await pay(borrowerId, 3000); // May, June, July
  await call('PUT', `/loans/${L}`, { startDate: '2026-04-20' }, 200);
  const recs = (await ledger(borrowerId))[L];
  assert.equal(recs.reduce((s, r) => s + r[1], 0), 3000);
  assert.deepEqual(recs.map((r) => [r[0], r[2]]), [['2026-05-20', 'PAID'], ['2026-06-20', 'PAID'], ['2026-07-20', 'PAID']]); // same months, new due day
});

// ===================== rent

test('rent: editing an early payment up and down moves the months ahead; a part month stays credit', async () => {
  today('2026-11-03');
  const { id } = await tenant();
  await rent(id, 15000); // Sep, Oct
  const p2 = (await rent(id, 7500)).payment.id;
  assert.deepEqual((await dues(id)).rows.at(-1), ['2026-11', 7500, 7500, 'PAID']);

  const up = await call('PUT', `/recurring-payments/${p2}`, { amount: 18000 }, 200);
  assert.deepEqual((await dues(id)).rows.slice(2), [['2026-11', 7500, 7500, 'PAID'], ['2026-12', 7500, 7500, 'PAID']]);
  assert.equal(up.balances.creditPaise, 300000);

  const down = await call('PUT', `/recurring-payments/${p2}`, { amount: 3000 }, 200);
  assert.deepEqual((await dues(id)).rows.map((r) => r[0]), ['2026-09', '2026-10']);
  assert.equal(down.balances.creditPaise, 300000);

  const gone = await call('DELETE', `/recurring-payments/${p2}`, undefined, 200);
  assert.equal(gone.balances.creditPaise, 0);
});

test('rent: a rent change booked ahead refits the months paid ahead and shows in upcoming', async () => {
  today('2026-11-03');
  const { id } = await tenant();
  await rent(id, 15000);
  await rent(id, 15000); // Nov, Dec ahead
  await call('POST', `/agreements/${id}/rates`, { amount: 9000, effectiveFrom: '2026-12' }, 200);
  let { a, rows } = await dues(id);
  assert.deepEqual(rows.map((r) => r[0]), ['2026-09', '2026-10', '2026-11']); // ₹7,500 left can't cover a ₹9,000 December
  assert.equal(a.balances.creditPaise, 750000);
  assert.deepEqual(a.upcoming.map((u) => [u.period, u.amount]), [['2026-12', 9000], ['2027-01', 9000], ['2027-02', 9000]]);

  await call('POST', `/agreements/${id}/rates`, { amount: 5000, effectiveFrom: '2026-12' }, 200); // cut instead
  ({ a, rows } = await dues(id));
  assert.deepEqual(rows.at(-1), ['2026-12', 5000, 5000, 'PAID']);
  assert.equal(a.balances.creditPaise, 250000);
});

test('rent: move-out refunds months paid ahead past the end date, and nothing is upcoming after', async () => {
  today('2026-11-03');
  const { id } = await tenant();
  await rent(id, 15000);
  await rent(id, 15000); // Nov, Dec ahead
  await A('POST', `/agreements/${id}/move-out/preview`, { endDate: '2026-12-10', lastMonthRule: 'FULL' }, 400); // not in the future
  const pv = await call('POST', `/agreements/${id}/move-out/preview`, { endDate: '2026-11-03', lastMonthRule: 'FULL' }, 200);
  assert.deepEqual(pv.dues.map((d) => d.period), ['2026-09', '2026-10', '2026-11']);
  assert.equal(pv.creditPaise, 750000);

  await call('POST', `/agreements/${id}/move-out`, { endDate: '2026-11-03', lastMonthRule: 'FULL', applyAdvance: false }, 200);
  const { a } = await dues(id);
  assert.equal(a.status, 'ENDED');
  assert.deepEqual(a.upcoming, []);
  assert.deepEqual(a.advances.map((e) => [e.type, Number(e.amount)]), [['CREDIT_REFUNDED', 7500]]);
});

test('rent: receipt says the month paid early is cleared; no reminder on its due date', async () => {
  today('2026-11-03');
  const { id } = await tenant();
  await rent(id, 15000);
  const p = await rent(id, 7500);
  assert.equal(receipt('rent', p.payment.id), 'Hi Ravi, received Rs 7,500 for F1 on 3 Nov 2026.\nCleared: Nov 2026 Rs 7,500.\nNothing due now.');
  today('2026-11-05');
  sms = [];
  await job();
  assert.equal(sms.filter((s) => s.id.startsWith('rent-')).length, 0);
});

test('rent: category dashboard, unit status and calendar with a month paid ahead', async () => {
  today('2026-11-03');
  const { id, catId } = await tenant();
  await rent(id, 15000);
  await rent(id, 7500); // November ahead of its 5th
  const d = await call('GET', `/categories/${catId}/dashboard?month=2026-11`, undefined, 200);
  assert.deepEqual([d.stats.pending, d.stats.overdue, d.stats.collectedThisMonth, d.stats.dueThisMonth], [0, 0, 22500, 7500]);
  assert.equal(d.units[0].status, 'PAID');
  const cal = await call('GET', `/calendar?from=2026-11-01&to=2026-12-31&ledger=category:${catId}`, undefined, 200);
  assert.deepEqual(cal.map((i) => [i.date, i.status]), [['2026-11-05', 'PAID'], ['2026-12-05', 'SCHEDULED']]);
});

test('rent: previous balance and in-arrears billing with an early payment; upcoming months', async () => {
  today('2026-11-03');
  const { id } = await tenant({ timing: 'IN_ARREARS', previousBalance: 2000 });
  await rent(id, 17000); // previous balance, September (due Oct 5), October (due Nov 5: ahead)
  const { a, rows } = await dues(id);
  assert.deepEqual(rows, [['0000-00', 2000, 2000, 'PAID'], ['2026-09', 7500, 7500, 'PAID'], ['2026-10', 7500, 7500, 'PAID']]);
  assert.equal(a.dues.at(-1).dueDate.slice(0, 10), '2026-11-05');
  assert.deepEqual(a.upcoming.map((u) => [u.period, u.dueDate]), [['2026-11', '2026-12-05'], ['2026-12', '2027-01-05'], ['2027-01', '2027-02-05']]);
});

test('rent: two early payments at once stay consistent', async () => {
  today('2026-11-03');
  const { id } = await tenant();
  await rent(id, 15000);
  await Promise.all([rent(id, 7500), rent(id, 7500)]);
  const { a, rows } = await dues(id);
  assert.deepEqual(rows.map((r) => [r[0], r[3]]), [['2026-09', 'PAID'], ['2026-10', 'PAID'], ['2026-11', 'PAID'], ['2026-12', 'PAID']]);
  assert.equal(a.balances.creditPaise, 0);
});

test('rent: the 120-month ceiling stops months ahead; the rest stays credit', async () => {
  today('2026-11-03');
  const { id } = await tenant();
  await rent(id, 7500 * 130);
  const { a, rows } = await dues(id);
  assert.equal(rows.length, 123); // Sep, Oct + Nov 2026 … Nov 2036
  assert.equal(rows.at(-1)[0], '2036-11');
  assert.equal(a.balances.creditPaise, 5250000);
});
