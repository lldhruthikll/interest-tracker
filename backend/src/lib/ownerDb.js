// Single choke point for per-owner isolation: every query on an owned model is pinned to ownerId.
// Not covered (callers must handle): $queryRaw/$executeRaw, nested writes in `data`, and relation
// includes (safe only because creates check parents with requireOwned, so links never cross owners).
const { AsyncLocalStorage } = require('node:async_hooks');
const prisma = require('../config/db');
const { NotFound } = require('./errors');
const { AUDITED, collect } = require('../services/history');

const OWNED_MODELS = ['Borrower', 'Loan', 'InterestRecord', 'Payment', 'PaymentAllocation',
  'Category', 'Place', 'Unit', 'Payer', 'Agreement', 'RateChange', 'RecurringDue', 'RecurringPayment',
  'RecurringAllocation', 'AdvanceEntry', 'Creditor', 'DebtEntry', 'Expense',
  'PrincipalRepayment', 'ChangeLog'];

const WHERE_OPS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate',
  'groupBy', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert',
]);

const NO_REASSIGN = new Set(['update', 'updateMany', 'upsert']);

const openTx = new AsyncLocalStorage(); // the transaction a query runs in
const clientKey = (model) => model[0].toLowerCase() + model.slice(1);

// changes: optional array that collects creates and edits for the change history (services/history.js).
function forOwner(ownerId, changes) {
  const db = prisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!OWNED_MODELS.includes(model)) return query(args);
          args = { ...args };
          if (NO_REASSIGN.has(operation)) {
            const d = operation === 'upsert' ? args.update : args.data;
            if (d && 'ownerId' in d) throw new Error(`ownerDb: cannot change ownerId (${model}.${operation})`);
          }
          if (WHERE_OPS.has(operation)) args.where = { ...args.where, ownerId };
          if (operation === 'upsert') args.create = { ...args.create, ownerId };
          if (operation === 'create') args.data = { ...args.data, ownerId };
          else if (operation === 'createMany' || operation === 'createManyAndReturn') {
            args.data = [].concat(args.data).map((row) => ({ ...row, ownerId }));
          } else if (!WHERE_OPS.has(operation)) {
            throw new Error(`ownerDb: unscoped operation ${model}.${operation}`); // fail closed
          }
          if (!changes || !AUDITED.has(model) || !['create', 'update', 'upsert'].includes(operation)) return query(args);
          // On the caller's own connection: with as many edits at once as there are connections, asking for a second one
          // each would leave them all waiting. A row written twice keeps its first `before` (collect).
          const before = operation === 'create' ? null : await (openTx.getStore() ?? prisma)[clientKey(model)].findUnique({ where: args.where });
          const after = await query(args);
          collect(changes, model, before, after);
          return after;
        },
      },
    },
  });
  return db.$extends({ client: { $transaction: (run, options) => db.$transaction((tx) => openTx.run(tx, () => run(tx)), { timeout: 30000, maxWait: 10000, ...options }) } });
}

// model is the client key ('borrower', 'loan', ...). Throws 404 unless the row belongs to db's owner.
async function requireOwned(db, model, id) {
  const row = await db[model].findUnique({ where: { id } });
  if (!row) throw new NotFound(`${model[0].toUpperCase()}${model.slice(1)} not found`);
  return row;
}

module.exports = { OWNED_MODELS, forOwner, requireOwned };
