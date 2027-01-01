// Agreements: move-in, billing/rate changes, extra advance, move-out settlement (spec §7).
// Writes: one transaction of requireOwned → row lock → re-read → change → syncAgreement.
const { HttpError, ValidationError, parseId, fields } = require('../lib/errors');
const { parseAmountPaise, toPaise, fromPaise } = require('../lib/money');
const { todayIST, toDateOnly, toDbDate, isValidDateStr, periodOf, addMonths, clampDay } = require('../lib/dates');
const { requireOwned } = require('../lib/ownerDb');
const { buildSchedule } = require('../services/schedule');
const { lockCategory, OPENING, scheduleInput, lockAgreement, syncAgreement, reallocate, agreementBalances } = require('../services/recurringSync');
const { suggestedCreditorId } = require('./debtController');
const { dueMessage } = require('../services/collect');
const { tenancy } = require('../services/history');
const { normalizePhone, monthLabel, dayLabel } = require('./reminderController');

const TIMINGS = ['IN_ADVANCE', 'IN_ARREARS'];
const RULES = ['PRORATED', 'FULL', 'FREE'];
const DEFAULTS = { timing: 'IN_ADVANCE', firstMonthRule: 'PRORATED', lastMonthRule: 'PRORATED' };

const oneOf = (list) => (v, k) => {
  if (!list.includes(v)) throw new ValidationError(`${k} must be one of ${list.join(', ')}`);
  return v;
};
const BILLING = {
  dueDay: (v) => {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    if (!Number.isInteger(n) || n < 1 || n > 31) throw new ValidationError('dueDay must be a whole number from 1 to 31');
    return n;
  },
  timing: oneOf(TIMINGS), firstMonthRule: oneOf(RULES), lastMonthRule: oneOf(RULES),
};
function billing(body, partial = false) {
  const out = {};
  for (const [k, check] of Object.entries(BILLING)) if (!partial || body[k] !== undefined) out[k] = check(body[k], k);
  return out;
}
function date(v, k) {
  if (!isValidDateStr(v)) throw new ValidationError(`${k} must be a valid YYYY-MM-DD date`);
  return v;
}
const money = (v) => fromPaise(parseAmountPaise(v));

async function detail(tx, id) {
  const a = await tx.agreement.findUnique({ where: { id }, include: {
    unit: { include: { place: { include: { category: true } } } }, payer: true,
    rateChanges: { orderBy: { effectiveFrom: 'asc' } }, dues: { orderBy: { period: 'asc' } },
    payments: { orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
      include: { allocations: true, debtEntry: { include: { creditor: { select: { id: true, name: true } } } } } },
    advances: { orderBy: { id: 'asc' } } } });
  const pastAgreements = await tx.agreement.findMany({ where: { unitId: a.unitId, id: { not: id } },
    orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    select: { id: true, payer: { select: { id: true, name: true } }, startDate: true, endDate: true, status: true } });
  return { ...a, balances: await agreementBalances(tx, id), pastAgreements, upcoming: upcomingDues(a),
    suggestedCreditorId: await suggestedCreditorId(tx, a.payments[0]) };
}

// The next months not on the ledger yet, from the real schedule (so scheduled rent changes show): the first is
// offered as "Mark paid early", all of them fill the Mark-paid tape. Empty once ended or past the end date.
function upcomingDues(a, n = 3) {
  if (a.status !== 'ACTIVE') return [];
  const months = a.dues.map((d) => d.period).filter((p) => p !== OPENING);
  const last = [periodOf(todayIST()), ...months].sort().pop();
  // +5 months: an in-arrears month is due the month after it, and n of them must fit
  return buildSchedule(scheduleInput(a), clampDay(addMonths(last, n + 2), 31)).filter((x) => x.period > (months.at(-1) ?? ''))
    .slice(0, n).map((x) => ({ period: x.period, dueDate: x.dueDate, amount: x.amountPaise / 100 }));
}

// requireOwned (404), lock, then re-read so the status check sees the last committed writer.
async function lockActive(tx, id) {
  await requireOwned(tx, 'agreement', id);
  await lockAgreement(tx, id);
  const a = await tx.agreement.findUnique({ where: { id } });
  if (a.status !== 'ACTIVE') throw new HttpError(409, 'Agreement has ended');
  return a;
}

// First two dues of a would-be agreement (end two months out so the first two are never cut short).
async function previewAgreement(req, res) {
  const startDate = date(req.body.startDate, 'startDate');
  const a = { ...billing({ ...DEFAULTS, ...req.body, lastMonthRule: 'FULL' }), startDate,
    endDate: clampDay(addMonths(periodOf(startDate), 2), 31),
    rates: [{ effectiveFrom: periodOf(startDate), amountPaise: parseAmountPaise(req.body.amount) }] };
  res.json(buildSchedule(a, null).slice(0, 2).map((s) => ({ period: s.period, dueDate: s.dueDate, amount: s.amountPaise / 100 })));
}

async function createAgreement(req, res) {
  const b = req.body;
  const startDate = date(b.startDate, 'startDate');
  const settings = billing({ ...DEFAULTS, ...b });
  const amount = money(b.amount);
  const unitId = parseId(b.unitId);
  const payerId = b.payerId != null ? parseId(b.payerId) : null;
  if (payerId === null && (typeof b.newPayer !== 'object' || !b.newPayer)) throw new ValidationError('payerId or newPayer is required');
  const newPayer = payerId === null && fields(b.newPayer, { name: 'text', phone: 'text' });
  const advance = b.advanceAmount != null &&
    { amount: money(b.advanceAmount), date: toDbDate(date(b.advanceDate ?? startDate, 'advanceDate')) };
  const { notes = null } = fields(b, { notes: 'opt' });
  const previous = b.previousBalance != null && b.previousBalance !== '' && Number(b.previousBalance) !== 0 ? money(b.previousBalance) : null;

  const out = await req.db.$transaction(async (tx) => {
    await requireOwned(tx, 'unit', unitId);
    await lockCategory(tx, { unit: unitId });
    const unit = await requireOwned(tx, 'unit', unitId);
    if (unit.archived) throw new ValidationError('Unit is archived');
    const { place } = await tx.unit.findUnique({ where: { id: unitId }, select: { place: { select: { archived: true, category: { select: { archived: true } } } } } });
    if (place.archived || place.category.archived) throw new ValidationError('This place is archived. Bring it back before moving anyone in.');
    const payer = payerId !== null ? await requireOwned(tx, 'payer', payerId) : await tx.payer.create({ data: newPayer });
    // second ACTIVE agreement on the unit → partial unique index → P2002 → 409
    const a = await tx.agreement.create({ data: { unitId, payerId: payer.id, startDate: toDbDate(startDate), ...settings, notes } });
    await tx.rateChange.create({ data: { agreementId: a.id, amount, effectiveFrom: periodOf(startDate) } });
    if (advance) await tx.advanceEntry.create({ data: { agreementId: a.id, type: 'RECEIVED', ...advance } });
    if (previous) await tx.recurringDue.create({ data: { agreementId: a.id, period: OPENING, dueDate: toDbDate(startDate), amount: previous } });
    await syncAgreement(tx, a.id);
    return detail(tx, a.id);
  });
  res.status(201).json(out);
}

// Set, change or (amount 0) remove what the tenant owed before this agreement was entered. Payments are
// re-applied from scratch, so lowering it below what was already paid turns the excess into credit.
async function setPreviousBalance(req, res) {
  const id = parseId(req.params.id);
  const remove = req.body.amount === 0 || req.body.amount === '0' || req.body.amount === '';
  const amount = remove ? null : money(req.body.amount);
  res.json(await req.db.$transaction(async (tx) => {
    const a = await lockActive(tx, id);
    const existing = await tx.recurringDue.findFirst({ where: { agreementId: id, period: OPENING } });
    if (remove) { if (existing) await tx.recurringDue.delete({ where: { id: existing.id } }); }
    else if (existing) await tx.recurringDue.update({ where: { id: existing.id }, data: { amount } });
    else await tx.recurringDue.create({ data: { agreementId: id, period: OPENING, dueDate: a.startDate, amount } });
    const was = existing ? Number(existing.amount) : 0; const now = remove ? 0 : Number(amount);
    if (was !== now) await tx.changeLog.create({ data: { action: 'UPDATED', entity: 'Agreement', entityId: id, title: `Previous balance of ${await tenancy(tx, id)}`, changes: { amount: [was, now] } } });
    await syncAgreement(tx, id);
    return detail(tx, id);
  }));
}

async function getAgreement(req, res) {
  const id = parseId(req.params.id);
  res.json(await req.db.$transaction(async (tx) => {
    const a = await requireOwned(tx, 'agreement', id);
    if (a.status === 'ACTIVE') await syncAgreement(tx, id);
    const d = await detail(tx, id);
    return { ...d, whatsapp: dueMessage({ owner: req.user, name: d.payer.name, phone: d.payer.phone, unitName: d.unit.name, normalizePhone, dayLabel,
      items: d.dues.map((x) => ({ label: x.period === OPENING ? 'Previous balance' : monthLabel(x.period), paise: toPaise(x.amount) - toPaise(x.paidAmount) })) }) };
  }, { timeout: 30000 }));
}

async function updateBilling(req, res) {
  const id = parseId(req.params.id);
  res.json(await req.db.$transaction(async (tx) => {
    await lockActive(tx, id);
    await tx.agreement.update({ where: { id }, data: billing(req.body, true) });
    // never touch collected money: drop dues with nothing paid; sync regenerates them on the new settings
    await tx.recurringDue.deleteMany({ where: { agreementId: id, paidAmount: 0, period: { not: OPENING } } });
    await syncAgreement(tx, id);
    await syncAgreement(tx, id, { repriceFrom: OPENING }); // a month added in front took money from a later one: that is unpaid now too
    return detail(tx, id);
  }));
}

async function addRate(req, res) {
  const id = parseId(req.params.id);
  res.json(await req.db.$transaction(async (tx) => {
    const a = await lockActive(tx, id);
    const { effectiveFrom } = req.body;
    if (typeof effectiveFrom !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(effectiveFrom)) {
      throw new ValidationError('effectiveFrom must be YYYY-MM');
    }
    if (effectiveFrom < periodOf(toDateOnly(a.startDate))) throw new ValidationError('effectiveFrom is before the agreement start');
    const amount = money(req.body.amount);
    await tx.rateChange.upsert({ where: { agreementId_effectiveFrom: { agreementId: id, effectiveFrom } },
      create: { agreementId: id, effectiveFrom, amount }, update: { amount } });
    await syncAgreement(tx, id, { repriceFrom: effectiveFrom }); // unpaid dues from effectiveFrom follow the new rate; paid ones keep theirs
    return detail(tx, id);
  }));
}

async function addAdvance(req, res) {
  const id = parseId(req.params.id);
  const out = await req.db.$transaction(async (tx) => {
    await lockActive(tx, id);
    if (req.body.type !== 'RECEIVED') throw new ValidationError('Only RECEIVED can be added; the rest is done at move-out');
    const entry = await tx.advanceEntry.create({ data: { agreementId: id, type: 'RECEIVED', amount: money(req.body.amount),
      date: toDbDate(date(req.body.date, 'date')), notes: fields(req.body, { notes: 'opt' }).notes ?? null } });
    return { entry, balances: await agreementBalances(tx, id) };
  });
  res.status(201).json(out);
}

// End the agreement and materialize every due through the end month (a paid final due may shrink → credit).
async function endAgreement(tx, req) {
  const id = parseId(req.params.id);
  const a = await lockActive(tx, id);
  const endDate = date(req.body.endDate, 'endDate');
  if (endDate < toDateOnly(a.startDate)) throw new ValidationError('endDate is before the agreement start');
  // not moved in yet: they can only be cancelled, on the start date, with no rent
  const cancel = toDateOnly(a.startDate) > todayIST() && endDate === toDateOnly(a.startDate);
  if (endDate > todayIST() && !cancel) throw new ValidationError('endDate cannot be in the future');
  const lastMonthRule = cancel ? 'FREE' : oneOf(RULES)(req.body.lastMonthRule ?? a.lastMonthRule, 'lastMonthRule');
  await tx.agreement.update({ where: { id }, data: { endDate: toDbDate(endDate), lastMonthRule, ...(cancel && { firstMonthRule: 'FREE' }), status: 'ENDED' } });
  await syncAgreement(tx, id, { materializeAll: true });
  return { id, endDate };
}

class Rollback extends Error {} // private sentinel: aborts the preview transaction

async function moveOutPreview(req, res) {
  try {
    await req.db.$transaction(async (tx) => {
      const { id } = await endAgreement(tx, req);
      const { unpaidPaise, advanceHeldPaise, creditPaise } = await agreementBalances(tx, id);
      const r = new Rollback();
      r.result = { dues: await tx.recurringDue.findMany({ where: { agreementId: id }, orderBy: { period: 'asc' } }),
        unpaidPaise, advanceHeldPaise, creditPaise };
      throw r;
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
    res.json(e.result);
  }
}

// Settlement: apply advance to unpaid dues (ADVANCE payment), retain, refund the rest, refund credit.
async function moveOut(req, res) {
  const out = await req.db.$transaction(async (tx) => {
    const { id, endDate } = await endAgreement(tx, req);
    const { applyAdvance = false, retained = null } = req.body;
    if (typeof applyAdvance !== 'boolean') throw new ValidationError('applyAdvance must be true or false');
    if (retained !== null && typeof retained !== 'object') throw new ValidationError('retained must be {amount, notes} or null');
    const retainedPaise = retained ? parseAmountPaise(retained.amount) : 0;

    const day = toDbDate(endDate > todayIST() ? todayIST() : endDate);
    const entry = (type, paise, extra) =>
      tx.advanceEntry.create({ data: { agreementId: id, type, amount: fromPaise(paise), date: day, ...extra } });
    let b = await agreementBalances(tx, id);
    const applied = applyAdvance ? Math.min(b.advanceHeldPaise, b.unpaidPaise) : 0;
    if (applied > 0) {
      const p = await tx.recurringPayment.create({ data: { agreementId: id, amount: fromPaise(applied), paymentDate: day,
        method: 'ADVANCE', notes: 'Advance applied at move-out' } });
      await entry('APPLIED_TO_RENT', applied, { paymentId: p.id });
      await reallocate(tx, id);
      b = await agreementBalances(tx, id);
    }
    if (retainedPaise > b.advanceHeldPaise) throw new ValidationError('Retained amount is more than the advance held');
    if (retainedPaise) await entry('RETAINED', retainedPaise, { notes: fields(retained, { notes: 'opt' }).notes ?? null });
    if (b.advanceHeldPaise - retainedPaise > 0) await entry('REFUNDED', b.advanceHeldPaise - retainedPaise);
    if (b.creditPaise > 0) await entry('CREDIT_REFUNDED', b.creditPaise);
    return agreementBalances(tx, id);
  });
  res.json(out);
}

module.exports = { previewAgreement, createAgreement, getAgreement, setPreviousBalance, updateBilling, addRate, addAdvance, moveOutPreview, moveOut };
