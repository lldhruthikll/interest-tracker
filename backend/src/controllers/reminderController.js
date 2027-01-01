// Daily due-date reminders over the SMS Push Gateway (my_proj/android_in_app). A scheduler (GitHub Actions,
// .github/workflows/rent-reminders.yml) calls POST /api/jobs/rent-reminders with X-Job-Key = JOB_SECRET.
// For owners who switched it on, texts every tenant/regular (any category) and every borrower (lending)
// whose due falls today (IST) and is not fully paid. The SMS id is fixed per month and due day ("rent-<agreementId>-2026-11-05",
// "interest-<borrowerId>-2026-11-05"), so a second run the same day is ignored by the phone.
const crypto = require('crypto');
const prisma = require('../config/db');
const { HttpError } = require('../lib/errors');
const { forOwner } = require('../lib/ownerDb');
const { todayIST, toDbDate, toDateOnly, addDays, periodOf } = require('../lib/dates');
const { toPaise } = require('../lib/money');
const { OPENING, scheduleInput, syncOwner, agreementBalances } = require('../services/recurringSync');
const { buildSchedule } = require('../services/schedule');
const { REPAYMENTS, getDueDatesForLoan, interestDuePaise, syncAllActiveLoans } = require('../services/interestService');
const smsPush = require('../lib/smsPush'); // called as smsPush.sendSms so tests can stub it

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (period) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
const inr = (paise) => `Rs ${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// Payer phones are free text. 10 digits (or 0 + 10) get the default country code; +<digits> is kept.
function normalizePhone(raw, cc = process.env.SMS_DEFAULT_COUNTRY_CODE || '91') {
  const d = String(raw || '').replace(/[\s().-]/g, '');
  if (/^\+\d{8,15}$/.test(d)) return d;
  if (/^0\d{10}$/.test(d)) return `+${cc}${d.slice(1)}`;
  if (/^\d{10}$/.test(d)) return `+${cc}${d}`;
  return null;
}

// "rent" for rent categories, "payment" for the rest (parking passes etc.).
// ponytail: judged from the category name; add a per-category word if a name misleads it.
const dueWord = (categoryName) => (/rent/i.test(categoryName) ? 'rent' : 'payment');

const dayLabel = (d) => `${Number(d.slice(8, 10))} ${monthLabel(d.slice(0, 7))}`;

// when: { kind: 'today' } | { kind: 'before' | 'after', date }
const dueWhen = (when = { kind: 'today' }) => ({ today: 'is due today.', before: `is due on ${when.date && dayLabel(when.date)}.`,
  after: `was due on ${when.date && dayLabel(when.date)} and is not paid yet.` })[when.kind];

// Spelled out so the reader can check the sum: this month, earlier unpaid, total. The last two only when
// something earlier is unpaid. totalPaise includes today's due.
function withEarlier(base, earlierLabel, duePaise, totalPaise) {
  const earlier = totalPaise - duePaise;
  return earlier > 0 ? `${base} Earlier unpaid ${earlierLabel}: ${inr(earlier)}. Total due: ${inr(totalPaise)}.` : base;
}

function reminderText({ payerName, unitName, categoryName, period, duePaise, unpaidPaise, when }) {
  const word = dueWord(categoryName);
  const base = `Hi ${payerName.trim()}, your ${monthLabel(period)} ${word} of ${inr(duePaise)} for ${unitName} ${dueWhen(when)}`;
  return withEarlier(base, word === 'rent' ? 'rent' : 'payments', duePaise, unpaidPaise);
}

function lendingText({ borrowerName, period, duePaise, pendingPaise, when }) {
  const base = `Hi ${borrowerName.trim()}, your ${monthLabel(period)} interest of ${inr(duePaise)} ${dueWhen(when)}`;
  return withEarlier(base, 'interest', duePaise, pendingPaise);
}

function smsConfig() {
  const { SMS_SERVICE_ACCOUNT_JSON, SMS_DEVICE_TOKEN, SMS_SECRET } = process.env;
  if (!SMS_SERVICE_ACCOUNT_JSON || !SMS_DEVICE_TOKEN || !SMS_SECRET) return null;
  return { serviceAccount: JSON.parse(SMS_SERVICE_ACCOUNT_JSON), deviceToken: SMS_DEVICE_TOKEN, secret: SMS_SECRET };
}

function checkJobKey(req) {
  const want = Buffer.from(process.env.JOB_SECRET || '');
  const got = Buffer.from(String(req.get('x-job-key') || ''));
  if (!want.length || want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw new HttpError(401, 'Bad job key');
}

// Unpaid dues on the ledger that fell due on when.date (rent categories and lending), each with its SMS id, phone and text.
// kind 'today', or 'after' for the follow-up some days later.
async function dueOn(tx, { lendingSmsReminders }, today, when) {
  const { date } = when;
  const tail = when.kind === 'after' ? '-after' : '';
  const out = [];
  // the previous-balance due is not a month: it counts in "earlier unpaid", never as today's due
  const dues = await tx.recurringDue.findMany({ where: { dueDate: toDbDate(date), period: { not: OPENING },
    agreement: { status: 'ACTIVE', unit: { place: { category: { smsReminders: true } } } } }, // category switch
    include: { agreement: { include: { payer: true, unit: { include: { place: { include: { category: true } } } } } } },
    orderBy: { id: 'asc' } });
  for (const d of dues) {
    const duePaise = toPaise(d.amount) - toPaise(d.paidAmount);
    if (duePaise <= 0) continue;
    const { unpaidPaise } = await agreementBalances(tx, d.agreementId);
    const { payer, unit } = d.agreement;
    if (!payer.smsReminders) { out.push({ ref: { agreementId: d.agreementId }, off: true }); continue; }
    out.push({ id: `rent-${d.agreementId}-${d.period}-${date.slice(8)}${tail}`, ref: { agreementId: d.agreementId }, phone: payer.phone,
      text: reminderText({ payerName: payer.name, unitName: unit.name, categoryName: unit.place.category.name,
        period: d.period, duePaise, unpaidPaise, when }) });
  }
  if (!lendingSmsReminders) return out; // Lending's switch
  const records = await tx.interestRecord.findMany({ where: { dueDate: toDbDate(date), loan: { status: 'ACTIVE' } },
    include: { loan: { include: { borrower: true } } }, orderBy: { id: 'asc' } });
  const list = perBorrower(records.map((r) => ({ borrower: r.loan.borrower, duePaise: toPaise(r.amount) - toPaise(r.paidAmount) })));
  for (const { borrower, duePaise } of list) {
    if (!borrower.smsReminders) { out.push({ ref: { borrowerId: borrower.id }, off: true }); continue; }
    // up to that day only: a later month is not "earlier unpaid"
    out.push({ id: `interest-${borrower.id}-${date}${tail}`, ref: { borrowerId: borrower.id }, phone: borrower.phone,
      text: lendingText({ borrowerName: borrower.name, period: periodOf(date), duePaise, pendingPaise: await borrowerOwes(tx, borrower.id, date), when }) });
  }
  return out;
}

// Loans of one person due the same day become one text. list: [{ borrower, duePaise }]
function perBorrower(list) {
  const out = new Map();
  for (const x of list.filter((l) => l.duePaise > 0)) out.set(x.borrower.id, { ...x, duePaise: x.duePaise + (out.get(x.borrower.id)?.duePaise ?? 0) });
  return [...out.values()];
}

// everything a borrower owes up to a day, across their active loans
async function borrowerOwes(tx, borrowerId, date) {
  const owed = await tx.interestRecord.findMany({ where: { dueDate: { lte: toDbDate(date) },
    loan: { status: 'ACTIVE', borrowerId } }, select: { amount: true, paidAmount: true } });
  return owed.reduce((sum, o) => sum + toPaise(o.amount) - toPaise(o.paidAmount), 0);
}

// Dues coming up on `date`. Most are not on the ledger yet, so they come from the schedules; money already on them
// (or a tenant's credit, which goes to them next) is taken off.
async function comingOn(tx, { lendingSmsReminders }, today, date) {
  const when = { kind: 'before', date };
  const out = [];
  const agreements = await tx.agreement.findMany({ where: { status: 'ACTIVE', unit: { place: { category: { smsReminders: true } } } }, orderBy: { id: 'asc' },
    include: { payer: true, rateChanges: true, unit: { include: { place: { include: { category: true } } } }, dues: true } });
  for (const a of agreements) {
    const s = buildSchedule(scheduleInput(a), date).find((x) => x.dueDate === date);
    if (!s) continue;
    const onLedger = a.dues.find((d) => d.period === s.period);
    if (onLedger && toDateOnly(onLedger.dueDate) <= today) continue; // it was due already, before the due day was moved
    const { unpaidPaise, creditPaise } = await agreementBalances(tx, a.id);
    const duePaise = onLedger ? toPaise(onLedger.amount) - toPaise(onLedger.paidAmount) : s.amountPaise - creditPaise;
    if (duePaise <= 0) continue;
    if (!a.payer.smsReminders) { out.push({ ref: { agreementId: a.id }, off: true }); continue; }
    out.push({ id: `rent-${a.id}-${s.period}-${date.slice(8)}-before`, ref: { agreementId: a.id }, phone: a.payer.phone,
      text: reminderText({ payerName: a.payer.name, unitName: a.unit.name, categoryName: a.unit.place.category.name, period: s.period,
        duePaise, unpaidPaise: unpaidPaise + duePaise, when }) });
  }
  if (!lendingSmsReminders) return out;
  const loans = await tx.loan.findMany({ where: { status: 'ACTIVE' }, orderBy: { id: 'asc' },
    include: { borrower: true, ...REPAYMENTS, interestRecords: { where: { dueDate: toDbDate(date) } } } });
  const list = perBorrower(loans.filter((l) => getDueDatesForLoan(toDateOnly(l.startDate), date).includes(date)).map((l) => {
    const [r] = l.interestRecords; // there when some of it was paid early
    return { borrower: l.borrower, duePaise: r ? toPaise(r.amount) - toPaise(r.paidAmount) : interestDuePaise(l, date) };
  }));
  for (const { borrower, duePaise } of list) {
    if (!borrower.smsReminders) { out.push({ ref: { borrowerId: borrower.id }, off: true }); continue; }
    out.push({ id: `interest-${borrower.id}-${date}-before`, ref: { borrowerId: borrower.id }, phone: borrower.phone,
      text: lendingText({ borrowerName: borrower.name, period: periodOf(date), duePaise,
        pendingPaise: await borrowerOwes(tx, borrower.id, today) + duePaise, when }) });
  }
  return out;
}

// Every reminder one owner sends today. Syncs first so today's dues exist.
async function remindersFor(owner, today) {
  return forOwner(owner.id).$transaction(async (tx) => {
    await syncAllActiveLoans(tx); // loans before agreements, as everywhere
    await syncOwner(tx);
    const { remindBeforeDays: before, remindAfterDays: after } = owner;
    return [...await dueOn(tx, owner, today, { kind: 'today', date: today }),
      ...(before ? await comingOn(tx, owner, today, addDays(today, before)) : []),
      ...(after ? await dueOn(tx, owner, today, { kind: 'after', date: addDays(today, -after) }) : [])];
  }, { timeout: 30000 });
}

// Response carries counts and agreement/borrower ids only: scheduler logs should not hold phone numbers or texts.
async function rentReminders(req, res) {
  checkJobKey(req);
  const cfg = smsConfig();
  if (!cfg) throw new HttpError(503, 'SMS gateway is not configured (SMS_SERVICE_ACCOUNT_JSON, SMS_DEVICE_TOKEN, SMS_SECRET)');
  const today = todayIST();
  const out = { date: today, sent: 0, skipped: [], failed: [] };
  const owners = await prisma.user.findMany({ where: { smsReminders: true, active: true, role: { in: ['ADMIN', 'MEMBER'] } },
    select: { id: true, lendingSmsReminders: true, remindBeforeDays: true, remindAfterDays: true }, orderBy: { id: 'asc' } });
  for (const owner of owners) {
    let list = [];
    // one account's problem must not stop the others' reminders
    try { list = await remindersFor(owner, today); } catch (e) { console.error(`Reminders of account ${owner.id}:`, e); out.failed.push({ ownerId: owner.id, reason: 'could not work out the reminders of this account' }); }
    for (const r of list) {
      if (r.off) { out.skipped.push({ ...r.ref, reason: 'reminders turned off for this person' }); continue; }
      const to = normalizePhone(r.phone);
      if (!to) { out.skipped.push({ ...r.ref, reason: 'phone number not usable' }); continue; }
      try {
        await smsPush.sendSms({ ...cfg, to, text: r.text, id: r.id, ttlSeconds: 12 * 3600 });
        out.sent += 1;
      } catch (e) {
        out.failed.push({ ...r.ref, reason: e.message.slice(0, 200) });
      }
    }
  }
  res.json(out);
}

module.exports = { rentReminders, normalizePhone, reminderText, lendingText, smsConfig, monthLabel, dayLabel, inr };
