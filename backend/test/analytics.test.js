// Monthly Interest Analytics: months not on the ledger yet come from the loan schedule.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const { resetDb, startServer, api } = require('./helpers');

let srv, ta, tb, bor, closing;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); await prisma.$disconnect(); });
const call = async (token, method, path, body, status = 200) => {
  const r = await api(srv.url, `/api${path}`, { method, token, body });
  assert.equal(r.status, status, `${method} ${path} → ${JSON.stringify(r.body)}`);
  return r.body;
};
const A = (...x) => call(ta, ...x);
const month = (y, m, t = ta) => call(t, 'GET', `/analytics/monthly?year=${y}&month=${m}`);
const sums = (s) => [s.totalExpected, s.totalCollected, s.totalPending, s.totalRecords];

test.beforeEach(async () => {
  await resetDb();
  process.env.FAKE_TODAY = '2026-11-10';
  const mk = (username) => prisma.user.create({ data: { username, password: 'x', name: username, role: 'MEMBER' } });
  [ta, tb] = [await mk('a'), await mk('b')].map((u) => jwt.sign({ userId: u.id }, process.env.JWT_SECRET));
  bor = (await A('POST', '/borrowers', { name: 'Meena', phone: '1' }, 201)).id;
  const loan = (monthlyInterest, startDate) => A('POST', '/loans', { borrowerId: bor, principal: 10000, monthlyInterest, startDate }, 201);
  await loan(1000, '2026-09-05'); // due 5th: Oct, Nov on the ledger
  await loan(500, '2026-10-31'); // due month end: Nov 30 still ahead
  closing = (await loan(300, '2026-09-05')).id;
  await prisma.loan.update({ where: { id: closing }, data: { status: 'CLOSED' } }); // closed before settlements existed
});

test('a future month shows what each active loan will owe; closed loans do not count', async () => {
  const d = await month(2027, 2);
  assert.deepEqual(sums(d.selectedMonthSummary), [1500, 0, 1500, 2]); // Feb 28 clamp for the month-end loan
  assert.deepEqual(d.borrowerBreakdown.map((b) => [b.borrowerName, b.totalExpected, b.totalCollected, b.totalPending]), [['Meena', 1500, 0, 1500]]);
  assert.deepEqual(d.monthlyTrend.slice(-3).map((t) => [t.year, t.month, t.totalExpected]), [[2026, 12, 1500], [2027, 1, 1500], [2027, 2, 1500]]);
});

test('the current month includes dues later this month', async () => {
  const d = await month(2026, 11);
  assert.equal(await prisma.interestRecord.count({ where: { loanId: closing, dueDate: new Date('2026-11-05') } }), 1); // on the ledger, but nobody owes it: the loan is closed
  assert.equal(d.selectedMonthSummary.totalExpected, 1500);
  assert.equal(d.monthlyTrend.at(-1).totalExpected, d.selectedMonthSummary.totalExpected);
});

test('interest paid early counts as collected in its future month, never twice', async () => {
  const loans = (await A('GET', `/borrowers/${bor}`)).loans.filter((l) => Number(l.monthlyInterest) === 1000);
  await A('POST', '/payments', { borrowerId: bor, loanId: loans[0].id, amount: 3400, paymentDate: '2026-11-10' }, 201); // Oct, Nov, Dec + 400 of Jan
  assert.deepEqual(sums((await month(2026, 12)).selectedMonthSummary), [1500, 1000, 500, 2]);
  const jan = await month(2027, 1);
  assert.deepEqual(sums(jan.selectedMonthSummary), [1500, 400, 1100, 2]);
  assert.deepEqual(jan.monthlyTrend.slice(-2).map((t) => [t.totalExpected, t.totalCollected, t.totalPending]), [[1500, 1000, 500], [1500, 400, 1100]]);
});

test('months before a loan starts stay empty; other members see nothing', async () => {
  assert.deepEqual(sums((await month(2026, 8)).selectedMonthSummary), [0, 0, 0, 0]);
  const b = await month(2027, 2, tb);
  assert.deepEqual([sums(b.selectedMonthSummary), b.borrowerBreakdown, b.monthlyTrend.every((t) => t.totalExpected === 0)], [[0, 0, 0, 0], [], true]);
});
