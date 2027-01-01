// Change history, deletes that can be restored, and signing out other devices.
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const prisma = require('../src/config/db');
const { _resetLoginLimiter } = require('../src/middleware/auth');
const { resetDb, startServer, api } = require('./helpers');

let srv; let ta; let tb;
const call = (t, method, path, body) => api(srv.url, `/api${path}`, { method, token: t, body });
async function ok(method, path, body) {
  const r = await call(ta, method, path, body);
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const login = async (username, password) => (await api(srv.url, '/api/auth/login', { method: 'POST', body: { username, password } })).body.token;
test.before(async () => { srv = await startServer(); });
test.after(async () => { delete process.env.FAKE_TODAY; await srv.close(); await prisma.$disconnect(); });
test.beforeEach(async () => {
  await resetDb(); _resetLoginLimiter();
  process.env.FAKE_TODAY = '2026-12-20';
  const password = await bcrypt.hash('password-1', 4);
  await prisma.user.createMany({ data: [{ username: 'a', password, name: 'A', role: 'ADMIN' }, { username: 'b', password, name: 'B', role: 'MEMBER' }] });
  [ta, tb] = [await login('a', 'password-1'), await login('b', 'password-1')];
});
const history = async () => (await ok('GET', '/history')).rows;
const latest = async () => (await history())[0];
const restore = async () => ok('POST', `/history/${(await history()).find((h) => h.canRestore).id}/restore`);
const collected = async () => (await ok('GET', '/overview')).collectedTotal;

async function loan() {
  const b = await ok('POST', '/borrowers', { name: 'Asha', phone: '1' });
  const l = await ok('POST', '/loans', { borrowerId: b.id, principal: 50000, monthlyInterest: 1000, startDate: '2026-09-10' });
  return { b: b.id, l: l.id };
}
async function rent() {
  const c = await ok('POST', '/categories', { name: 'Shops', placeLabel: 'Building', unitLabel: 'Shop', payerLabel: 'Tenant' });
  const p = await ok('POST', `/categories/${c.id}/places`, { name: 'Main' });
  const u = await ok('POST', `/places/${p.id}/units`, { name: 'S1', defaultAmount: 2000 });
  const a = await ok('POST', '/agreements', { unitId: u.id, amount: 2000, newPayer: { name: 'Ravi', phone: '2' }, startDate: '2026-11-01', dueDay: 1, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' });
  return { c: c.id, p: p.id, a: a.id };
}

test('creates and edits are listed newest first with old and new values', async () => {
  const { b } = await loan();
  await ok('PUT', `/borrowers/${b}`, { name: 'Asha K', phone: '1' });
  const p = (await ok('POST', '/payments', { borrowerId: b, amount: 1000, paymentDate: '2026-12-12' })).payment;
  await ok('PUT', `/payments/${p.id}`, { amount: 1500 });
  assert.deepEqual((await history()).map((h) => [h.action, h.title, h.changes]), [
    ['UPDATED', 'Payment of ₹1,500 from Asha K', { amount: [1000, 1500] }],
    ['CREATED', 'Payment of ₹1,000 from Asha K', null],
    ['UPDATED', 'Borrower Asha K', { name: ['Asha', 'Asha K'] }],
    ['CREATED', 'Loan of ₹50,000 to Asha', null],
    ['CREATED', 'Borrower Asha', null]]);
  assert.deepEqual((await call(tb, 'GET', '/history')).body.rows, []);
});

test('nothing is listed for a refused request, a preview, an unchanged save or a page view', async () => {
  const { b, l } = await loan();
  const n = (await history()).length;
  await call(ta, 'POST', '/payments', { borrowerId: b, amount: -1 });
  await ok('POST', `/loans/${l}/repayments/preview`, { amount: 100, date: '2026-12-20' });
  await ok('PUT', `/borrowers/${b}`, { name: 'Asha', phone: '1' });
  await ok('GET', '/overview');
  assert.equal((await history()).length, n);
});

test('a loan repayment, its undo, closing and re-opening are listed', async () => {
  const { l } = await loan();
  await ok('POST', `/loans/${l}/repayments`, { amount: 20000, date: '2026-12-20' });
  await ok('DELETE', `/loans/${l}/repayments/last`);
  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 0 });
  await ok('PUT', `/loans/${l}/status`, { status: 'ACTIVE' });
  const rows = await history();
  assert.deepEqual(rows.find((h) => / returned by /.test(h.title)).changes, { principal: [50000, 30000], monthlyInterest: [1000, 600] });
  assert.ok(!rows.some((h) => /₹0 to|₹30,000 to/.test(h.title)), 'one line per repayment or closing');
  const titles = rows.map((h) => h.title);
  for (const t of ['Principal of ₹20,000 returned by Asha', 'Principal repayment of ₹20,000 by Asha undone', 'Loan to Asha closed', 'Loan to Asha re-opened']) {
    assert.equal(titles.filter((x) => x === t).length, 1, `${t} in ${JSON.stringify(titles)}`);
  }
});

test('a deleted lending payment comes back with its months', async () => {
  const { b } = await loan();
  const p = (await ok('POST', '/payments', { borrowerId: b, amount: 1500, paymentDate: '2026-12-12', notes: 'UPI' })).payment;
  await ok('DELETE', `/payments/${p.id}`);
  assert.equal(await collected(), 0);
  assert.deepEqual([(await latest()).action, (await latest()).title, (await latest()).canRestore], ['DELETED', 'Payment of ₹1,500 from Asha', true]);
  await restore();
  assert.equal(await collected(), 1500);
  const [back] = await ok('GET', '/payments');
  assert.deepEqual([back.id, back.amount, back.notes, back.paymentDate.slice(0, 10), back.allocations.length], [p.id, 1500, 'UPI', '2026-12-12', 2]);
  assert.equal((await latest()).action, 'RESTORED');
  const del = (await history()).find((h) => h.action === 'DELETED');
  assert.equal(del.canRestore, false);
  assert.equal((await call(ta, 'POST', `/history/${del.id}/restore`)).status, 409, 'not twice');
  assert.equal(await collected(), 1500);
});

test('a deleted rent payment comes back, with its Money I owe link', async () => {
  const { a } = await rent();
  const c = await ok('POST', '/creditors', { name: 'Uncle', amount: 5000, date: '2026-11-01' });
  const { payment } = await ok('POST', '/recurring-payments', { agreementId: a, amount: 2000, paymentDate: '2026-11-02', method: 'UPI', repayTo: { creditorId: c.id } });
  await ok('DELETE', `/recurring-payments/${payment.id}`);
  assert.deepEqual([await collected(), (await ok('GET', `/creditors/${c.id}`)).left], [0, 5000]);
  await restore();
  assert.deepEqual([await collected(), (await ok('GET', `/creditors/${c.id}`)).left], [2000, 3000]);
});

test('expenses, borrowers without loans, creditors and their lines come back', async () => {
  const { c, p } = await rent();
  const e = await ok('POST', `/categories/${c}/expenses`, { amount: 5000, date: '2026-12-01', description: 'Repair', placeId: p });
  await ok('DELETE', `/expenses/${e.id}`); await restore();
  assert.deepEqual((await ok('GET', `/categories/${c}/dashboard`)).expenses.map((x) => [x.id, x.amount, x.placeName]), [[e.id, 5000, 'Main']]);

  const b = await ok('POST', '/borrowers', { name: 'Nobody', phone: '3', notes: 'n' });
  await ok('DELETE', `/borrowers/${b.id}`); await restore();
  assert.equal((await ok('GET', `/borrowers/${b.id}`)).notes, 'n');

  const cr = await ok('POST', '/creditors', { name: 'Uncle', amount: 5000, date: '2026-11-01' });
  const line = await ok('POST', `/creditors/${cr.id}/entries`, { type: 'REPAID', amount: 1000, date: '2026-12-01' });
  await ok('DELETE', `/debt-entries/${line.id}`); await restore();
  assert.equal((await ok('GET', `/creditors/${cr.id}`)).left, 4000);
  await ok('DELETE', `/creditors/${cr.id}`); await restore();
  assert.deepEqual([(await ok('GET', `/creditors/${cr.id}`)).left, (await ok('GET', `/creditors/${cr.id}`)).entries.length], [4000, 2]);
});

test('restore is refused when it would break something, and nothing half-happens', async () => {
  const { b, l } = await loan();
  const p = (await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 1000, paymentDate: '2026-12-12' })).payment;
  await ok('DELETE', `/payments/${p.id}`);
  await ok('POST', `/loans/${l}/settle`, { date: '2026-12-20', principalReturned: 50000, interestReceived: 0 });
  const del = (await history()).find((h) => h.action === 'DELETED');
  assert.equal((await call(ta, 'POST', `/history/${del.id}/restore`)).status, 409); // the loan was closed since
  assert.equal(await prisma.payment.count(), 0);
  assert.equal((await history()).find((h) => h.id === del.id).canRestore, true); // re-open the loan and it works
  assert.equal((await call(tb, 'POST', `/history/${del.id}/restore`)).status, 404); // another owner

  const { c, p: place } = await rent();
  const second = await ok('POST', `/categories/${c}/places`, { name: 'Annex' });
  const e = await ok('POST', `/categories/${c}/expenses`, { amount: 10, date: '2026-12-01', description: 'x', placeId: second.id });
  await ok('DELETE', `/expenses/${e.id}`);
  await ok('DELETE', `/places/${second.id}`);
  // its group is gone and can't come back: the expense returns without it
  await ok('POST', `/history/${(await history()).find((h) => h.canRestore && h.entity === 'Expense').id}/restore`);
  assert.equal((await prisma.expense.findUnique({ where: { id: e.id } })).placeId, null);
  assert.ok(place);
});

test('history pages with before=', async () => {
  for (let i = 0; i < 3; i++) await ok('POST', '/borrowers', { name: `B${i}`, phone: '1' });
  const first = await ok('GET', '/history?limit=2');
  assert.deepEqual([first.rows.length, first.more], [2, true]);
  const rest = await ok('GET', `/history?limit=2&before=${first.rows[1].id}`);
  assert.deepEqual([rest.rows.map((r) => r.title), rest.more], [['Borrower B0'], false]);
});

test('changing the password signs out other devices and keeps this one', async () => {
  const phone = await login('a', 'password-1');
  const r = await call(ta, 'POST', '/auth/change-password', { currentPassword: 'password-1', newPassword: 'password-2' });
  assert.equal(r.status, 200);
  assert.deepEqual([(await call(phone, 'GET', '/auth/profile')).status, (await call(ta, 'GET', '/auth/profile')).status, (await call(r.body.token, 'GET', '/auth/profile')).status], [401, 401, 200]);
});

test('sign out other devices; an admin reset signs the member out', async () => {
  const phone = await login('a', 'password-1');
  const r = await call(ta, 'POST', '/auth/sign-out-others');
  assert.deepEqual([(await call(phone, 'GET', '/auth/profile')).status, (await call(r.body.token, 'GET', '/auth/profile')).status], [401, 200]);
  ta = r.body.token;
  const member = (await ok('GET', '/admin/members'))[0];
  await ok('PUT', `/admin/members/${member.id}`, { password: 'password-9' });
  assert.equal((await call(tb, 'GET', '/auth/profile')).status, 401);
  assert.ok((await history()).some((h) => /Signed out/.test(h.title)));
});
