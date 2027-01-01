// Bugs found by review round 1 (2027-01-01), each pinned by one test.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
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

test('move-out leaves earlier paid months at the price they were paid', async () => {
  at('2027-01-31');
  const { g } = await rent();
  await pay(g, 10000, '2026-12-05');
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-12', amount: 4000 });
  await pay(g, 4000, '2027-01-05');
  await ok('POST', `/agreements/${g}/move-out`, { endDate: '2027-01-31' });
  assert.deepEqual(await dues(g), { '2026-11': [5000, 5000], '2026-12': [5000, 5000], '2027-01': [4000, 4000] });
  assert.equal(await prisma.advanceEntry.count(), 0); // nothing refunded
});

test('move-out in a part month still gives back the unused days', async () => {
  const { g } = await rent();
  await pay(g, 10000, '2026-12-05');
  await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-12-10' });
  assert.deepEqual((await dues(g))['2026-12'], [1612.9, 1612.9]); // 5000 × 10/31
  assert.equal(Number((await prisma.advanceEntry.findFirst()).amount), 3387.1);
});

test('previous balance survives a free first month at move-out, and a start date still ahead', async () => {
  const { g } = await rent({ startDate: '2026-12-10', firstMonthRule: 'FREE', previousBalance: 3000 });
  await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-12-18' });
  assert.deepEqual(await dues(g), { '0000-00': [3000, 0] });
  const later = await rent({ startDate: '2027-01-01', previousBalance: 3000 });
  assert.deepEqual(await dues(later.g), { '0000-00': [3000, 0] });
});

test('payments still work after the due day or timing changes', async () => {
  const { g } = await rent();
  await pay(g, 10000, '2026-12-05');
  await ok('PUT', `/agreements/${g}/billing`, { dueDay: 25 });
  await pay(g, 5000, '2026-12-18');
  assert.deepEqual(await dues(g), { '2026-11': [5000, 5000], '2026-12': [5000, 5000], '2027-01': [5000, 5000] });
  await ok('PUT', `/agreements/${g}/billing`, { timing: 'IN_ARREARS' });
  assert.equal((await ok('GET', `/agreements/${g}`)).balances.creditPaise, 0);
});

test('moving in and out in one month follows the last-month choice', async () => {
  for (const [lastMonthRule, want] of [['PRORATED', 2903.23], ['FULL', 5000], ['FREE', undefined]]) {
    const { g } = await rent({ startDate: '2026-12-01' });
    await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-12-18', lastMonthRule });
    assert.equal((await dues(g))['2026-12']?.[0], want);
  }
});

test('category page keeps an archived group\'s money, and counts rent in arrears as billed', async () => {
  const { c, p, g } = await rent();
  await pay(g, 5000, '2026-12-05');
  await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-12-10', lastMonthRule: 'FULL' });
  await ok('PUT', `/places/${p}`, { archived: true });
  const { stats } = await ok('GET', `/categories/${c}/dashboard`); const o = await ok('GET', '/overview');
  assert.deepEqual([stats.collectedThisMonth, stats.pending, stats.overdue], [5000, 5000, 5000]);
  assert.deepEqual([o.totals.received, o.totals.pending, o.totals.overdue], [5000, 5000, 5000]);
  const late = await rent({ timing: 'IN_ARREARS' });
  assert.equal((await ok('GET', `/categories/${late.c}/dashboard`)).stats.dueThisMonth, 5000);
});

test('a new note on a passed-on rent payment changes nothing owed; unlinking is listed', async () => {
  const { g } = await rent();
  const cr = await ok('POST', '/creditors', { name: 'Asif', amount: 3000, date: '2026-11-01' });
  const { payment } = await pay(g, 5000, '2026-12-05', { repayTo: { creditorId: cr.id } });
  await ok('POST', `/creditors/${cr.id}/entries`, { type: 'BORROWED', amount: 10000, date: '2026-12-06' });
  for (const repayTo of [undefined, { creditorId: cr.id }]) {
    await ok('PUT', `/recurring-payments/${payment.id}`, { notes: `n${!!repayTo}`, repayTo });
    assert.equal((await ok('GET', `/creditors/${cr.id}`)).left, 10000);
  }
  await ok('PUT', `/recurring-payments/${payment.id}`, { repayTo: null });
  assert.equal((await ok('GET', `/creditors/${cr.id}`)).left, 13000);
  const lines = (await ok('GET', '/history')).rows.map((h) => `${h.action} ${h.title}`);
  assert.ok(lines.includes('DELETED Repaid ₹3,000, Asif'));
  assert.equal(lines.filter((l) => l === 'CREATED Repaid ₹3,000, Asif').length, 1);
});

test('a deleted person and rent payment come back right in either order', async () => {
  for (const personFirst of [true, false]) for (const deletePersonFirst of [true, false]) {
    const { g } = await rent();
    const cr = await ok('POST', '/creditors', { name: 'Ram', amount: 40000, date: '2026-11-01' });
    await ok('POST', `/creditors/${cr.id}/entries`, { type: 'REPAID', amount: 500, date: '2026-12-01' });
    const { payment } = await pay(g, 7000, '2026-12-05', { repayTo: { creditorId: cr.id } });
    const del = [`/creditors/${cr.id}`, `/recurring-payments/${payment.id}`];
    for (const path of deletePersonFirst ? del : del.reverse()) await ok('DELETE', path);
    const h = (await ok('GET', '/history')).rows.filter((x) => x.canRestore);
    const [person, money] = [h.find((x) => x.entity === 'Creditor'), h.find((x) => x.entity === 'RecurringPayment')];
    for (const x of personFirst ? [person, money] : [money, person]) await ok('POST', `/history/${x.id}/restore`);
    assert.equal((await ok('GET', `/creditors/${cr.id}`)).left, 32500, `person first ${personFirst}, deleted first ${deletePersonFirst}`);
  }
});

test('restoring a rent payment gives a month its old price back', async () => {
  const { g } = await rent();
  const { payment } = await pay(g, 10000, '2026-12-05');
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-12', amount: 6000 });
  const gone = await ok('DELETE', `/recurring-payments/${payment.id}`);
  assert.equal(gone.balances.unpaidPaise, 1100000);
  const h = (await ok('GET', '/history')).rows.find((x) => x.canRestore);
  await ok('POST', `/history/${h.id}/restore`);
  assert.deepEqual(await dues(g), { '2026-11': [5000, 5000], '2026-12': [5000, 5000] });
});

test('requests that meet on a new due day all succeed', async () => {
  const { b } = await loan(); await rent({ startDate: '2026-11-10', dueDay: 10 });
  for (const d of ['2027-01-10', '2027-02-10', '2027-03-10']) {
    at(d);
    const all = await Promise.all([...['/overview', '/calendar?from=2027-01-01&to=2027-01-31', '/borrowers', '/dashboard'].map((p) => call('GET', p)), call('POST', '/payments', { borrowerId: b, amount: 100 })]);
    assert.deepEqual(all.map((r) => r.status).filter((s) => s !== 200 && s !== 201 && s !== 400), []);
    assert.equal(all.at(-1).status, 201);
  }
});

test('dates: two-digit years, future and too-early payments are refused; an old date may stay', async () => {
  const { b, l } = await loan();
  assert.equal((await call('POST', '/loans', { borrowerId: b, principal: 1, monthlyInterest: 1, startDate: '0026-12-18' })).status, 400);
  assert.equal((await call('PUT', `/loans/${l}`, { startDate: '9999-12-18' })).status, 400);
  for (const paymentDate of ['2027-12-18', '2020-01-01', '0026-12-18', 'garbage', 5]) assert.equal((await call('POST', '/payments', { borrowerId: b, amount: 100, paymentDate })).status, 400, String(paymentDate));
  const old = await prisma.payment.create({ data: { ownerId: uid, borrowerId: b, amount: 100, paymentDate: new Date('2020-01-01') } });
  await ok('PUT', `/payments/${old.id}`, { amount: 200, paymentDate: '2020-01-01' });
  assert.equal((await call('PUT', `/payments/${old.id}`, { amount: 200, paymentDate: '2020-01-02' })).status, 400);
});

test('a borrower\'s payment skips an old closed loan while another is active', async () => {
  const { b, l } = await loan({ startDate: '2026-06-10' });
  await prisma.loan.update({ where: { id: l }, data: { status: 'CLOSED' } });
  await ok('POST', '/loans', { borrowerId: b, principal: 1000, monthlyInterest: 1000, startDate: '2026-10-10' });
  assert.equal((await ok('GET', '/overview')).totals.pending, 2000);
  await ok('POST', '/payments', { borrowerId: b, amount: 2000, paymentDate: '2026-12-18' });
  assert.equal((await ok('GET', '/overview')).totals.pending, 0);
});

test('the same save sent twice is saved once', async () => {
  const { b } = await loan(); const body = { borrowerId: b, amount: 100 };
  const [x, y] = await Promise.all([1, 2].map(() => ok('POST', '/payments', body, ta, { 'X-Once': 'k1' })));
  const z = await ok('POST', '/payments', body, ta, { 'X-Once': 'k1' });
  assert.deepEqual([x.payment.id, y.payment.id, await prisma.payment.count()], [z.payment.id, z.payment.id, 1]);
  await ok('POST', '/payments', body, ta, { 'X-Once': 'k2' });
  assert.equal(await prisma.payment.count(), 2);
  assert.equal((await call('POST', '/payments', { borrowerId: b }, ta, { 'X-Once': 'k3' })).status, 400); // a refused try may be sent again
  await ok('POST', '/payments', body, ta, { 'X-Once': 'k3' });
});

test('accounts: same password refused, disabling ends old sign-ins, settings and balances are listed', async () => {
  assert.equal((await call('POST', '/auth/change-password', { currentPassword: 'password-1', newPassword: 'password-1' })).status, 400);
  const m = await ok('POST', '/admin/members', { username: 'm', name: 'M', password: 'password-1' });
  const token = jwt.sign({ userId: m.id, v: 0 }, process.env.JWT_SECRET);
  assert.equal((await call('GET', '/auth/profile', undefined, token)).status, 200);
  for (const active of [false, true]) await ok('PUT', `/admin/members/${m.id}`, { active });
  assert.equal((await call('GET', '/auth/profile', undefined, token)).status, 401);
  await ok('PUT', '/me/preferences', { upiId: 'asha@bank' });
  const { g } = await rent(); await ok('PUT', `/agreements/${g}/previous-balance`, { amount: 1500 });
  const rows = (await ok('GET', '/history')).rows;
  assert.deepEqual(rows.find((h) => h.title === 'Settings').changes, { upiId: [null, 'asha@bank'] });
  assert.deepEqual(rows.find((h) => h.title === 'Previous balance of Ravi (S1)').changes, { amount: [0, 1500] });
  assert.ok(rows.some((h) => h.title === 'Family account M (m) added'));
});

test('borrower text is checked, and phones are found however they are typed', async () => {
  for (const body of [{ name: '  ', phone: '1' }, { name: { x: 1 }, phone: '1' }, { name: 'a\u0000', phone: '1' }]) assert.equal((await call('POST', '/borrowers', body)).status, 400);
  assert.equal((await call('GET', '/borrowers?search=a&search=b')).status, 400);
  await rent();
  for (const q of ['9876543210', '98765 43210', '+919876543210', '43210']) assert.equal((await ok('GET', `/search?q=${encodeURIComponent(q)}`)).tenants.length, 1, q);
  assert.equal((await ok('GET', '/search?q=S1')).tenants.length, 1);
});

test('analytics: all time has no limit, credit is not still to come, today shows who is moved in', async () => {
  const { b } = await loan({ startDate: '2019-01-10' });
  await ok('POST', '/payments', { borrowerId: b, amount: 60000, paymentDate: '2020-01-10' });
  const { c, u, g } = await rent({ startDate: '2026-11-22', dueDay: 22, firstMonthRule: 'FULL', amount: 7500 });
  await pay(g, 9500, '2026-12-01');
  const d = await ok('GET', '/reports/analytics');
  assert.deepEqual([d.from, d.total.collected], ['2019-01', 67500]);
  assert.equal(d.forecast[0].byLedger[`category:${c}`], 5500);
  await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-12-18' });
  const unit = async () => (await ok('GET', '/reports/analytics')).units.find((x) => x.id === u).tenant;
  assert.equal(await unit(), null);
  await ok('POST', '/agreements', { unitId: u, amount: 1, newPayer: { name: 'New', phone: '2' }, startDate: '2026-12-18', dueDay: 1, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' });
  assert.equal(await unit(), 'New');
});

test('export keeps every column when a category reuses a word', async () => {
  await rent({}, { name: 'Odd', placeLabel: 'Status', unitLabel: 'Name', payerLabel: 'Name' });
  const res = await fetch(`${srv.url}/api/reports/all`, { headers: { Authorization: `Bearer ${ta}` } });
  const [row] = XLSX.utils.sheet_to_json(XLSX.read(Buffer.from(await res.arrayBuffer())).Sheets.Odd);
  assert.deepEqual([row['Status (group)'], row.Name, row['Name (person)'], row.Status], ['Main', 'S1', 'Ravi', 'ACTIVE']);
});

test('a new note on a loan payment leaves its months alone; the early-payment note names every month', async () => {
  const { b, l } = await loan();
  const month = (await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords.at(-1);
  await ok('PUT', `/interest-records/${month.id}/clear`);
  const months = async () => (await ok('GET', `/borrowers/${b}`)).loans[0].interestRecords.map((r) => [r.dueDate.slice(0, 7), Number(r.paidAmount)]);
  const before = await months(); const p = await prisma.payment.findFirst();
  await ok('PUT', `/payments/${p.id}`, { amount: 1000, notes: 'x' });
  assert.deepEqual([before, await months()], [[['2026-11', 0], ['2026-12', 1000]], before]);
  await ok('POST', '/payments', { borrowerId: b, loanId: l, amount: 5000, nameMonths: true });
  assert.equal((await prisma.payment.findFirst({ orderBy: { id: 'desc' } })).notes, 'For: Nov 2026, Jan 2027, Feb 2027, Mar 2027, Apr 2027');
});

test('lending figures: paying ahead owes nothing, the next due date is on the schedule, people are counted once', async () => {
  const { b } = await loan({ startDate: '2026-11-10' });
  await ok('POST', '/payments', { borrowerId: b, amount: 2500 });
  assert.equal((await ok('GET', `/borrowers/${b}`)).summary.totalPendingAmount, 0);
  assert.equal((await ok('GET', '/borrowers'))[0].totalPendingInterest, 0);
  const fresh = await loan({ startDate: '2026-12-20' });
  assert.equal((await ok('GET', `/borrowers/${fresh.b}`)).summary.nextDueDate.slice(0, 10), '2027-01-20');
  await loan({ startDate: '2026-06-10' });
  const { summary } = await ok('GET', '/dashboard');
  assert.deepEqual([summary.overdueCount, summary.totalPendingInterest], [1, 6000]);
});
