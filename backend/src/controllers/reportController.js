const XLSX = require('xlsx');
const { syncAllActiveLoans, REPAYMENTS } = require('../services/interestService');
const { listExpenses } = require('./expenseController');
const { toPaise } = require('../lib/money');
const { todayIST, istDate, toDateOnly, toDbDate } = require('../lib/dates');
const { parseId } = require('../lib/errors');
const { requireOwned } = require('../lib/ownerDb');
const { syncCategory, currentRate } = require('../services/recurringSync');

// Lent, came back, still out. A loan closed before settlements were recorded shows no returned amount.
function principalColumns(l, lentHeader) {
  const back = l.repayments.reduce((s, r) => s + toPaise(r.amount), 0);
  const off = l.repayments.reduce((s, r) => s + toPaise(r.writtenOff), 0);
  return { [lentHeader]: (toPaise(l.principal) + back + off) / 100,
    'Principal Returned (₹)': l.status === 'CLOSED' && !l.closedOn ? '' : back / 100,
    ...(off && { 'Principal Written Off (₹)': off / 100 }),
    'Principal Left (₹)': l.status === 'ACTIVE' ? Number(l.principal) : 0 };
}

const expenseRows = (expenses) => expenses.map((e) => ({ Date: e.date, 'Spent On': e.description, ...(e.placeName && { For: e.placeName }), 'Amount (₹)': Number(e.amount) }));

async function exportExcelReport(req, res) {
  await syncAllActiveLoans(req.db);

  // 1. Pending Interest Data
  const pendingRecords = await req.db.interestRecord.findMany({
    where: {
      status: { in: ['PENDING', 'PARTIALLY_PAID'] },
      dueDate: { lte: toDbDate(todayIST()) }, // a month part-paid ahead is not owed yet
      loan: { status: 'ACTIVE' },
    },
    include: {
      loan: {
        include: {
          borrower: true,
        },
      },
    },
    orderBy: { dueDate: 'asc' },
  });

  const pendingData = pendingRecords.map((r) => ({
    'Borrower Name': r.loan.borrower.name,
    'Phone': r.loan.borrower.phone,
    'Loan Principal (₹)': Number(r.loan.principal),
    'Monthly Interest (₹)': Number(r.loan.monthlyInterest),
    'Period': r.periodName,
    'Due Date': toDateOnly(r.dueDate),
    'Expected Amount (₹)': Number(r.amount),
    'Paid Amount (₹)': Number(r.paidAmount),
    'Pending Amount (₹)': (toPaise(r.amount) - toPaise(r.paidAmount)) / 100,
    'Status': r.status,
  }));

  // 2. Loans Summary Data
  const loans = await req.db.loan.findMany({
    include: {
      borrower: true,
      interestRecords: true,
      ...REPAYMENTS,
    },
    orderBy: { createdAt: 'desc' },
  });

  const loansData = loans.map((l) => {
    const totalPending = l.interestRecords.filter((r) => l.status === 'ACTIVE' && toDateOnly(r.dueDate) <= todayIST()).reduce(
      (sum, r) => sum + toPaise(r.amount) - toPaise(r.paidAmount),
      0
    ) / 100;
    return {
      'Borrower Name': l.borrower.name,
      'Phone': l.borrower.phone,
      ...principalColumns(l, 'Principal Amount (₹)'),
      'Monthly Interest (₹)': Number(l.monthlyInterest),
      'Start Date': toDateOnly(l.startDate),
      'Due Day of Month': l.dueDay,
      'Status': l.status,
      'Total Pending Interest (₹)': totalPending,
    };
  });

  // 3. Payment History Data
  const payments = await req.db.payment.findMany({
    include: {
      borrower: true,
      allocations: {
        include: {
          interestRecord: true,
        },
      },
    },
    orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
  });

  const paymentData = payments.map((p) => {
    const periods = p.allocations
      .map((a) => `${a.interestRecord.periodName} (₹${a.amount})`)
      .join(', ');
    return {
      'Payment ID': p.id,
      'Date': istDate(p.paymentDate),
      'Borrower Name': p.borrower.name,
      'Phone': p.borrower.phone,
      'Total Amount Paid (₹)': Number(p.amount),
      'Allocated To Periods': periods || 'Unallocated / General',
      'Notes': p.notes || '',
    };
  });

  // Create Excel Workbook
  const workbook = XLSX.utils.book_new();

  const pendingSheet = XLSX.utils.json_to_sheet(pendingData);
  XLSX.utils.book_append_sheet(workbook, pendingSheet, 'Pending Interest');

  const loansSheet = XLSX.utils.json_to_sheet(loansData);
  XLSX.utils.book_append_sheet(workbook, loansSheet, 'Loans Summary');

  const paymentsSheet = XLSX.utils.json_to_sheet(paymentData);
  XLSX.utils.book_append_sheet(workbook, paymentsSheet, 'Payment History');

  const returned = loans.flatMap((l) => l.repayments.map((r) => ({ 'Borrower Name': l.borrower.name, Date: toDateOnly(r.date),
    'Amount (₹)': Number(r.amount), 'Written Off (₹)': Number(r.writtenOff), Type: r.settlement ? 'Loan closed' : 'Part repayment', Notes: r.notes || '' })));
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(returned), 'Principal Returned');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(expenseRows(await listExpenses(req.db, { categoryId: null }))), 'Expenses');

  // Buffer output
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename=Interest_Collection_Report_${todayIST()}.xlsx`
  );

  return res.send(buffer);
}

// Column heads from the category's own words, made unique: two equal words would share one column and lose data.
const FIXED = ['Phone', 'Rent (₹)', 'Start Date', 'End Date', 'Status', 'Agreement Notes', 'Period', 'Due Date', 'Amount', 'Paid', 'Date', 'Method', 'Notes', 'Type'];
function heads(c) {
  const used = new Set(FIXED.map((x) => x.toLowerCase()));
  const one = (label, kind) => { let h = label; if (used.has(h.toLowerCase())) h = `${label} (${kind})`; used.add(h.toLowerCase()); return h; };
  return { place: c.placeLabel && one(c.placeLabel, 'group'), unit: one(c.unitLabel, 'unit'), payer: one(c.payerLabel, 'person'), payerNotes: one(`${c.payerLabel} Notes`, 'person'), unitNotes: one(`${c.unitLabel} Notes`, 'unit') };
}

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// One category's dues, payments and advances (all agreements, incl. ended).
async function exportCategory(req, res) {
  const id = parseId(req.params.id);
  const { category, agreements } = await req.db.$transaction(async (tx) => {
    const category = await requireOwned(tx, 'category', id);
    await syncCategory(tx, id);
    const agreements = await tx.agreement.findMany({ where: { unit: { place: { categoryId: id } } }, orderBy: { id: 'asc' },
      include: { unit: { include: { place: true } }, payer: true, dues: { orderBy: { period: 'asc' } },
        payments: { orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }] }, advances: { orderBy: { id: 'asc' } } } });
    return { category, agreements };
  }, { timeout: 30000 });

  const h = heads(category);
  const who = (a) => ({ ...(h.place && { [h.place]: a.unit.place.name }), [h.unit]: a.unit.name, [h.payer]: a.payer.name });
  const rows = (f) => agreements.flatMap((a) => f(a).map((r) => ({ ...who(a), ...r })));
  const sheets = {
    Dues: rows((a) => a.dues.map((d) => ({ Period: d.period === '0000-00' ? 'Previous balance' : d.period, 'Due Date': toDateOnly(d.dueDate), Amount: Number(d.amount),
      Paid: Number(d.paidAmount), Status: d.status }))),
    Payments: rows((a) => a.payments.map((p) => ({ Date: toDateOnly(p.paymentDate), Amount: Number(p.amount), Method: p.method, Notes: p.notes || '' }))),
    Advances: rows((a) => a.advances.map((e) => ({ Date: toDateOnly(e.date), Type: e.type, Amount: Number(e.amount), Notes: e.notes || '' }))),
    Expenses: expenseRows(await listExpenses(req.db, { categoryId: id })),
  };
  const wb = XLSX.utils.book_new();
  for (const [name, data] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), name);
  res.setHeader('Content-Type', XLSX_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename=Category_${id}_${todayIST()}.xlsx`);
  res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

// Everyone in one workbook: a Lending sheet (one row per loan), then one sheet per category (one row per agreement).
async function exportAll(req, res) {
  const [loans, categories] = await Promise.all([
    req.db.loan.findMany({ include: { borrower: true, ...REPAYMENTS }, orderBy: [{ borrowerId: 'asc' }, { id: 'asc' }] }),
    req.db.category.findMany({ orderBy: { id: 'asc' }, include: { places: { orderBy: { id: 'asc' }, include: { units: { orderBy: { id: 'asc' },
      include: { agreements: { orderBy: { id: 'asc' }, include: { payer: true, rateChanges: true } } } } } } } }),
  ]);
  const wb = XLSX.utils.book_new();
  const used = new Set(['history']); // Excel keeps that name for itself
  const add = (name, rows) => {
    // Excel: max 31 chars, no []:*?/\, no ' at either end, unique (case-insensitive)
    const base = name.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 28).replace(/^'+|'+$/g, '') || 'Sheet';
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`;
    used.add(n.toLowerCase());
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), n);
  };
  add('Lending', loans.map((l) => ({ Borrower: l.borrower.name, Phone: l.borrower.phone, ...principalColumns(l, 'Principal (₹)'),
    'Monthly Interest (₹)': Number(l.monthlyInterest), 'Start Date': toDateOnly(l.startDate), Status: l.status,
    'Borrower Notes': l.borrower.notes || '', 'Loan Notes': l.notes || '' })));
  for (const c of categories) {
    const h = heads(c);
    add(c.name, c.places.flatMap((p) => p.units.flatMap((u) => u.agreements.map((a) => ({
      ...(h.place && { [h.place]: p.name }), [h.unit]: u.name, [h.payer]: a.payer.name, Phone: a.payer.phone,
      'Rent (₹)': currentRate(a.rateChanges, a.endDate ? toDateOnly(a.endDate) : undefined), 'Start Date': toDateOnly(a.startDate), 'End Date': a.endDate ? toDateOnly(a.endDate) : '',
      Status: a.status, [h.payerNotes]: a.payer.notes || '', 'Agreement Notes': a.notes || '', [h.unitNotes]: u.notes || '',
    })))));
  }
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const spent = await req.db.expense.findMany({ orderBy: [{ date: 'desc' }, { id: 'desc' }], include: { place: true } });
  if (spent.length) {
    add('Expenses', spent.map((e) => ({ Ledger: e.categoryId ? names.get(e.categoryId) : 'Lending', Date: toDateOnly(e.date), 'Spent On': e.description,
      For: e.place?.name ?? '', 'Amount (₹)': Number(e.amount) })));
  }
  res.setHeader('Content-Type', XLSX_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename=All_Categories_${todayIST()}.xlsx`);
  res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

module.exports = {
  exportExcelReport,
  exportCategory,
  exportAll,
};
