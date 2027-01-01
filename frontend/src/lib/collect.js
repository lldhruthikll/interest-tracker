import { api } from '../api/client';
import { todayIST } from './format';

export const daysLate = (date) => Math.round((Date.parse(todayIST()) - Date.parse(date)) / 864e5);
export const lateText = (n) => (n > 0 ? `! ${n} day${n > 1 ? 's' : ''} late` : 'Due today');
export const sumOf = (rows) => rows.reduce((t, r) => t + r.amount, 0);
export const PAYMENTS_CHANGED = 'payments:changed';

// One row per borrower or unit: everything unpaid up to today, oldest due first. <=: the list may have been loaded yesterday.
export function toRows({ overdueList, upcoming }) {
  const rows = new Map();
  for (const i of [...overdueList, ...upcoming.filter((u) => u.date <= todayIST())]) {
    const r = rows.get(i.link) || { ...i, amount: 0, dues: 0, late: daysLate(i.date) };
    rows.set(i.link, { ...r, amount: Math.round((r.amount + i.amount) * 100) / 100, dues: r.dues + 1 });
  }
  return [...rows.values()];
}

// What this person owes right now. Another tab or phone may have saved the same payment since the page was loaded.
export const owesNow = async (links) => {
  const rows = toRows(await api.getOverview());
  return links.map((link) => rows.find((r) => r.link === link)?.amount ?? 0);
};

// Same calls as the payment forms, so months are filled oldest first. Returns how to undo it.
export async function pay(row, amount, method = 'CASH') {
  const id = Number(row.link.split('/').pop());
  if (row.ledgerKey === 'lending') {
    const { payment } = await api.recordPayment({ borrowerId: id, amount, paymentDate: todayIST() });
    return () => api.deletePayment(payment.id);
  }
  const { payment } = await api.createRecurringPayment({ agreementId: id, amount, paymentDate: todayIST(), method, notes: '' });
  return () => api.deleteRecurringPayment(payment.id);
}
