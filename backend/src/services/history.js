// Change history. Creates and edits are collected by the owner-scoped client (lib/ownerDb.js) while a request runs
// and written once it succeeds. Deletes write their line, with a full copy of the rows, inside their own transaction.
const prisma = require('../config/db');
const { toPaise } = require('../lib/money');
const { istDate } = require('../lib/dates');

const inr = (v) => `₹${(toPaise(v) / 100).toLocaleString('en-IN')}`;
const nameOf = async (db, model, id) => (await db[model].findUnique({ where: { id }, select: { name: true } }))?.name ?? '?';
async function tenancy(db, id) {
  const a = await db.agreement.findUnique({ where: { id }, select: { payer: { select: { name: true } }, unit: { select: { name: true } } } });
  return a ? `${a.payer.name} (${a.unit.name})` : '?';
}
async function borrowerOf(db, loanId) {
  return (await db.loan.findUnique({ where: { id: loanId }, select: { borrower: { select: { name: true } } } }))?.borrower.name ?? '?';
}

// One line naming a row. Models not listed here are not part of the history (interest months, dues, allocations).
const TITLES = {
  Borrower: (db, r) => `Borrower ${r.name}`,
  Loan: async (db, r) => `Loan of ${inr(r.principal)} to ${await nameOf(db, 'borrower', r.borrowerId)}`,
  PrincipalRepayment: async (db, r) => (r.settlement ? `Loan to ${await borrowerOf(db, r.loanId)} closed`
    : `Principal of ${inr(r.amount)} returned by ${await borrowerOf(db, r.loanId)}`),
  Payment: async (db, r) => `Payment of ${inr(r.amount)} from ${await nameOf(db, 'borrower', r.borrowerId)}`,
  Category: (db, r) => `Category ${r.name}`,
  Place: (db, r) => `Group ${r.name}`,
  Unit: (db, r) => `Unit ${r.name}`,
  Payer: (db, r) => `Payer ${r.name}`,
  Agreement: async (db, r) => `Agreement of ${await tenancy(db, r.id)}`,
  RateChange: async (db, r) => `Rent of ${inr(r.amount)} from ${r.effectiveFrom} for ${await tenancy(db, r.agreementId)}`,
  RecurringPayment: async (db, r) => `Payment of ${inr(r.amount)} from ${await tenancy(db, r.agreementId)}`,
  AdvanceEntry: async (db, r) => `Advance ${r.type.toLowerCase().replace(/_/g, ' ')}: ${inr(r.amount)}, ${await tenancy(db, r.agreementId)}`,
  Creditor: (db, r) => `${r.name} (Money I owe)`,
  DebtEntry: async (db, r) => `${r.type === 'BORROWED' ? 'Borrowed' : 'Repaid'} ${inr(r.amount)}, ${await nameOf(db, 'creditor', r.creditorId)}`,
  Expense: (db, r) => `Expense of ${inr(r.amount)}: ${r.description}`,
};

const HIDDEN = new Set(['id', 'ownerId', 'createdAt', 'updatedAt', 'droppedMonths']);
const plain = (v) => (v instanceof Date ? istDate(v) : v && typeof v === 'object' && typeof v.toNumber === 'function' ? v.toNumber() : v ?? null);
function diff(before, after) {
  const out = {};
  for (const k of Object.keys(before)) {
    if (HIDDEN.has(k) || !(k in after)) continue;
    const [a, b] = [plain(before[k]), plain(after[k])];
    if (a !== b) out[k] = [a, b];
  }
  return Object.keys(out).length ? out : null;
}

// Collected while the request runs: [{ entity, before, after }], one per row however often it was written.
function collect(log, entity, before, after) {
  const same = log.find((x) => x.entity === entity && x.after.id === after.id);
  if (same) same.after = { ...same.after, ...after };
  else log.push({ entity, before, after: { ...after } });
}

async function flush(ownerId, log) {
  const data = [];
  // a repayment or a closing also edits the loan: one line, with the loan's old and new figures on it
  const repaid = log.find((x) => x.entity === 'PrincipalRepayment' && !x.before);
  const loan = repaid && log.find((x) => x.entity === 'Loan' && x.before && x.after.id === repaid.after.loanId);
  for (const x of log) {
    const { entity, before, after } = x;
    if (x === loan) continue;
    const changes = x === repaid && loan ? diff(loan.before, loan.after) : before && diff(before, after);
    if (before && !changes) continue;
    let title = await TITLES[entity](prisma, after);
    if (entity === 'Loan' && before?.closedOn && !after.closedOn) title = `Loan to ${await borrowerOf(prisma, after.id)} re-opened`;
    data.push({ ownerId, action: before ? 'UPDATED' : 'CREATED', entity, entityId: after.id, title, changes: changes ?? undefined });
  }
  if (data.length) await prisma.changeLog.createMany({ data });
}

// Express middleware for the owner routes: writes the collected changes just before a successful answer goes out.
// ponytail: the line is written after the change commits, so a crash in between loses that one line, never the money.
function recordChanges(req, res, next) {
  const { changes } = req;
  const send = res.json.bind(res);
  res.json = (body) => {
    if (!changes.length || res.statusCode >= 300) return send(body);
    flush(req.user.id, changes).catch((e) => console.error('Change history not written:', e)).finally(() => send(body));
    return res;
  };
  next();
}

const copy = (rows) => JSON.parse(JSON.stringify(rows));
// Call inside the delete's transaction, before deleting. snapshot: { row, ...related }; omit it when there is nothing to restore.
async function logDelete(tx, entity, row, snapshot) {
  await tx.changeLog.create({ data: { action: 'DELETED', entity, entityId: row.id, title: await TITLES[entity](tx, row),
    ...(snapshot && { snapshot: copy(snapshot) }) } });
}

const logEvent = (ownerId, title, action = 'ACCOUNT', changes = undefined) => prisma.changeLog.create({ data: { ownerId, action, entity: 'User', title, changes } });

module.exports = { AUDITED: new Set(Object.keys(TITLES)), collect, diff, recordChanges, logDelete, logEvent, inr, borrowerOf, tenancy };
