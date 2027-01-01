// Bugs found by review round 3 (2027-01-01), each pinned by one test.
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

test('migrations run in the order they were made', () => {
  const dirs = require('fs').readdirSync(`${__dirname}/../prisma/migrations`).filter((d) => d !== 'migration_lock.toml').sort();
  assert.deepEqual(dirs.slice(-2), ['9_production', '9a_month_rates']);
});

test('page loads during a start date edit or a backdated closing never write the old months back', async () => {
  for (let i = 0; i < 12; i++) {
    const { b, l } = await loan({ startDate: '2026-06-10' });
    const pages = () => Array.from({ length: 6 }, async (_, k) => { await new Promise((r) => setTimeout(r, k * 2)); return ok('GET', `/borrowers/${b}`); });
    await Promise.all([ok('PUT', `/loans/${l}`, { startDate: i % 2 ? '2026-06-10' : '2026-06-15' }), ...pages()]);
    assert.equal(Object.keys(await months(b)).length, 6);
    await Promise.all([ok('POST', `/loans/${l}/settle`, { date: '2026-09-20', principalReturned: 0, interestReceived: 0 }), ...pages()]);
    assert.ok(Object.keys(await months(b)).every((d) => d <= '2026-09-20'));
  }
});

test('a month paid early keeps its price when its payment is restored or corrected after an interest change', async () => {
  const { b, l } = await loan({ startDate: '2026-11-05', monthlyInterest: 700 });
  await lend(b, 2100);
  const before = await months(b);
  await ok('PUT', `/loans/${l}`, { monthlyInterest: 1000 });
  const id = (await prisma.payment.findFirst()).id;
  await ok('PUT', `/payments/${id}`, { amount: 2200 });
  assert.deepEqual(await months(b), { ...before, '2027-03-05': [1000, 100] });
  await ok('PUT', `/payments/${id}`, { amount: 1000 });
  assert.deepEqual(Object.values(await months(b)), [[700, 700], [700, 300]]); // no unused month left behind
  await ok('PUT', `/payments/${id}`, { amount: 700 });
  await ok('PUT', `/payments/${id}`, { amount: 1700 });
  assert.deepEqual(Object.values(await months(b)), [[700, 700], [1000, 1000]]); // January was gone: billed anew
  await ok('DELETE', `/payments/${id}`); await ok('PUT', `/loans/${l}`, { monthlyInterest: 1500 }); await restoreLast('Payment');
  assert.deepEqual(Object.values(await months(b)), [[700, 700], [1000, 1000]]);
});

test('restoring a rent payment after a rent rise gives every month its old price, also ones the money moves on to', async () => {
  const { g } = await rent({ startDate: '2026-10-01', amount: 10000 });
  await pay(g, 1000, '2026-11-01'); const { payment } = await pay(g, 20000, '2026-12-05');
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-11', amount: 13000 });
  const before = await dues(g);
  await ok('DELETE', `/recurring-payments/${payment.id}`); await restoreLast('RecurringPayment');
  assert.deepEqual(await dues(g), before);
});

test('closing charges the part month at the interest that month was billed at', async () => {
  const { l } = await loan({ startDate: '2026-10-10', monthlyInterest: 1000 });
  await ok('PUT', `/loans/${l}`, { monthlyInterest: 3000 });
  const due = async (date) => (await ok('POST', `/loans/${l}/settle/preview`, { date })).interestDue;
  assert.deepEqual([await due('2026-12-09'), await due('2026-12-10')], [1967, 2000]);
  const paid = await loan({ startDate: '2026-10-10', monthlyInterest: 1000 });
  await lend(paid.b, 3000); await ok('PUT', `/loans/${paid.l}`, { monthlyInterest: 3000 });
  at('2027-01-05');
  assert.equal((await ok('POST', `/loans/${paid.l}/settle/preview`, { date: '2027-01-05' })).interestDue, 0);
});

test('a start date moved and put back leaves the prices as they were', async () => {
  const { b, l } = await loan({ startDate: '2026-10-10', monthlyInterest: 1000 });
  await ok('PUT', `/loans/${l}`, { monthlyInterest: 3000 });
  await ok('PUT', `/loans/${l}`, { startDate: '2026-10-25' });
  assert.deepEqual(Object.keys(await months(b)), ['2026-11-25']);
  await ok('PUT', `/loans/${l}`, { startDate: '2026-10-10' });
  assert.deepEqual(await months(b), { '2026-11-10': [1000, 0], '2026-12-10': [1000, 0] });
  assert.ok(!JSON.stringify((await ok('GET', '/history')).rows).includes('droppedMonths'));
});

test('the next month to pay is the first gap; the note follows the money', async () => {
  const { b } = await loan({ startDate: '2026-10-10' });
  await lend(b, 2000); const jan = (await lend(b, 1000)).payment; await lend(b, 1000);
  await ok('DELETE', `/payments/${jan.id}`);
  const [l] = (await ok('GET', `/borrowers/${b}`)).loans;
  assert.deepEqual([l.upcomingDueDate, ...l.upcoming.map((u) => u.dueDate)], ['2027-01-10', '2027-01-10', '2027-03-10', '2027-04-10']);
  const two = await loan({ startDate: '2026-10-10' });
  const [, dec] = (await ok('GET', `/borrowers/${two.b}`)).loans[0].interestRecords;
  await ok('PUT', `/interest-records/${dec.id}/clear`);
  const p = await prisma.payment.findFirst({ orderBy: { id: 'desc' } });
  assert.equal(p.notes, 'For: Dec 2026');
  await ok('PUT', `/payments/${p.id}`, { amount: 900, notes: p.notes });
  assert.equal((await prisma.payment.findUnique({ where: { id: p.id } })).notes, 'For: Nov 2026 (part)');
});

test('the reminder before a due date knows a month paid before its due day was moved', async () => {
  process.env.JOB_SECRET = 'k'; process.env.SMS_SERVICE_ACCOUNT_JSON = '{}'; process.env.SMS_DEVICE_TOKEN = 'd'; process.env.SMS_SECRET = 's';
  const push = require('../src/lib/smsPush'); const real = push.sendSms; let sent = []; push.sendSms = async (m) => { sent.push(m.id); };
  const job = async (day) => { at(day); sent = []; assert.equal((await fetch(`${srv.url}/api/jobs/rent-reminders`, { method: 'POST', headers: { 'X-Job-Key': 'k' } })).status, 200); return sent; };
  try {
    await ok('PUT', '/me/preferences', { smsReminders: true, remindBeforeDays: 3 });
    at('2026-12-05'); const { g } = await rent({ startDate: '2026-12-01', amount: 10000 });
    await pay(g, 10000, '2026-12-05'); await ok('PUT', `/agreements/${g}/billing`, { dueDay: 10 });
    assert.deepEqual(await job('2026-12-07'), []);
    const { b } = await loan({ startDate: '2026-11-05' }); await ok('PUT', `/borrowers/${b}`, { phone: '9000012345' });
    await ok('POST', '/loans', { borrowerId: b, principal: 100, monthlyInterest: 700, startDate: '2026-11-20' });
    assert.deepEqual([...await job('2027-01-02'), ...await job('2027-01-17')].filter((x) => x.startsWith('interest')), [`interest-${b}-2027-01-05-before`, `interest-${b}-2027-01-20-before`]);
  } finally { push.sendSms = real; }
});

test('two devices: a borrower being deleted never takes a new loan along; archived places take nobody', async () => {
  for (let i = 0; i < 15; i++) {
    const b = (await ok('POST', '/borrowers', { name: 'T', phone: '1' })).id;
    const [add, del] = await Promise.all([call('POST', '/loans', { borrowerId: b, principal: 1, monthlyInterest: 1, startDate: '2026-12-01' }),
      new Promise((r) => setTimeout(r, i)).then(() => call('DELETE', `/borrowers/${b}`))]);
    assert.ok([[201, 409], [404, 200], [409, 200]].some(([x, y]) => add.status === x && del.status === y), `${add.status} ${del.status}`);
  }
  const { c, u } = await rent();
  await ok('POST', `/agreements/${(await prisma.agreement.findFirst()).id}/move-out`, { endDate: '2026-12-18' });
  await prisma.category.update({ where: { id: c }, data: { archived: true } });
  assert.equal((await call('POST', '/agreements', { unitId: u, amount: 1, newPayer: { name: 'N', phone: '2' }, startDate: '2026-12-18', dueDay: 1, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' })).status, 400);
});

test('cancelling a move-in that starts on the last day of a month charges nothing', async () => {
  for (const firstMonthRule of ['FULL', 'PRORATED']) {
    const { g } = await rent({ startDate: '2026-12-31', amount: 3100, firstMonthRule, advance: 5000 });
    const body = { endDate: '2026-12-31', cancel: true };
    const out = await ok('POST', `/agreements/${g}/move-out`, body);
    assert.deepEqual(await dues(g), {}, JSON.stringify(out));
    const a = await ok('GET', `/agreements/${g}`);
    assert.deepEqual([a.balances.unpaidPaise, a.payments.length], [0, 0]);
    assert.ok(!a.advances.some((e) => e.type === 'APPLIED'));
  }
});

test('a previous balance entered by mistake and removed leaves the months as they were', async () => {
  const { g } = await rent({ amount: 1000 });
  await pay(g, 2000, '2026-12-05'); await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-11', amount: 1500 });
  const before = await dues(g);
  assert.deepEqual(before, { '2026-11': [1000, 1000], '2026-12': [1000, 1000] });
  await ok('PUT', `/agreements/${g}/previous-balance`, { amount: 3000 });
  await ok('PUT', `/agreements/${g}/previous-balance`, { amount: 0 });
  assert.deepEqual(await dues(g), before);
});

test('a restored rent payment: old price and due date back, but not over a month paid since', async () => {
  const { g } = await rent({ startDate: '2026-12-01', amount: 1000 });
  const { payment } = await pay(g, 1000, '2026-12-05');
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-12', amount: 1200 }); await ok('PUT', `/agreements/${g}/billing`, { dueDay: 28 });
  await ok('DELETE', `/recurring-payments/${payment.id}`); await restoreLast('RecurringPayment');
  at('2026-12-29');
  assert.deepEqual(await dues(g), { '2026-12': [1000, 1000] });
  at('2026-12-18');
  const b = await rent({ amount: 1000 });
  const first = await pay(b.g, 2000, '2026-12-05');
  await ok('DELETE', `/recurring-payments/${first.payment.id}`);
  await ok('POST', `/agreements/${b.g}/rates`, { effectiveFrom: '2026-12', amount: 1200 }); await pay(b.g, 2200, '2026-12-10');
  await restoreLast('RecurringPayment');
  const d = await dues(b.g);
  assert.deepEqual([d['2026-11'], d['2026-12']], [[1000, 1000], [1200, 1200]]);
});

test('without a top level a second tab adds to the same hidden group', async () => {
  const c = await ok('POST', '/categories', { name: 'Parking', unitLabel: 'Pass', payerLabel: 'Regular' });
  const [x, y] = [await ok('POST', `/categories/${c.id}/places`, { name: 'Parking' }), await ok('POST', `/categories/${c.id}/places`, { name: 'Parking' })];
  assert.equal(x.id, y.id);
});

test('unpaid months of a loan closed the old way are owed nowhere', async () => {
  const { l } = await loan({ startDate: '2026-09-10', monthlyInterest: 500 });
  await ok('GET', '/analytics/monthly?year=2026&month=12');
  const rows = await prisma.interestRecord.findMany({ where: { loanId: l }, orderBy: { dueDate: 'asc' } });
  await prisma.interestRecord.update({ where: { id: rows[1].id }, data: { paidAmount: 200, status: 'PARTIALLY_PAID' } });
  await prisma.loan.update({ where: { id: l }, data: { status: 'CLOSED' } });
  const m = await ok('GET', '/analytics/monthly?year=2026&month=12');
  assert.deepEqual([m.selectedMonthSummary.totalPending, m.selectedMonthSummary.totalRecords, m.borrowerBreakdown.length], [0, 0, 0]);
  assert.deepEqual(m.monthlyTrend.slice(-3).map((t) => [t.totalExpected, t.totalCollected, t.totalPending]), [[0, 0, 0], [200, 200, 0], [0, 0, 0]]);
  assert.ok(!JSON.stringify(await ok('GET', '/calendar?from=2026-12-01&to=2026-12-31')).includes('Asha'));
  assert.ok(JSON.stringify(await ok('GET', '/calendar?from=2026-11-01&to=2026-11-30')).includes('Asha'));
});

test('export all: the rent a tenant left at, and both notes when the word for them is "Agreement"', async () => {
  const { g } = await rent({ startDate: '2026-08-01', amount: 7000, notes: 'agreement note' }, { payerLabel: 'Agreement' });
  const payer = await prisma.payer.findFirst(); await prisma.payer.update({ where: { id: payer.id }, data: { notes: 'PAYER NOTE' } });
  at('2026-10-20');
  await ok('POST', `/agreements/${g}/rates`, { effectiveFrom: '2026-12', amount: 9000 }); await ok('POST', `/agreements/${g}/move-out`, { endDate: '2026-10-20' });
  at('2026-12-18');
  const path = require('fs').readFileSync(`${__dirname}/../src/routes/api.js`, 'utf8').match(/'(\/[^']*)'[^\n]*exportAll/)[1];
  const buf = Buffer.from(await (await fetch(`${srv.url}/api${path}`, { headers: { Authorization: `Bearer ${ta}` } })).arrayBuffer());
  const XLSX = require('xlsx'); const [row] = XLSX.utils.sheet_to_json(XLSX.read(buf).Sheets.Rent);
  assert.equal(row['Rent (₹)'], 7000);
  assert.ok(['PAYER NOTE', 'agreement note'].every((n) => Object.values(row).includes(n)), JSON.stringify(row));
});
