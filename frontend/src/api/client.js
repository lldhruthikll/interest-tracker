import { todayIST } from '../lib/format';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

// SMS receipt status after a payment is saved. The payment modals close on save, so it shows briefly
// in a corner. Nothing when the account has SMS off.
function showSms(res) {
  const s = res?.sms;
  if (!s || s.status === 'off') return res;
  const el = document.createElement('p');
  el.setAttribute('role', 'status');
  el.className = 'glass-pop fixed bottom-4 right-4 z-50 max-w-sm rounded-2xl px-4 py-3 text-sm font-semibold text-ink';
  el.textContent = s.status === 'sent' ? 'SMS receipt sent' : `SMS ${s.status === 'skipped' ? 'not sent' : 'failed'}: ${s.reason}`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), s.status === 'sent' ? 4000 : 10000);
  return res;
}

// Password change and "Sign out other devices" end every session, this one too; the answer carries its replacement.
const keepToken = (res) => { localStorage.setItem('token', res.token); return res; };

// A save tapped twice is sent once. A save that got no answer keeps its key for two minutes, or until something else is
// saved, so trying it again can't record it twice (backend middleware/once.js).
const sending = new Map();
const unanswered = new Map(); // save -> { key, until }
// The last save got no answer: sending exactly the same again is safe. False once the person has seen what was really saved.
export const canResend = () => [...unanswered.values()].some((u) => u.until > Date.now());
export const forgetLost = () => unanswered.clear();
export function apiFetch(endpoint, options = {}) {
  if (!options.method || options.method === 'GET' || endpoint.endsWith('/preview')) return request(endpoint, options);
  const id = `${options.method} ${endpoint} ${options.body ?? ''}`;
  if (!sending.has(id)) {
    const old = unanswered.get(id);
    const key = old?.until > Date.now() ? old.key : `${Date.now()}-${Math.random()}`;
    sending.set(id, request(endpoint, { ...options, headers: { ...options.headers, 'X-Once': key } }, {
      saved: () => unanswered.clear(), lost: () => unanswered.set(id, { key, until: Date.now() + 120000 }) }).finally(() => sending.delete(id)));
  }
  return sending.get(id);
}

async function request(endpoint, options, { saved, lost } = {}) {
  const token = localStorage.getItem('token');

  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers,
  };

  const config = {
    ...options,
    headers,
  };

  const noAnswer = () => {
    lost?.();
    const save = options.method && options.method !== 'GET';
    return Object.assign(new Error(`No answer from the server. Check your connection and try again.${save ? ' It may have been saved, so look first.' : ''}`), { lost: save });
  };
  const response = await fetch(`${API_BASE_URL}${endpoint}`, config).catch(() => { throw noAnswer(); });

  if (response.status === 401 && endpoint !== '/auth/login' && endpoint !== '/auth/change-password') {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    // someone opening a pay link with an old login on their phone must still see the pay page
    if (!window.location.pathname.startsWith('/pay/')) window.location.href = '/login';
    throw new Error('Unauthorized');
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => (response.status >= 502 ? null : {}));
    if (!errorData) throw noAnswer(); // 502 to 504 from something in between: the server may still have saved it
    if (response.status === 403 && errorData.error === 'PASSWORD_CHANGE_REQUIRED') {
      if (window.location.pathname !== '/change-password') window.location.assign('/change-password');
      throw new Error('Password change required');
    }
    throw new Error(errorData.error || `Request failed with status ${response.status}`);
  }

  // Handle blob responses (e.g. Excel export)
  const contentType = response.headers.get('content-type');
  if (contentType && contentType.includes('spreadsheetml')) {
    return response.blob();
  }

  const body = await response.json().catch(() => { throw noAnswer(); }); // cut off on the way
  saved?.();
  return body;
}

async function download(path, filename) {
  const url = window.URL.createObjectURL(await apiFetch(path));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}

export const api = {
  login: (credentials) =>
    apiFetch('/auth/login', { method: 'POST', body: JSON.stringify(credentials) }),
  getProfile: () => apiFetch('/auth/profile'),
  search: (q) => apiFetch(`/search?q=${encodeURIComponent(q)}`),
  setPreviousBalance: (id, amount) => apiFetch(`/agreements/${id}/previous-balance`, { method: 'PUT', body: JSON.stringify({ amount }) }),
  deletePlace: (id) => apiFetch(`/places/${id}`, { method: 'DELETE' }),
  deleteUnit: (id) => apiFetch(`/units/${id}`, { method: 'DELETE' }),
  updatePreferences: (d) => apiFetch('/me/preferences', { method: 'PUT', body: JSON.stringify(d) }),
  changePassword: (data) =>
    apiFetch('/auth/change-password', { method: 'POST', body: JSON.stringify(data) }).then(keepToken),
  signOutOthers: () => apiFetch('/auth/sign-out-others', { method: 'POST' }).then(keepToken),
  getHistory: (before) => apiFetch(`/history${before ? `?before=${before}` : ''}`),
  restoreDeleted: (id) => apiFetch(`/history/${id}/restore`, { method: 'POST' }),
  getAnalytics: (q) => apiFetch(`/reports/analytics?${q}`),
  exportAnalytics: (q) => download(`/reports/analytics/export?${q}`, `Analytics_${todayIST()}.xlsx`),
  getProfit: (year) => apiFetch(`/reports/profit?year=${year}`),
  getPayLink: (code) => apiFetch(`/pay/${encodeURIComponent(code)}`),
  getCreditors: () => apiFetch('/creditors'),
  getCreditor: (id) => apiFetch(`/creditors/${id}`),
  createCreditor: (d) => apiFetch('/creditors', { method: 'POST', body: JSON.stringify(d) }),
  deleteCreditor: (id) => apiFetch(`/creditors/${id}`, { method: 'DELETE' }),
  addDebtEntry: (id, d) => apiFetch(`/creditors/${id}/entries`, { method: 'POST', body: JSON.stringify(d) }),
  deleteDebtEntry: (id) => apiFetch(`/debt-entries/${id}`, { method: 'DELETE' }),
  getCategories: () => apiFetch('/categories'),
  getAllCategories: () => apiFetch('/categories?all=1'),
  getCategory: (id) => apiFetch(`/categories/${id}`),
  createCategory: (d) => apiFetch('/categories', { method: 'POST', body: JSON.stringify(d) }),
  updateCategory: (id, d) => apiFetch(`/categories/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  deleteCategory: (id) => apiFetch(`/categories/${id}`, { method: 'DELETE' }),
  createPlace: (catId, d) => apiFetch(`/categories/${catId}/places`, { method: 'POST', body: JSON.stringify(d) }),
  updatePlace: (id, d) => apiFetch(`/places/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  createUnit: (placeId, d) => apiFetch(`/places/${placeId}/units`, { method: 'POST', body: JSON.stringify(d) }),
  updateUnit: (id, d) => apiFetch(`/units/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  // no catId = Lending
  createExpense: (catId, d) => apiFetch(catId ? `/categories/${catId}/expenses` : '/lending/expenses', { method: 'POST', body: JSON.stringify(d) }),
  updateExpense: (id, d) => apiFetch(`/expenses/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  deleteExpense: (id) => apiFetch(`/expenses/${id}`, { method: 'DELETE' }),
  getOverview: (month, months = 12) => apiFetch(`/overview?months=${months}${month ? `&month=${month}` : ''}`),
  getBreakdown: (card, month) => apiFetch(`/overview/breakdown?card=${card}&month=${month}`),
  getCalendar: (from, to, ledger = '') =>
    apiFetch(`/calendar?from=${from}&to=${to}${ledger ? `&ledger=${encodeURIComponent(ledger)}` : ''}`),
  getCategoryDashboard: (id, placeId, month) => {
    const q = new URLSearchParams();
    if (placeId) q.set('placeId', placeId);
    if (month) q.set('month', month);
    return apiFetch(`/categories/${id}/dashboard${q.toString() ? `?${q}` : ''}`);
  },
  exportCategory: (id, name) => download(`/categories/${id}/export`, `${name}_${todayIST()}.xlsx`),
  exportAll: () => download('/reports/all', `All_Categories_${todayIST()}.xlsx`),
  getPayers: (search = '') => apiFetch(`/payers${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  getPayer: (id) => apiFetch(`/payers/${id}`),
  createPayer: (d) => apiFetch('/payers', { method: 'POST', body: JSON.stringify(d) }),
  updatePayer: (id, d) => apiFetch(`/payers/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  createPayerLogin: (id, d) => apiFetch(`/payers/${id}/login`, { method: 'POST', body: JSON.stringify(d) }),
  updatePayerLogin: (id, d) => apiFetch(`/payers/${id}/login`, { method: 'PUT', body: JSON.stringify(d) }),
  getMembers: () => apiFetch('/admin/members'),
  createMember: (d) => apiFetch('/admin/members', { method: 'POST', body: JSON.stringify(d) }),
  updateMember: (id, d) => apiFetch(`/admin/members/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  previewAgreement: (d) => apiFetch('/agreements/preview', { method: 'POST', body: JSON.stringify(d) }),
  createAgreement: (d) => apiFetch('/agreements', { method: 'POST', body: JSON.stringify(d) }),
  getAgreement: (id) => apiFetch(`/agreements/${id}`),
  updateBilling: (id, d) => apiFetch(`/agreements/${id}/billing`, { method: 'PUT', body: JSON.stringify(d) }),
  addRate: (id, d) => apiFetch(`/agreements/${id}/rates`, { method: 'POST', body: JSON.stringify(d) }),
  addAdvance: (id, d) => apiFetch(`/agreements/${id}/advance`, { method: 'POST', body: JSON.stringify(d) }),
  previewMoveOut: (id, d) => apiFetch(`/agreements/${id}/move-out/preview`, { method: 'POST', body: JSON.stringify(d) }),
  moveOut: (id, d) => apiFetch(`/agreements/${id}/move-out`, { method: 'POST', body: JSON.stringify(d) }),
  createRecurringPayment: (d) => apiFetch('/recurring-payments', { method: 'POST', body: JSON.stringify(d) }).then(showSms),
  updateRecurringPayment: (id, d) => apiFetch(`/recurring-payments/${id}`, { method: 'PUT', body: JSON.stringify(d) }),
  deleteRecurringPayment: (id) => apiFetch(`/recurring-payments/${id}`, { method: 'DELETE' }),
  getPortalMe: () => apiFetch('/portal/me'),

  getDashboard: () => apiFetch('/dashboard'),

  getMonthlyAnalytics: (year, month) =>
    apiFetch(`/analytics/monthly?year=${year}${month ? `&month=${month}` : ''}`),


  getBorrowers: (search = '') =>
    apiFetch(`/borrowers${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  getBorrowerById: (id) => apiFetch(`/borrowers/${id}`),
  createBorrower: (data) =>
    apiFetch('/borrowers', { method: 'POST', body: JSON.stringify(data) }),
  updateBorrower: (id, data) =>
    apiFetch(`/borrowers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteBorrower: (id) => apiFetch(`/borrowers/${id}`, { method: 'DELETE' }),

  createLoan: (data) =>
    apiFetch('/loans', { method: 'POST', body: JSON.stringify(data) }),
  updateLoan: (id, data) =>
    apiFetch(`/loans/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  reopenLoan: (id) => apiFetch(`/loans/${id}/status`, { method: 'PUT', body: JSON.stringify({ status: 'ACTIVE' }) }),
  previewRepayment: (id, d) => apiFetch(`/loans/${id}/repayments/preview`, { method: 'POST', body: JSON.stringify(d) }),
  addRepayment: (id, d) => apiFetch(`/loans/${id}/repayments`, { method: 'POST', body: JSON.stringify(d) }),
  undoRepayment: (id, repaymentId) => apiFetch(`/loans/${id}/repayments/last?id=${repaymentId}`, { method: 'DELETE' }),
  previewSettle: (id, d) => apiFetch(`/loans/${id}/settle/preview`, { method: 'POST', body: JSON.stringify(d) }),
  settleLoan: (id, d) => apiFetch(`/loans/${id}/settle`, { method: 'POST', body: JSON.stringify(d) }).then(showSms),

  clearInterestRecord: (id, amount) =>
    apiFetch(`/interest-records/${id}/clear`, { method: 'PUT', ...(amount != null && { body: JSON.stringify({ amount }) }) }).then(showSms),

  recordPayment: (data) =>
    apiFetch('/payments', { method: 'POST', body: JSON.stringify(data) }).then(showSms),
  getPayments: (params = '') => apiFetch(`/payments${params}`),
  updatePayment: (id, data) =>
    apiFetch(`/payments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deletePayment: (id) => apiFetch(`/payments/${id}`, { method: 'DELETE' }),

  downloadExcelReport: () => download('/reports/excel', `Interest_Report_${todayIST()}.xlsx`),
};
