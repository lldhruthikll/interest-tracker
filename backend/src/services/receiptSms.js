// Payment receipt SMS: after a payment is saved, text the payer which months it cleared and what is still due,
// month by month. Sent after the payment's transaction commits, so a failed text never undoes a payment.
// Switches: account master switch, the category's (or Lending's) receipt switch, the person's tick box. Fixed id per payment.
const prisma = require('../config/db');
const smsPush = require('../lib/smsPush'); // called as smsPush.sendSms so tests can stub it
const { toPaise } = require('../lib/money');
const { todayIST, istDate, toDateOnly, toDbDate } = require('../lib/dates');
const { OPENING, agreementBalances } = require('./recurringSync');
const { normalizePhone, smsConfig, monthLabel, inr } = require('../controllers/reminderController');

const CAP = 6; // months listed per line; the total still counts all of them

function list(items) {
  const shown = items.slice(0, CAP).map((i) => `${i.label} ${inr(i.paise)}`);
  const more = items.length - CAP;
  if (more > 0) shown.push(`+${more} more month${more === 1 ? '' : 's'}`);
  return shown.join(', ');
}

// cleared: [{ label, paise, full }] (this payment's share per month); due: [{ label, paise }] (still unpaid, oldest first)
function receiptText({ name, amountPaise, date, unitName, interest, cleared, due, creditPaise }) {
  const day = `${Number(date.slice(8, 10))} ${monthLabel(date.slice(0, 7))}`;
  const lines = [`Hi ${name.trim()}, received ${inr(amountPaise)}${interest ? ' interest' : ''}${unitName ? ` for ${unitName}` : ''} on ${day}.`];
  const full = cleared.filter((c) => c.full);
  const part = cleared.filter((c) => !c.full);
  if (full.length) lines.push(`Cleared: ${list(full)}.`);
  if (part.length) lines.push(`Part paid: ${list(part)}.`);
  if (due.length) lines.push(`Still due: ${list(due)}.`);
  if (creditPaise > 0) lines.push(`${inr(creditPaise)} kept for coming months.`);
  const left = due.reduce((s, d) => s + d.paise, 0);
  lines.push(left > 0 ? `Total left: ${inr(left)}.` : 'Nothing due now.');
  return lines.join('\n');
}

const unpaid = (r) => toPaise(r.amount) - toPaise(r.paidAmount);

// Groups by month (two loans due the same month → one line). A month counts as cleared only when
// nothing of it is left unpaid, across every record of that month we know of.
function byMonth(allocs, open, keyOf, labelOf) {
  const records = new Map([...allocs.map((a) => a.rec), ...open].map((r) => [r.id, r]));
  const left = new Map();
  for (const r of records.values()) left.set(keyOf(r), (left.get(keyOf(r)) || 0) + unpaid(r));
  const group = (items) => {
    const m = new Map();
    for (const { key, paise } of items) m.set(key, (m.get(key) || 0) + paise);
    return [...m].map(([key, paise]) => ({ key, label: labelOf(key), paise }));
  };
  return {
    cleared: group(allocs.map((a) => ({ key: keyOf(a.rec), paise: toPaise(a.amount) }))).map((c) => ({ ...c, full: left.get(c.key) <= 0 })),
    due: group(open.map((r) => ({ key: keyOf(r), paise: unpaid(r) }))),
  };
}

async function rentReceipt(db, paymentId) {
  const p = await db.recurringPayment.findUniqueOrThrow({ where: { id: paymentId },
    include: { allocations: { include: { due: true } },
      agreement: { include: { payer: true, unit: { include: { place: { include: { category: true } } } } } } } });
  const allocs = p.allocations.map((a) => ({ rec: a.due, amount: a.amount })).sort((a, b) => a.rec.period.localeCompare(b.rec.period));
  const open = (await db.recurringDue.findMany({ where: { agreementId: p.agreementId }, orderBy: { period: 'asc' } })).filter((d) => unpaid(d) > 0);
  const { cleared, due } = byMonth(allocs, open, (d) => d.period, (k) => (k === OPENING ? 'Previous balance' : monthLabel(k)));
  const { creditPaise } = await agreementBalances(db, p.agreementId);
  const { payer, unit } = p.agreement;
  return { off: !unit.place.category.smsReceipts && 'receipts are off for this category', person: payer,
    text: receiptText({ name: payer.name, amountPaise: toPaise(p.amount), date: toDateOnly(p.paymentDate),
    unitName: unit.name, cleared, due, creditPaise }) };
}

async function loanReceipt(db, paymentId) {
  const p = await db.payment.findUniqueOrThrow({ where: { id: paymentId },
    include: { borrower: true, allocations: { include: { interestRecord: true } } } });
  const month = (r) => toDateOnly(r.dueDate).slice(0, 7);
  const allocs = p.allocations.map((a) => ({ rec: a.interestRecord, amount: a.amount }))
    .sort((a, b) => a.rec.dueDate - b.rec.dueDate || a.rec.id - b.rec.id);
  // what the borrower owes up to today, across their active loans (as in the due-date reminder)
  const open = (await db.interestRecord.findMany({ where: { dueDate: { lte: toDbDate(todayIST()) },
    loan: { status: 'ACTIVE', borrowerId: p.borrowerId } }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] })).filter((r) => unpaid(r) > 0);
  const { cleared, due } = byMonth(allocs, open, month, monthLabel);
  const creditPaise = toPaise(p.amount) - allocs.reduce((s, a) => s + toPaise(a.amount), 0);
  return { person: p.borrower, text: receiptText({ name: p.borrower.name, amountPaise: toPaise(p.amount), date: istDate(p.paymentDate),
    interest: true, cleared, due, creditPaise }) };
}

/** kind: 'rent' (RecurringPayment id) or 'loan' (Payment id). Never throws.
 *  Returns { status: 'sent' | 'off' | 'skipped' | 'failed', reason? } for the screen. */
async function sendReceipt(req, kind, paymentId) {
  const skipped = (reason) => ({ status: 'skipped', reason });
  try {
    const owner = await prisma.user.findUnique({ where: { id: req.user.id }, select: { smsReminders: true, lendingSmsReceipts: true } });
    if (!owner?.smsReminders) return { status: 'off' }; // owner doesn't use SMS: the screen says nothing
    const cfg = smsConfig();
    if (!cfg) return skipped('SMS gateway is not set up');
    if (kind === 'loan' && !owner.lendingSmsReceipts) return skipped('receipts are off for Lending');
    const { off, person, text } = await (kind === 'rent' ? rentReceipt : loanReceipt)(req.db, paymentId);
    if (off) return skipped(off);
    if (!person.smsReminders) return skipped('SMS turned off for this person');
    const to = normalizePhone(person.phone);
    if (!to) return skipped('no usable phone number');
    await smsPush.sendSms({ ...cfg, to, text, id: `receipt-${kind}-${paymentId}`, ttlSeconds: 12 * 3600 });
    return { status: 'sent' };
  } catch (e) {
    return { status: 'failed', reason: String(e.message).slice(0, 200) };
  }
}

module.exports = { receiptText, sendReceipt };
