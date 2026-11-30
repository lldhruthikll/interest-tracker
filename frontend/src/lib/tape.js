// Arithmetic behind the "Mark paid" tape (components/MarkPaidTape.jsx). Plain JS so tape.check.js can run it in node.
// A month is { period: 'YYYY-MM', due, paid } in rupees; lists are in the order the backend pays them.
import { addMonths, formatINR, periodLabel } from './format.js';

// Rounding step for dragging: ₹100 on rent-sized months, ₹10 on smaller ones.
export const stepFor = (due) => (due >= 10000 ? 100 : due >= 1000 ? 10 : 1);

// The amount split over the months in order: each gets `here` out of `cap` (what was left on it).
export function split(months, amount) {
  let rest = Math.max(0, Number(amount) || 0);
  return months.map((m) => {
    const cap = Math.max(0, m.due - m.paid), here = Math.min(rest, cap);
    rest -= here;
    return { ...m, cap, here };
  });
}

// One line for the dialog: what the amount clears, part-pays, or leaves.
export function describe(months, amount) {
  const a = Math.max(0, Number(amount) || 0);
  if (!a) return 'Drag the tape up or type the amount received.';
  const rows = split(months, a), parts = [];
  for (const r of rows) {
    if (r.here <= 0) continue;
    parts.push(r.here >= r.cap ? `clears ${periodLabel(r.period)}` : `${formatINR(r.here)} to ${periodLabel(r.period)} (${formatINR(r.cap - r.here)} left)`);
  }
  const beyond = a - rows.reduce((s, r) => s + r.here, 0);
  if (beyond > 0) parts.push(`${formatINR(beyond)} to later months`);
  const s = parts.join(', ');
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

// Payment note naming the months, e.g. "For: Jun 2026, Jul 2026 (part)".
export const notesFor = (months, amount) => `For: ${split(months, amount).filter((r) => r.here > 0)
  .map((r) => `${periodLabel(r.period)}${r.here < r.cap ? ' (part)' : ''}`).join(', ')}`;

// Amount for a drag at fraction f (0 = bottom, 1 = top) of the tape: each month gets an equal share of the height.
export function amountAt(months, f, step) {
  const caps = split(months, Infinity).map((m) => m.cap), total = caps.reduce((s, c) => s + c, 0);
  const x = Math.min(Math.max(f, 0), 1) * months.length, k = Math.min(Math.floor(x), months.length - 1);
  const within = Math.min(x - k, 1), part = within > 0.9 ? 1 : k === 0 && within < 0.05 ? 0 : within; // snap to a full month / zero
  const a = caps.slice(0, k).reduce((s, c) => s + c, 0) + caps[k] * part;
  return Math.min(Math.round(a / step) * step, total);
}

// Where an amount sits on the tape (0..1, inverse of amountAt): drags start from here, so a tap never changes it.
export function fractionOf(months, amount) {
  let f = 0;
  for (const r of split(months, amount)) {
    f += r.cap > 0 ? r.here / r.cap : 1;
    if (r.here < r.cap) break;
  }
  return f / months.length;
}

// Tenant: the clicked month, later unpaid months, then the API's upcoming months (real schedule, so booked rent changes show).
export function tenantTapeMonths(agreement, first) {
  const m = (d) => ({ period: d.period, due: Number(d.amount), paid: Number(d.paidAmount) });
  const list = [m(first), ...agreement.dues.filter((d) => d.period > first.period && Number(d.amount) > Number(d.paidAmount)).map(m)];
  for (const u of agreement.upcoming || []) if (u.period > list.at(-1).period) list.push({ period: u.period, due: Number(u.amount), paid: 0 });
  return list.slice(0, 3);
}

// Loan: the clicked month, the loan's other unpaid months (oldest first), then coming months while the loan is active.
// first = null means "pay the next month early" (starts at loan.upcomingDueDate).
export function loanTapeMonths(loan, first) {
  const m = (r) => ({ period: String(r.dueDate).slice(0, 7), due: Number(r.amount), paid: Number(r.paidAmount) });
  const list = first ? [m(first), ...loan.interestRecords.filter((r) => r.id !== first.id && Number(r.amount) > Number(r.paidAmount))
    .sort((x, y) => String(x.dueDate).localeCompare(String(y.dueDate))).map(m)] : [];
  let p = first ? loan.interestRecords.map((r) => String(r.dueDate).slice(0, 7)).sort().pop() : addMonths(loan.upcomingDueDate.slice(0, 7), -1);
  while (list.length < 3 && loan.status === 'ACTIVE') { p = addMonths(p, 1); list.push({ period: p, due: Number(loan.monthlyInterest), paid: 0 }); }
  return list.slice(0, 3);
}
