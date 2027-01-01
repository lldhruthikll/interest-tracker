const express = require('express');
const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const { authenticate, requireRole, requirePasswordChanged } = require('../middleware/auth');
const adminController = require('../controllers/adminController');
const authController = require('../controllers/authController');
const borrowerController = require('../controllers/borrowerController');
const loanController = require('../controllers/loanController');
const settlementController = require('../controllers/settlementController');
const paymentController = require('../controllers/paymentController');
const dashboardController = require('../controllers/dashboardController');
const reportController = require('../controllers/reportController');
const recurringPaymentController = require('../controllers/recurringPaymentController');
const categoryController = require('../controllers/categoryController');
const payerController = require('../controllers/payerController');
const agreementController = require('../controllers/agreementController');
const overviewController = require('../controllers/overviewController');
const debtController = require('../controllers/debtController');
const expenseController = require('../controllers/expenseController');
const reminderController = require('../controllers/reminderController');
const searchController = require('../controllers/searchController');
const historyController = require('../controllers/historyController');
const { forOwner } = require('../lib/ownerDb');
const { recordChanges } = require('../services/history');
const { once } = require('../middleware/once');
const { openPayLink } = require('../services/collect');
const { getProfit } = require('../controllers/profitController');
const analyticsController = require('../controllers/analyticsController');

// Public auth routes
router.post('/auth/login', wrap(authController.login));

// Authenticated, password change allowed while flagged
router.get('/auth/profile', authenticate, wrap(authController.getProfile));
router.post('/auth/change-password', authenticate, wrap(authController.changePassword));
router.post('/auth/sign-out-others', authenticate, wrap(authController.signOutOthers));

// Family accounts administration (ADMIN only)
router.get('/admin/members', authenticate, requireRole('ADMIN'), wrap(adminController.listMembers));
router.post('/admin/members', authenticate, requireRole('ADMIN'), wrap(adminController.createMember));
router.put('/admin/members/:id', authenticate, requireRole('ADMIN'), wrap(adminController.updateMember));

// Scheduled jobs: authenticated by X-Job-Key (JOB_SECRET), not a user session
router.post('/jobs/rent-reminders', wrap(reminderController.rentReminders));

// Public: a WhatsApp pay link, checked by its signature
router.get('/pay/:code', wrap(openPayLink));

// Owner routes: every query below goes through req.db, pinned to the caller's ownerId.
// Writes also collect what changed for the change history; previews roll back, and a restore writes its own line.
const ownerScope = (req, res, next) => {
  if (req.method === 'GET' || req.path.endsWith('/preview') || req.path.startsWith('/history/')) { req.db = forOwner(req.user.id); return next(); }
  req.changes = [];
  req.db = forOwner(req.user.id, req.changes);
  return recordChanges(req, res, next);
};
router.use(authenticate, requirePasswordChanged, requireRole('ADMIN', 'MEMBER'), once, ownerScope);

// Sidebar search across tenants and borrowers
router.get('/search', wrap(searchController.search));

// Account preferences
router.put('/me/preferences', wrap(authController.updatePreferences));

// Change history
router.get('/history', wrap(historyController.listHistory));
router.post('/history/:id/restore', wrap(historyController.restore));

// Dashboard
router.get('/dashboard', wrap(dashboardController.getDashboardStats));

// Analytics
router.get('/analytics/monthly', wrap(dashboardController.getMonthlyAnalytics));

// Combined overview + calendar across lending and every category
router.get('/overview', wrap(overviewController.getOverview));
router.get('/overview/breakdown', wrap(overviewController.getBreakdown));
router.get('/calendar', wrap(overviewController.getCalendar));

// Borrowers
router.get('/borrowers', wrap(borrowerController.getBorrowers));
router.get('/borrowers/:id', wrap(borrowerController.getBorrowerById));
router.post('/borrowers', wrap(borrowerController.createBorrower));
router.put('/borrowers/:id', wrap(borrowerController.updateBorrower));
router.delete('/borrowers/:id', wrap(borrowerController.deleteBorrower));

// Loans
router.post('/loans', wrap(loanController.createLoan));
router.put('/loans/:id', wrap(loanController.updateLoan));
router.put('/loans/:id/status', wrap(settlementController.reopen));
router.post('/loans/:id/repayments/preview', wrap(settlementController.previewRepayment));
router.post('/loans/:id/repayments', wrap(settlementController.addRepayment));
router.delete('/loans/:id/repayments/last', wrap(settlementController.undoRepayment));
router.post('/loans/:id/settle/preview', wrap(settlementController.previewSettle));
router.post('/loans/:id/settle', wrap(settlementController.settle));
router.delete('/loans/:id', wrap(loanController.deleteLoan));

// Interest Records (Quick Clear Due)
router.put('/interest-records/:id/clear', wrap(loanController.clearInterestRecord));

// Payments (FIFO)
router.post('/payments', wrap(paymentController.recordPayment));
router.get('/payments', wrap(paymentController.getPaymentHistory));
router.put('/payments/:id', wrap(paymentController.updatePayment));
router.delete('/payments/:id', wrap(paymentController.deletePayment));

// Recurring payments (FIFO over dues, rebuilt on every write)
router.post('/recurring-payments', wrap(recurringPaymentController.createPayment));
router.put('/recurring-payments/:id', wrap(recurringPaymentController.updatePayment));
router.delete('/recurring-payments/:id', wrap(recurringPaymentController.deletePayment));

// Categories → places → units
router.get('/categories', wrap(categoryController.listCategories));
router.post('/categories', wrap(categoryController.createCategory));
router.get('/categories/:id', wrap(categoryController.getCategory));
router.get('/categories/:id/dashboard', wrap(categoryController.getDashboard));
router.get('/categories/:id/export', wrap(reportController.exportCategory));
router.put('/categories/:id', wrap(categoryController.updateCategory));
router.delete('/categories/:id', wrap(categoryController.deleteCategory));
router.post('/categories/:id/places', wrap(categoryController.createPlace));
router.put('/places/:id', wrap(categoryController.updatePlace));
router.delete('/places/:id', wrap(categoryController.deletePlace));
router.post('/places/:id/units', wrap(categoryController.createUnit));
router.put('/units/:id', wrap(categoryController.updateUnit));
router.delete('/units/:id', wrap(categoryController.deleteUnit));

// Expenses of Lending or a category (listed in its dashboard)
router.post('/lending/expenses', wrap(expenseController.createLendingExpense));
router.post('/categories/:id/expenses', wrap(expenseController.createExpense));
router.put('/expenses/:id', wrap(expenseController.updateExpense));
router.delete('/expenses/:id', wrap(expenseController.deleteExpense));

// Payers and their logins
router.get('/payers', wrap(payerController.listPayers));
router.post('/payers', wrap(payerController.createPayer));
router.get('/payers/:id', wrap(payerController.getPayer));
router.put('/payers/:id', wrap(payerController.updatePayer));
router.post('/payers/:id/login', wrap(payerController.createLogin));
router.put('/payers/:id/login', wrap(payerController.updateLogin));

// Agreements: move-in, billing, rates, advance, move-out settlement
router.post('/agreements/preview', wrap(agreementController.previewAgreement));
router.post('/agreements', wrap(agreementController.createAgreement));
router.get('/agreements/:id', wrap(agreementController.getAgreement));
router.put('/agreements/:id/billing', wrap(agreementController.updateBilling));
router.put('/agreements/:id/previous-balance', wrap(agreementController.setPreviousBalance));
router.post('/agreements/:id/rates', wrap(agreementController.addRate));
router.post('/agreements/:id/advance', wrap(agreementController.addAdvance));
router.post('/agreements/:id/move-out/preview', wrap(agreementController.moveOutPreview));
router.post('/agreements/:id/move-out', wrap(agreementController.moveOut));

// Money I owe: creditors and their BORROWED / REPAID log
router.get('/creditors', wrap(debtController.listCreditors));
router.post('/creditors', wrap(debtController.createCreditor));
router.get('/creditors/:id', wrap(debtController.getCreditor));
router.put('/creditors/:id', wrap(debtController.updateCreditor));
router.delete('/creditors/:id', wrap(debtController.deleteCreditor));
router.post('/creditors/:id/entries', wrap(debtController.addEntry));
router.delete('/debt-entries/:id', wrap(debtController.deleteEntry));

// Reports
router.get('/reports/excel', wrap(reportController.exportExcelReport));
router.get('/reports/profit', wrap(getProfit));
router.get('/reports/analytics', wrap(analyticsController.getAnalytics));
router.get('/reports/analytics/export', wrap(analyticsController.exportAnalytics));
router.get('/reports/all', wrap(reportController.exportAll));

module.exports = router;
