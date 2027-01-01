// Principal repayment (interest split by days), closing a loan, re-opening it, and never deleting one.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const { resetDb, startServer, api } = require('./helpers');
const { interestDuePaise } = require('../src/services/interestService');

let srv, token;
test.before(async () => { srv = await startServer(); });
test.after(async () => { delete process.env.FAKE_TODAY; await srv.close(); await prisma.$disconnect(); });
test.beforeEach(async () => {
  await resetDb();
  const u = await prisma.user.create({ data: { username: 'owner', password: 'x', name: 'Owner', role: 'ADMIN' } });
  token = jwt.sign({ userId: u.id }, process.env.JWT_SECRET);
});
const call = (method, path, body) => api(srv.url, `/api${path}`, { method, token, body });
async function ok(method, path, body) {
  const r = await call(method, path, body);
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
// ₹50,000 at ₹1,000 a month, due on the 10th, from 10 Sep 2026
async function setup(today = '2026-12-20') {
  process.env.FAKE_TODAY = today;
  const b = await ok('POST', '/borrowers', { name: 'Asha', phone: '9000000001' });
  const l = await ok('POST', '/loans', { borrowerId: b.id, principal: 50000, monthlyInterest: 1000, startDate: '2026-09-10' });
  return { b: b.id, l: l.id };
}
const loanOf = async (b) => (await ok('GET', `/borrowers/${b}`)).loans[0];
const months = (loan) => loan.interestRecords.map((r) => [r.dueDate.slice(0, 10), r.amount, r.paidAmount, r.status]);

test('a month is charged by days before and after a repayment, rounded to the rupee', () => {
  const day = (s) => new Date(`${s}T00:00:00Z`);
  const loan = (reps, monthlyInterest) => ({ startDate: day('2026-09-10'), monthlyInterest,
    repayments: reps.map(([date, interestBefore, interestAfter]) => ({ date: day(date), interestBefore, interestAfter })) });
  const one = loan([['2026-12-20', 1000, 600]], 600);
  assert.equal(interestDuePaise(one, '2026-12-10'), 100000); // month before: old interest
  assert.equal(interestDuePaise(one, '2027-01-10'), 72900); // 1000*10/31 + 600*21/31 = 729.03
  assert.equal(interestDuePaise(one, '2027-02-10'), 60000);
  // on a due date nothing is split: the old month is full, the next one is at the new interest
  const onDue = loan([['2026-12-10', 1000, 600]], 600);
  assert.equal(interestDuePaise(onDue, '2026-12-10'), 100000);
  assert.equal(interestDuePaise(onDue, '2027-01-10'), 60000);
  // two in one month: 1000*10/31 + 600*5/31 + 400*16/31 = 625.81
  assert.equal(interestDuePaise(loan([['2026-12-20', 1000, 600], ['2026-12-25', 600, 400]], 400), '2027-01-10'), 62600);
  assert.equal(interestDuePaise(loan([], 1000.5), '2027-01-10'), 100050); // no split: exact, not rounded
  assert.throws(() => interestDuePaise({ startDate: day('2026-09-10'), monthlyInterest: 1 }, '2027-01-10')); // repayments not loaded
});

test('principal repayment lowers principal and interest, never counts as income, and can be undone', async () => {
  const { b, l } = await setup();
  await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 3000, paymentDate: '2026-12-12' });
  const pre = await ok('POST', `/loans/${l}/repayments/preview`, { amount: 20000, date: '2026-12-20' });
  assert.deepEqual(pre, { principalBefore: 50000, principalAfter: 30000, interestBefore: 1000, interestAfter: 600,
    month: { dueDate: '2027-01-10', amount: 729 }, kept: [] });
  assert.equal((await loanOf(b)).principal, 50000, 'a preview saves nothing');

  const onDue = await ok('POST', `/loans/${l}/repayments/preview`, { amount: 20000, date: '2026-12-10' });
  assert.deepEqual(onDue.month, { dueDate: '2027-01-10', amount: 600 });

  await ok('POST', `/loans/${l}/repayments`, { amount: 20000, date: '2026-12-20', notes: 'Cash' });
  let loan = await loanOf(b);
  assert.deepEqual([loan.principal, loan.monthlyInterest, loan.repayments.length], [30000, 600, 1]);
  assert.deepEqual(loan.upcoming.map((u) => [u.dueDate, u.amount]), [['2027-01-10', 729], ['2027-02-10', 600], ['2027-03-10', 600]]);
  let d = await ok('GET', '/dashboard');
  assert.deepEqual([d.summary.collectedTotal, d.summary.principalReturned, d.summary.totalPrincipalLent], [3000, 20000, 30000]);
  const o = await ok('GET', '/overview');
  assert.deepEqual([o.collectedTotal, o.lentOut], [3000, 30000]);

  // the same split everywhere the coming month is shown
  assert.equal((await ok('GET', '/calendar?from=2027-01-01&to=2027-01-31'))[0].amount, 729);
  assert.equal((await ok('GET', '/analytics/monthly?year=2027&month=1')).selectedMonthSummary.totalExpected, 729);
  process.env.FAKE_TODAY = '2027-01-05';
  assert.equal((await ok('GET', '/dashboard')).upcoming[0].pendingAmount, 729);
  assert.equal((await ok('GET', '/overview')).upcoming[0].amount, 729);
  process.env.FAKE_TODAY = '2027-02-10';
  assert.deepEqual(months(await loanOf(b)).slice(-2), [['2027-01-10', 729, 0, 'PENDING'], ['2027-02-10', 600, 0, 'PENDING']]);

  await ok('DELETE', `/loans/${l}/repayments/last`);
  loan = await loanOf(b);
  assert.deepEqual([loan.principal, loan.monthlyInterest, loan.repayments.length], [50000, 1000, 0]);
  assert.deepEqual(months(loan).slice(-2).map((m) => m[1]), [1000, 1000]);
  assert.equal((await call('DELETE', `/loans/${l}/repayments/last`)).status, 404);
});

test('a backdated repayment re-prices unpaid months and leaves an already paid month alone', async () => {
  const { b, l } = await setup('2027-02-15'); // dues 10 Oct .. 10 Feb
  await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 4300, paymentDate: '2027-01-12' }); // Oct-Jan paid, 300 on Feb
  const r = await ok('POST', `/loans/${l}/repayments`, { amount: 20000, date: '2026-12-20' });
  assert.deepEqual(r.kept.map((k) => [k.dueDate, k.amount]), [['2027-01-10', 1000]]);
  assert.deepEqual(months(await loanOf(b)).slice(-2), [['2027-01-10', 1000, 1000, 'PAID'], ['2027-02-10', 600, 300, 'PARTIALLY_PAID']]);
  assert.equal((await ok('GET', '/overview')).collectedTotal, 4300);
});

test('months paid early after a repayment take the split amount', async () => {
  const { b, l } = await setup();
  await ok('POST', `/loans/${l}/repayments`, { amount: 20000, date: '2026-12-20' });
  await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 3000 + 729 + 600, paymentDate: '2026-12-20' });
  assert.deepEqual(months(await loanOf(b)).slice(-2), [['2027-01-10', 729, 729, 'PAID'], ['2027-02-10', 600, 600, 'PAID']]);
});

test('repayment checks', async () => {
  const { b, l } = await setup();
  const bad = async (body, re, status = 400) => {
    const r = await call('POST', `/loans/${l}/repayments`, body);
    assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re);
  };
  await bad({ amount: 50000, date: '2026-12-20' }, /Close loan/);
  await bad({ amount: 60000, date: '2026-12-20' }, /more than/);
  await bad({ amount: 0, date: '2026-12-20' }, /greater than zero/);
  await bad({ amount: 100, date: '2026-12-21' }, /future/);
  await bad({ amount: 100, date: '2026-09-09' }, /before the loan/);
  await bad({ amount: 100, date: '2026-02-30' }, /valid/);
  await ok('POST', `/loans/${l}/repayments`, { amount: 10000, date: '2026-12-15', monthlyInterest: 750 });
  assert.equal((await loanOf(b)).monthlyInterest, 750); // edited interest wins over the same-rate default
  await bad({ amount: 100, date: '2026-12-14' }, /before the last repayment/);
  const r = await call('PUT', `/loans/${l}`, { startDate: '2026-12-16' });
  assert.equal(r.status, 400); assert.match(r.body.error, /repayment/);
});

test('closing: collect part, waive the rest, totals keep what was received', async () => {
  const { b, l } = await setup(); // Oct, Nov, Dec due = 3000; 10 days running = 1000*10/31 = 323
  await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 1500, paymentDate: '2026-11-12' });
  const pre = await ok('POST', `/loans/${l}/settle/preview`, { date: '2026-12-20' });
  assert.deepEqual([pre.principal, pre.unpaid, pre.running, pre.interestDue], [50000, 1500, 323, 1823]);
  assert.equal((await loanOf(b)).status, 'ACTIVE', 'a preview saves nothing');
  assert.equal((await call('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 1824 })).status, 400);
  assert.equal((await call('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50001, interestReceived: 0 })).status, 400);

  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 48000, interestReceived: 1000 });
  const loan = await loanOf(b);
  assert.deepEqual([loan.status, loan.principal, loan.closedOn.slice(0, 10)], ['CLOSED', 0, '2026-12-20']);
  assert.deepEqual([loan.repayments[0].amount, loan.repayments[0].writtenOff, loan.repayments[0].settlement], [48000, 2000, true]);
  assert.deepEqual(loan.interestRecords.map((r) => [r.dueDate.slice(0, 10), r.amount, r.paidAmount, r.waived, r.status]), [
    ['2026-10-10', 1000, 1000, 0, 'PAID'], ['2026-11-10', 1000, 1000, 0, 'PAID'], ['2026-12-10', 500, 500, 500, 'PAID'], ['2026-12-20', 0, 0, 323, 'WAIVED']]);
  const o = await ok('GET', '/overview');
  assert.deepEqual([o.collectedTotal, o.lentOut, o.totals.pending], [2500, 0, 0]);
  assert.equal((await ok('GET', '/analytics/monthly?year=2026&month=12')).selectedMonthSummary.totalPending, 0);
  assert.ok((await ok('GET', '/calendar?from=2026-12-01&to=2026-12-31')).every((e) => e.amount > 0));
});

test('a settled loan is locked; re-opening restores principal, waived interest and the schedule', async () => {
  const { b, l } = await setup();
  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 3200 }); // 200 of the 323 running
  const pay = (await ok('GET', '/payments'))[0];
  for (const [m, p, body] of [['DELETE', `/payments/${pay.id}`], ['PUT', `/payments/${pay.id}`, { amount: 1 }], ['PUT', `/loans/${l}`, { principal: 5 }],
    ['POST', '/payments', { borrowerId: b, loanId: l, amount: 5 }], ['POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 0, interestReceived: 0 }],
    ['POST', `/loans/${l}/repayments`, { amount: 5, date: '2026-12-20' }], ['DELETE', `/loans/${l}/repayments/last`]]) {
    assert.equal((await call(m, p, body)).status, 409, `${m} ${p}`);
  }
  await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  const loan = await loanOf(b);
  assert.deepEqual([loan.status, loan.principal, loan.monthlyInterest, loan.closedOn, loan.repayments.length], ['ACTIVE', 50000, 1000, null, 0]);
  // the closing day's part month is gone; its 200 moved to the month it belongs to
  assert.deepEqual(months(loan), [['2026-10-10', 1000, 1000, 'PAID'], ['2026-11-10', 1000, 1000, 'PAID'], ['2026-12-10', 1000, 1000, 'PAID'], ['2027-01-10', 1000, 200, 'PARTIALLY_PAID']]);
  assert.equal((await ok('GET', '/overview')).collectedTotal, 3200);
});

test('closing after paying ahead keeps the money and asks for nothing twice', async () => {
  const { b, l } = await setup();
  await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 5000, paymentDate: '2026-12-12' }); // to 10 Feb
  const pre = await ok('POST', `/loans/${l}/settle/preview`, { date: '2026-12-20' });
  assert.deepEqual([pre.unpaid, pre.running, pre.interestDue, pre.paidAhead], [0, 0, 0, 1677]); // 2000 ahead − 323 used
  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 0 });
  assert.equal((await ok('GET', '/overview')).collectedTotal, 5000);
  await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  assert.deepEqual(months(await loanOf(b)).slice(-2), [['2027-01-10', 1000, 1000, 'PAID'], ['2027-02-10', 1000, 1000, 'PAID']]);
});

test('closing in the past drops the months charged after it', async () => {
  const { b, l } = await setup('2027-02-15');
  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-10', principalReturned: 50000, interestReceived: 3000 });
  assert.deepEqual(months(await loanOf(b)).map((m) => m[0]), ['2026-10-10', '2026-11-10', '2026-12-10']);
});

test('loans are never deleted, nor a borrower with one', async () => {
  const { b, l } = await setup();
  const r = await call('DELETE', `/loans/${l}`);
  assert.equal(r.status, 409); assert.match(r.body.error, /close/i);
  assert.equal((await call('DELETE', `/borrowers/${b}`)).status, 409);
  assert.equal((await call('PUT', `/loans/${l}/status`, { status: 'CLOSED' })).status, 409); // the old one-click close
  assert.equal(await prisma.loan.count(), 1);
});

test('another owner cannot repay, settle or undo', async () => {
  const { l } = await setup();
  const other = await prisma.user.create({ data: { username: 'x', password: 'x', name: 'X', role: 'MEMBER' } });
  const t2 = jwt.sign({ userId: other.id }, process.env.JWT_SECRET);
  for (const [m, p] of [['POST', 'repayments'], ['POST', 'repayments/preview'], ['DELETE', 'repayments/last'], ['POST', 'settle'], ['POST', 'settle/preview']]) {
    const r = await api(srv.url, `/api/loans/${l}/${p}`, { method: m, token: t2, body: m === 'POST' ? { amount: 5, date: '2026-12-20', principalReturned: 0, interestReceived: 0 } : undefined });
    assert.equal(r.status, 404, `${m} ${p}`);
  }
});
