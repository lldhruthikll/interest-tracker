// Collecting: reminders before/after the due date, WhatsApp messages, pay links, profit report, Excel expenses.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
const prisma = require('../src/config/db');
const smsPush = require('../src/lib/smsPush');
const { resetDb, startServer, api } = require('./helpers');

let srv; let token; let ids; let sent;
const realSend = smsPush.sendSms;
const call = (method, path, body) => api(srv.url, `/api${path}`, { method, token, body });
async function ok(method, path, body) {
  const r = await call(method, path, body);
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function runJob(today) {
  process.env.FAKE_TODAY = today; sent = [];
  const r = await fetch(`${srv.url}/api/jobs/rent-reminders`, { method: 'POST', headers: { 'X-Job-Key': 'job-secret' } });
  assert.equal(r.status, 200, await r.clone().text());
  return sent.map((s) => [s.id, s.text]);
}
test.before(async () => {
  Object.assign(process.env, { JOB_SECRET: 'job-secret', SMS_SERVICE_ACCOUNT_JSON: '{}', SMS_DEVICE_TOKEN: 'd', SMS_SECRET: 's' });
  smsPush.sendSms = async (m) => { sent.push(m); return { id: m.id }; };
  srv = await startServer();
});
test.after(async () => {
  smsPush.sendSms = realSend;
  for (const k of ['JOB_SECRET', 'SMS_SERVICE_ACCOUNT_JSON', 'SMS_DEVICE_TOKEN', 'SMS_SECRET', 'FAKE_TODAY']) delete process.env[k];
  await srv.close(); await prisma.$disconnect();
});
// Ravi: ₹7,500 on the 5th from Nov. Asha: ₹1,000 interest on the 5th from Nov (loan 5 Oct).
test.beforeEach(async () => {
  await resetDb(); sent = [];
  process.env.FAKE_TODAY = '2026-11-20';
  const u = await prisma.user.create({ data: { username: 'o', password: 'x', name: 'Owner', role: 'ADMIN' } });
  token = jwt.sign({ userId: u.id }, process.env.JWT_SECRET);
  const c = await ok('POST', '/categories', { name: 'Shop Rent', placeLabel: 'Building', unitLabel: 'Shop', payerLabel: 'Tenant' });
  const p = await ok('POST', `/categories/${c.id}/places`, { name: 'Main' });
  const un = await ok('POST', `/places/${p.id}/units`, { name: 'A-1', defaultAmount: 7500 });
  const a = await ok('POST', '/agreements', { unitId: un.id, amount: 7500, newPayer: { name: 'Ravi', phone: '9840012345' }, startDate: '2026-11-01', dueDay: 5, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' });
  const b = await ok('POST', '/borrowers', { name: 'Asha', phone: '9840054321' });
  const l = await ok('POST', '/loans', { borrowerId: b.id, principal: 50000, monthlyInterest: 1000, startDate: '2026-10-05' });
  ids = { owner: u.id, c: c.id, a: a.id, b: b.id, l: l.id };
});
const payAll = async () => {
  await ok('POST', '/recurring-payments', { agreementId: ids.a, amount: 7500, paymentDate: '2026-11-20', method: 'UPI' });
  await ok('POST', '/payments', { borrowerId: ids.b, amount: 1000, paymentDate: '2026-11-20' });
};

test('no extra reminders until days are set', async () => {
  await ok('PUT', '/me/preferences', { smsReminders: true });
  assert.deepEqual(await runJob('2026-12-02'), []);
  assert.deepEqual(await runJob('2026-12-08'), []);
  for (const bad of [-1, 16, 1.5, '3', null]) assert.equal((await call('PUT', '/me/preferences', { remindBeforeDays: bad })).status, 400, String(bad));
});

test('before the due date: names the day, and what is unpaid from before', async () => {
  await ok('PUT', '/me/preferences', { smsReminders: true, remindBeforeDays: 3 });
  assert.deepEqual(await runJob('2026-12-02'), [
    [`rent-${ids.a}-2026-12-05-before`, 'Hi Ravi, your Dec 2026 rent of Rs 7,500 for A-1 is due on 5 Dec 2026. Earlier unpaid rent: Rs 7,500. Total due: Rs 15,000.'],
    [`interest-${ids.b}-2026-12-05-before`, 'Hi Asha, your Dec 2026 interest of Rs 1,000 is due on 5 Dec 2026. Earlier unpaid interest: Rs 1,000. Total due: Rs 2,000.']]);
  await payAll();
  assert.deepEqual((await runJob('2026-12-02')).map((s) => s[1]), ['Hi Ravi, your Dec 2026 rent of Rs 7,500 for A-1 is due on 5 Dec 2026.', 'Hi Asha, your Dec 2026 interest of Rs 1,000 is due on 5 Dec 2026.']);
});

test('before the due date: money already held or paid ahead is taken off; fully paid ahead sends nothing', async () => {
  await ok('PUT', '/me/preferences', { smsReminders: true, remindBeforeDays: 3 });
  await payAll();
  await ok('POST', '/recurring-payments', { agreementId: ids.a, amount: 2500, paymentDate: '2026-11-20', method: 'UPI' });
  await ok('POST', '/payments', { borrowerId: ids.b, amount: 1000, paymentDate: '2026-11-20' });
  assert.deepEqual((await runJob('2026-12-02')).map((s) => s[1]), ['Hi Ravi, your Dec 2026 rent of Rs 5,000 for A-1 is due on 5 Dec 2026.']);
});

test('after the due date: only while still unpaid, once', async () => {
  await ok('PUT', '/me/preferences', { smsReminders: true, remindAfterDays: 3 });
  assert.deepEqual(await runJob('2026-11-08'), [
    [`rent-${ids.a}-2026-11-05-after`, 'Hi Ravi, your Nov 2026 rent of Rs 7,500 for A-1 was due on 5 Nov 2026 and is not paid yet.'],
    [`interest-${ids.b}-2026-11-05-after`, 'Hi Asha, your Nov 2026 interest of Rs 1,000 was due on 5 Nov 2026 and is not paid yet.']]);
  assert.deepEqual(await runJob('2026-11-09'), []);
  process.env.FAKE_TODAY = '2026-11-20'; await payAll();
  assert.deepEqual(await runJob('2026-11-08'), []);
});

test('a principal repayment shows in the reminder before the due date', async () => {
  await payAll();
  await ok('POST', `/loans/${ids.l}/repayments`, { amount: 20000, date: '2026-11-15' });
  await ok('PUT', '/me/preferences', { smsReminders: true, remindBeforeDays: 3, });
  // 1000*10/30 + 600*20/30 = 733.33
  assert.match((await runJob('2026-12-02')).at(-1)[1], /interest of Rs 733 is due/);
});

test('WhatsApp: message with each unpaid month, and a pay link once a UPI ID is set', async () => {
  let a = await ok('GET', `/agreements/${ids.a}`);
  assert.deepEqual(a.whatsapp, { phone: '919840012345', text: 'Hi Ravi, ₹7,500 is due for A-1 as of 20 Nov 2026: Nov 2026 ₹7,500.', payPath: null });
  for (const bad of ['nope', 'a b@upi', '@upi', 'x@', 5]) assert.equal((await call('PUT', '/me/preferences', { upiId: bad })).status, 400, String(bad));
  await ok('PUT', '/me/preferences', { upiId: ' owner.name-1@okbank ', upiName: 'Owner Name' });
  a = await ok('GET', `/agreements/${ids.a}`);
  const get = (p) => fetch(`${srv.url}/api${p}`);
  const r = await get(a.whatsapp.payPath);
  assert.deepEqual([r.status, await r.json()], [200, { name: 'Owner Name', upiId: 'owner.name-1@okbank', amount: 7500 }]);
  // no login needed, but the amount and the owner can't be changed
  const [, , code] = a.whatsapp.payPath.split('/');
  const [o, paise, sig] = code.split('-');
  for (const bad of [`${o}-${Number(paise) + 100}-${sig}`, `${Number(o) + 1}-${paise}-${sig}`, `${o}-${paise}-`, `${o}-${paise}-${'0'.repeat(sig.length)}`, 'x']) assert.equal((await get(`/pay/${bad}`)).status, 404, bad);
  const b = await ok('GET', `/borrowers/${ids.b}`);
  assert.equal(b.whatsapp.text, 'Hi Asha, ₹1,000 interest is due as of 20 Nov 2026: Nov 2026 ₹1,000.');
  const ov = await ok('GET', '/overview');
  assert.deepEqual(ov.overdueList.map((x) => x.whatsapp?.text), [b.whatsapp.text, a.whatsapp.text].sort((x, y) => ov.overdueList.findIndex((i) => i.whatsapp?.text === x) - ov.overdueList.findIndex((i) => i.whatsapp?.text === y)));
  await ok('PUT', '/me/preferences', { upiId: '' });
  assert.equal((await get(a.whatsapp.payPath)).status, 404); // removed: old links stop working
  await payAll();
  assert.equal((await ok('GET', `/agreements/${ids.a}`)).whatsapp, null);
});

test('profit: collected + advance kept − expenses − principal written off, by month and ledger', async () => {
  await payAll();
  await ok('POST', `/categories/${ids.c}/expenses`, { amount: 500, date: '2026-10-02', description: 'Paint' });
  await ok('POST', '/lending/expenses', { amount: 100, date: '2026-11-02', description: 'Paper' });
  await ok('POST', `/agreements/${ids.a}/advance`, { type: 'RECEIVED', amount: 3000, date: '2026-11-02' });
  await ok('POST', `/agreements/${ids.a}/move-out`, { endDate: '2026-11-20', lastMonthRule: 'FULL', retained: { amount: 1000 } });
  await ok('POST', `/loans/${ids.l}/settle`, { date: '2026-11-20', principalReturned: 48000, interestReceived: 0 });
  const r = await ok('GET', '/reports/profit?year=2026');
  const row = (key, m) => r.ledgers.find((l) => l.key === key).months[m - 1];
  assert.deepEqual(row(`category:${ids.c}`, 10), { collected: 0, advanceKept: 0, expenses: 500, writtenOff: 0, profit: -500 });
  assert.deepEqual(row(`category:${ids.c}`, 11), { collected: 7500, advanceKept: 1000, expenses: 0, writtenOff: 0, profit: 8500 });
  assert.deepEqual(row('lending', 11), { collected: 1000, advanceKept: 0, expenses: 100, writtenOff: 2000, profit: -1100 });
  assert.deepEqual(r.total, { collected: 8500, advanceKept: 1000, expenses: 600, writtenOff: 2000, profit: 6900 });
  assert.equal(r.months[10].profit, 7400);
  assert.equal(r.total.collected, (await ok('GET', '/overview')).collectedTotal);
  assert.equal((await ok('GET', '/reports/profit?year=2025')).total.profit, 0);
  assert.equal((await call('GET', '/reports/profit?year=26')).status, 400);
  await prisma.category.update({ where: { id: ids.c }, data: { archived: true } });
  assert.equal((await ok('GET', '/reports/profit?year=2026')).total.profit, 6900, 'archived history still counts');
});

test('Excel exports list expenses and what was returned', async () => {
  await ok('POST', `/categories/${ids.c}/expenses`, { amount: 500, date: '2026-11-02', description: 'Paint' });
  await ok('POST', '/lending/expenses', { amount: 100, date: '2026-11-02', description: 'Paper' });
  await ok('POST', `/loans/${ids.l}/repayments`, { amount: 20000, date: '2026-11-15' });
  const book = async (p) => XLSX.read(Buffer.from(await (await fetch(`${srv.url}/api${p}`, { headers: { Authorization: `Bearer ${token}` } })).arrayBuffer()));
  const rows = (b, s) => XLSX.utils.sheet_to_json(b.Sheets[s]);
  assert.deepEqual(rows(await book(`/categories/${ids.c}/export`), 'Expenses'), [{ Date: '2026-11-02', 'Spent On': 'Paint', 'Amount (₹)': 500 }]);
  const lending = await book('/reports/excel');
  assert.deepEqual(rows(lending, 'Expenses').map((r) => r['Amount (₹)']), [100]);
  assert.deepEqual(rows(lending, 'Principal Returned').map((r) => [r['Borrower Name'], r.Date, r['Amount (₹)']]), [['Asha', '2026-11-15', 20000]]);
  const [loan] = rows(lending, 'Loans Summary');
  assert.deepEqual([loan['Principal Amount (₹)'], loan['Principal Returned (₹)'], loan['Principal Left (₹)']], [50000, 20000, 30000]);
  assert.deepEqual(rows(await book('/reports/all'), 'Expenses').map((r) => [r.Ledger, r['Amount (₹)']]), [['Lending', 100], ['Shop Rent', 500]]);
});
