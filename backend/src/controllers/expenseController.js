// Money spent on a category (optionally on one of its places) or on Lending (categoryId null). Reported beside collected money, never subtracted from it.
const { NotFound, parseId, fields } = require('../lib/errors');
const { parseAmountPaise, fromPaise, toPaise } = require('../lib/money');
const { toDateOnly, toDbDate, addMonths } = require('../lib/dates');
const { requireOwned } = require('../lib/ownerDb');
const { dateParam } = require('./debtController');
const { logDelete } = require('../services/history');

const withPlace = { include: { place: { select: { name: true } } } };
const view = (e) => ({ id: e.id, amount: e.amount, date: toDateOnly(e.date), description: e.description,
  placeId: e.placeId, placeName: e.place?.name ?? null });

async function expenseData(db, body, categoryId) {
  const data = { ...fields(body, { description: 'text' }), amount: fromPaise(parseAmountPaise(body.amount)),
    date: dateParam(body.date), placeId: null };
  if (body.placeId != null && body.placeId !== '') {
    const place = await requireOwned(db, 'place', parseId(body.placeId));
    if (place.categoryId !== categoryId) throw new NotFound('Place not found');
    data.placeId = place.id;
  }
  return data;
}

async function listExpenses(db, where) {
  return (await db.expense.findMany({ where, orderBy: [{ date: 'desc' }, { id: 'desc' }], ...withPlace })).map(view);
}

// Rupees spent: all time, and in `month` ('YYYY-MM').
async function expenseTotals(db, where, month) {
  const sum = async (w) => toPaise((await db.expense.aggregate({ where: w, _sum: { amount: true } }))._sum.amount ?? 0) / 100;
  return { total: await sum(where),
    thisMonth: await sum({ ...where, date: { gte: toDbDate(`${month}-01`), lt: toDbDate(`${addMonths(month, 1)}-01`) } }) };
}

async function create(req, res, categoryId) {
  const data = await expenseData(req.db, req.body, categoryId);
  res.status(201).json(view(await req.db.expense.create({ data: { ...data, categoryId }, ...withPlace })));
}
const createExpense = async (req, res) => create(req, res, (await requireOwned(req.db, 'category', parseId(req.params.id))).id);
const createLendingExpense = (req, res) => create(req, res, null);

// Full replace: the form always sends every field.
async function updateExpense(req, res) {
  const { id, categoryId } = await requireOwned(req.db, 'expense', parseId(req.params.id));
  res.json(view(await req.db.expense.update({ where: { id }, data: await expenseData(req.db, req.body, categoryId), ...withPlace })));
}

async function deleteExpense(req, res) {
  await req.db.$transaction(async (tx) => {
    const row = await requireOwned(tx, 'expense', parseId(req.params.id));
    await logDelete(tx, 'Expense', row, { row });
    await tx.expense.delete({ where: { id: row.id } });
  });
  res.json({ deleted: true });
}

module.exports = { createExpense, createLendingExpense, updateExpense, deleteExpense, listExpenses, expenseTotals };
