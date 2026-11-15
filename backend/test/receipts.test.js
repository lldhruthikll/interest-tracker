// Payment receipt SMS: text builder, the three save paths (rent payment, lending payment, lending clear-due),
// switches, and failures that must never undo the payment. SMS sending is stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/db');
const smsPush = require('../src/lib/smsPush');
const { receiptText } = require('../src/services/receiptSms');
const { reminderText, lendingText } = require('../src/controllers/reminderController');
const { resetDb, startServer, api } = require('./helpers');

test('receiptText: cleared, part paid, still due, total', () => {
  assert.equal(receiptText({ name: 'Ravi', amountPaise: 1000000, date: '2026-11-16', unitName: 'A-1',
    cleared: [{ label: 'Oct 2026', paise: 750000, full: true }, { label: 'Nov 2026', paise: 250000, full: false }],
    due: [{ label: 'Nov 2026', paise: 500000 }, { label: 'Dec 2026', paise: 750000 }], creditPaise: 0 }),
  'Hi Ravi, received Rs 10,000 for A-1 on 16 Nov 2026.\nCleared: Oct 2026 Rs 7,500.\nPart paid: Nov 2026 Rs 2,500.\n'
  + 'Still due: Nov 2026 Rs 5,000, Dec 2026 Rs 7,500.\nTotal left: Rs 12,500.');
});

test('receiptText: overpayment and nothing left; interest wording; previous balance label', () => {
  assert.equal(receiptText({ name: 'Sita', amountPaise: 1000000, date: '2026-11-04', unitName: 'A-2',
    cleared: [{ label: 'Previous balance', paise: 250000, full: true }, { label: 'Nov 2026', paise: 500000, full: true }],
    due: [], creditPaise: 250000 }),
  'Hi Sita, received Rs 10,000 for A-2 on 4 Nov 2026.\nCleared: Previous balance Rs 2,500, Nov 2026 Rs 5,000.\n'
  + 'Rs 2,500 kept for coming months.\nNothing due now.');
  assert.equal(receiptText({ name: 'Ramesh', amountPaise: 200000, date: '2026-11-05', interest: true,
    cleared: [{ label: 'Oct 2026', paise: 200000, full: true }], due: [{ label: 'Nov 2026', paise: 200000 }], creditPaise: 0 }),
  'Hi Ramesh, received Rs 2,000 interest on 5 Nov 2026.\nCleared: Oct 2026 Rs 2,000.\nStill due: Nov 2026 Rs 2,000.\nTotal left: Rs 2,000.');
});

test('receiptText: lists at most 6 months, total still counts all; a payment that cleared nothing has no Cleared line', () => {
  const months = (n, paise) => Array.from({ length: n }, (_, i) => ({ label: `M${i + 1}`, paise, full: true }));
  const text = receiptText({ name: 'A', amountPaise: 800, date: '2026-01-31', unitName: 'U', cleared: months(8, 100),
    due: months(7, 100), creditPaise: 0 });
  assert.equal(text, 'Hi A, received Rs 8 for U on 31 Jan 2026.\n'
    + 'Cleared: M1 Rs 1, M2 Rs 1, M3 Rs 1, M4 Rs 1, M5 Rs 1, M6 Rs 1, +2 more months.\n'
    + 'Still due: M1 Rs 1, M2 Rs 1, M3 Rs 1, M4 Rs 1, M5 Rs 1, M6 Rs 1, +1 more month.\nTotal left: Rs 7.');
  assert.equal(receiptText({ name: 'A', amountPaise: 50, date: '2026-01-31', unitName: 'U', cleared: [], due: [], creditPaise: 50 }),
    'Hi A, received Rs 0.5 for U on 31 Jan 2026.\nRs 0.5 kept for coming months.\nNothing due now.');
});

test('names saved with stray spaces read cleanly in every text', () => {
  assert.match(receiptText({ name: ' Dhruthik ', amountPaise: 100, date: '2026-11-16', interest: true, cleared: [], due: [], creditPaise: 100 }),
    /^Hi Dhruthik, received/);
  assert.match(lendingText({ borrowerName: 'Dhruthik ', period: '2026-11', duePaise: 100, pendingPaise: 100 }), /^Hi Dhruthik, your/);
  assert.match(reminderText({ payerName: ' Ravi', unitName: 'A-1', categoryName: 'Rent', period: '2026-11', duePaise: 100, unpaidPaise: 100 }),
    /^Hi Ravi, your/);
});

// ---- API: the three save paths ----

let srv, ta, tb, ids, calls;
const realSend = smsPush.sendSms;
test.before(async () => { srv = await startServer(); });
test.after(async () => { smsPush.sendSms = realSend; await srv.close(); await prisma.$disconnect(); });

const as = (token) => async (method, path, body, status = 200) => {
  const r = await api(srv.url, `/api${path}`, { method, token, body });
  assert.equal(r.status, status, `${method} ${path} → ${JSON.stringify(r.body)}`);
  return r.body;
};

test.beforeEach(async () => {
  await resetDb();
  process.env.FAKE_TODAY = '2026-11-05';
  Object.assign(process.env, { SMS_DEVICE_TOKEN: 'device', SMS_SECRET: 'secret',
    SMS_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'p', client_email: 'x@p', private_key: 'k' }) });
  calls = [];
  smsPush.sendSms = async (args) => { calls.push(args); return { id: args.id }; };
  const mk = (u) => prisma.user.create({ data: { username: u, password: 'x', name: u, role: 'MEMBER', smsReminders: u === 'a' } });
  const [A, B] = [await mk('a'), await mk('b')];
  [ta, tb] = [A, B].map((u) => jwt.sign({ userId: u.id }, process.env.JWT_SECRET));
  const setup = async (token, tenants) => {
    const ok = as(token);
    const cat = await ok('POST', '/categories', { name: 'Rent', unitLabel: 'Shop', payerLabel: 'Tenant' }, 201);
    const place = await ok('POST', `/categories/${cat.id}/places`, { name: 'Rent' }, 201);
    const out = {};
    for (const [unit, name, phone] of tenants) {
      const u = await ok('POST', `/places/${place.id}/units`, { name: unit, defaultAmount: 7500 }, 201);
      out[unit] = (await ok('POST', '/agreements', { unitId: u.id, newPayer: { name, phone }, startDate: '2026-09-01', dueDay: 5,
        amount: 7500, timing: 'IN_ADVANCE', firstMonthRule: 'FULL', lastMonthRule: 'FULL' }, 201)).id;
    }
    return out;
  };
  // Sep, Oct, Nov dues of 7,500 each are billed by 5 Nov
  ids = { ...(await setup(ta, [['A-1', 'Ravi', '98400 12345'], ['A-2', 'Sita', '9811122233']])),
    ...(await setup(tb, [['B-1', 'Other', '9000000000']])) };
});

test('rent payment texts the payer what it cleared and what is left, month by month', async () => {
  const out = await as(ta)('POST', '/recurring-payments', { agreementId: ids['A-1'], amount: 10000, paymentDate: '2026-11-05', method: 'UPI' }, 201);
  assert.deepEqual(out.sms, { status: 'sent' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].to, '+919840012345');
  assert.equal(calls[0].id, `receipt-rent-${out.payment.id}`);
  assert.equal(calls[0].text, 'Hi Ravi, received Rs 10,000 for A-1 on 5 Nov 2026.\nCleared: Sep 2026 Rs 7,500.\n'
    + 'Part paid: Oct 2026 Rs 2,500.\nStill due: Oct 2026 Rs 5,000, Nov 2026 Rs 7,500.\nTotal left: Rs 12,500.');

  // overpaying: everything cleared, the rest is credit
  await as(ta)('POST', '/recurring-payments', { agreementId: ids['A-2'], amount: 25000, paymentDate: '2026-11-05', method: 'CASH' }, 201);
  assert.equal(calls[1].text, 'Hi Sita, received Rs 25,000 for A-2 on 5 Nov 2026.\n'
    + 'Cleared: Sep 2026 Rs 7,500, Oct 2026 Rs 7,500, Nov 2026 Rs 7,500.\nRs 2,500 kept for coming months.\nNothing due now.');

  // edits and deletes send nothing
  await as(ta)('PUT', `/recurring-payments/${out.payment.id}`, { amount: 9000 });
  await as(ta)('DELETE', `/recurring-payments/${out.payment.id}`);
  assert.equal(calls.length, 2);
});

test('lending payment and clear-due text the borrower; two loans due the same month show as one line', async () => {
  const ok = as(ta);
  const ramesh = await ok('POST', '/borrowers', { name: 'Ramesh', phone: '9988776655' }, 201);
  // interest due Oct 5 and Nov 5 (2,000), and Nov 5 (250) on a second loan
  await ok('POST', '/loans', { borrowerId: ramesh.id, principal: 100000, monthlyInterest: 2000, startDate: '2026-09-05' }, 201);
  await ok('POST', '/loans', { borrowerId: ramesh.id, principal: 10000, monthlyInterest: 250, startDate: '2026-10-05' }, 201);

  const out = await ok('POST', '/payments', { borrowerId: ramesh.id, amount: 3000, paymentDate: '2026-11-05' }, 201);
  assert.deepEqual(out.sms, { status: 'sent' });
  assert.equal(calls[0].id, `receipt-loan-${out.payment.id}`);
  assert.equal(calls[0].to, '+919988776655');
  assert.equal(calls[0].text, 'Hi Ramesh, received Rs 3,000 interest on 5 Nov 2026.\nCleared: Oct 2026 Rs 2,000.\n'
    + 'Part paid: Nov 2026 Rs 1,000.\nStill due: Nov 2026 Rs 1,250.\nTotal left: Rs 1,250.');

  // clear the 250 due: its payment is dated now (real clock), so check the rest of the text
  const records = (await ok('GET', `/borrowers/${ramesh.id}`)).loans.flatMap((l) => l.interestRecords);
  const small = records.find((r) => Number(r.amount) === 250);
  const cleared = await ok('PUT', `/interest-records/${small.id}/clear`);
  assert.deepEqual(cleared.sms, { status: 'sent' });
  assert.match(calls[1].id, /^receipt-loan-\d+$/);
  assert.match(calls[1].text, /^Hi Ramesh, received Rs 250 interest on \d{1,2} [A-Z][a-z]{2} \d{4}\.\n/);
  // Nov is only part paid: the other loan still owes 1,000 for it
  assert.ok(calls[1].text.endsWith('\nPart paid: Nov 2026 Rs 250.\nStill due: Nov 2026 Rs 1,000.\nTotal left: Rs 1,000.'), calls[1].text);
});

test('no text when the account or the person is switched off, or the gateway is not set up; the payment still saves', async () => {
  const out = await as(tb)('POST', '/recurring-payments', { agreementId: ids['B-1'], amount: 100, method: 'CASH' }, 201);
  assert.deepEqual(out.sms, { status: 'off' });

  const ravi = (await as(ta)('GET', `/agreements/${ids['A-1']}`)).payer;
  await as(ta)('PUT', `/payers/${ravi.id}`, { smsReminders: false });
  assert.deepEqual((await as(ta)('POST', '/recurring-payments', { agreementId: ids['A-1'], amount: 100, method: 'CASH' }, 201)).sms,
    { status: 'skipped', reason: 'SMS turned off for this person' });

  await prisma.payer.updateMany({ where: { name: 'Sita' }, data: { phone: '12' } });
  assert.deepEqual((await as(ta)('POST', '/recurring-payments', { agreementId: ids['A-2'], amount: 100, method: 'CASH' }, 201)).sms,
    { status: 'skipped', reason: 'no usable phone number' });

  delete process.env.SMS_DEVICE_TOKEN;
  await as(ta)('PUT', `/payers/${ravi.id}`, { smsReminders: true });
  assert.deepEqual((await as(ta)('POST', '/recurring-payments', { agreementId: ids['A-1'], amount: 100, method: 'CASH' }, 201)).sms,
    { status: 'skipped', reason: 'SMS gateway is not set up' });
  assert.equal(calls.length, 0);
});

test('per-category and Lending receipt switches', async () => {
  const ok = as(ta);
  const [rent] = await ok('GET', '/categories');
  const pay = async () => (await ok('POST', '/recurring-payments', { agreementId: ids['A-1'], amount: 100, method: 'CASH' }, 201)).sms;
  await ok('PUT', `/categories/${rent.id}`, { smsReceipts: false });
  assert.deepEqual(await pay(), { status: 'skipped', reason: 'receipts are off for this category' });
  await ok('PUT', `/categories/${rent.id}`, { smsReceipts: true, smsReminders: false }); // reminders off does not stop receipts
  assert.deepEqual(await pay(), { status: 'sent' });

  const ramesh = await ok('POST', '/borrowers', { name: 'Ramesh', phone: '9988776655' }, 201);
  await ok('POST', '/loans', { borrowerId: ramesh.id, principal: 100000, monthlyInterest: 2000, startDate: '2026-09-05' }, 201);
  await ok('PUT', '/me/preferences', { lendingSmsReceipts: false });
  await ok('PUT', '/me/preferences', { lendingSmsReceipts: 'no' }, 400);
  await ok('PUT', '/me/preferences', {}, 400);
  const profile = await ok('GET', '/auth/profile');
  assert.deepEqual([profile.smsReminders, profile.lendingSmsReminders, profile.lendingSmsReceipts], [true, true, false]);
  const skipped = { status: 'skipped', reason: 'receipts are off for Lending' };
  assert.deepEqual((await ok('POST', '/payments', { borrowerId: ramesh.id, amount: 500, paymentDate: '2026-11-05' }, 201)).sms, skipped);
  const [rec] = (await ok('GET', `/borrowers/${ramesh.id}`)).loans[0].interestRecords;
  assert.deepEqual((await ok('PUT', `/interest-records/${rec.id}/clear`)).sms, skipped);
  assert.equal(calls.length, 1);
});

test('a send error is reported, and the payment is kept', async () => {
  smsPush.sendSms = async () => { throw new Error('FCM send failed: 404'); };
  const out = await as(ta)('POST', '/recurring-payments', { agreementId: ids['A-1'], amount: 7500, method: 'CASH' }, 201);
  assert.deepEqual(out.sms, { status: 'failed', reason: 'FCM send failed: 404' });
  assert.equal(await prisma.recurringPayment.count({ where: { id: out.payment.id } }), 1);
});
