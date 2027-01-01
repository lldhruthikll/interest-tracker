const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Hide amounts": every figure on screen becomes ₹•••• on this device. Printed statements, the pay page and messages keep theirs.
const HIDE = 'finledger-hide-amounts';
let hidden = false;
try { hidden = localStorage.getItem(HIDE) === '1'; } catch { /* storage unavailable */ }
export const amountsHidden = () => hidden && !/^\/(print|pay|portal)(\/|$)/.test(window.location.pathname);
const watchers = new Set();
export const watchAmounts = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
export const setAmountsHidden = (v) => { hidden = v; try { localStorage.setItem(HIDE, v ? '1' : '0'); } catch { /* storage unavailable */ } watchers.forEach((f) => f()); };
export const formatINR = (n) => (amountsHidden() ? '₹••••' : inr(n));
export const maskText = (s) => (amountsHidden() ? String(s ?? '').replace(/₹[\d,.]*\d/g, '₹••••') : s); // sentences written by the server
export const inr = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100 + 0; // sums of rupees can end in 0.0000001
  return (Number.isInteger(v) ? inr0 : inr2).format(v);
};

// 'YYYY-MM-DD' (or ISO prefix) parsed as parts: no timezone shift.
export function formatDate(s) {
  if (!s) return '';
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

// 1 → '1st', 22 → '22nd', 11 → '11th'
export const ordinal = (n) => `${n}${(n % 100 > 10 && n % 100 < 14 ? '' : ['', 'st', 'nd', 'rd'][n % 10]) || 'th'}`;

// 'YYYY-MM' plus n months.
export function addMonths(p, n) {
  const [y, m] = p.split('-').map(Number), t = y * 12 + m - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

export function periodLabel(p) {
  if (!p) return '';
  if (p === '0000-00') return 'Previous balance'; // owed before the tenant was entered (backend OPENING)
  const [y, m] = p.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

// Payment.paymentDate is an ISO timestamp; date-only fields are 'YYYY-MM-DD'. Both -> 'YYYY-MM-DD' in IST.
const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
export const toDateInput = (s) => {
  if (!s) return '';
  const t = String(s);
  return t.length <= 10 ? t : ist.format(new Date(t));
};
export const todayIST = () => ist.format(new Date());
export const formatAnyDate = (s) => formatDate(toDateInput(s));
