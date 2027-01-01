// Calendar dates are 'YYYY-MM-DD' strings; periods are 'YYYY-MM'.
// Business timezone is Asia/Kolkata (UTC+05:30, no DST).
const IST_OFFSET_MS = 330 * 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');

// IST calendar date of a timestamp (lending payment dates are timestamps, not @db.Date).
const istDate = (ts) => new Date(ts.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

function todayIST(now = new Date()) {
  if (process.env.NODE_ENV === 'test' && process.env.FAKE_TODAY) return process.env.FAKE_TODAY;
  return istDate(now);
}

// From a @db.Date value (Prisma returns UTC midnight).
const toDateOnly = (d) => d.toISOString().slice(0, 10);
const toDbDate = (s) => new Date(`${s}T00:00:00Z`);
const periodOf = (d) => d.slice(0, 7);

function addDays(d, n) {
  const t = toDbDate(d);
  t.setUTCDate(t.getUTCDate() + n);
  return toDateOnly(t);
}

function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${pad((total % 12) + 1)}`;
}

function daysInMonth(period) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const clampDay = (period, day) => `${period}-${pad(Math.min(day, daysInMonth(period)))}`;

// 1950 to 2099: typing 12/18/26 in a date box gives the year 0026.
const isValidDateStr = (s) =>
  typeof s === 'string' && /^(19[5-9]|20\d)\d-\d{2}-\d{2}$/.test(s) && !isNaN(toDbDate(s)) && toDateOnly(toDbDate(s)) === s;

module.exports = { todayIST, istDate, addDays, toDateOnly, toDbDate, periodOf, addMonths, daysInMonth, clampDay, isValidDateStr };
