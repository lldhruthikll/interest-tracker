import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { showMonth } from '../../lib/motion';
import { Link } from 'react-router-dom';
import { UserPlus, IndianRupee } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, StatCard, StatusPill, Select, Table, Loading, ErrorNote, PageHeader, SmsSwitchesCard } from '../../components/ui';
import NotificationBanner from '../../components/NotificationBanner';
import PaymentModal from '../../components/PaymentModal';
import ExpensesCard from '../../components/ExpensesCard';
import ExpenseModal from '../category/modals/ExpenseModal';
import BorrowerFormModal from '../../components/BorrowerFormModal';
import { formatINR, formatDate, todayIST } from '../../lib/format';

const LENDING = { name: 'Lending' }; // not a category row: expenses without a category belong to it

export default function LendingDashboardPage() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isBorrowerModalOpen, setIsBorrowerModalOpen] = useState(false);
  const [spending, setSpending] = useState(false);
  const [selectedBorrowerForPayment, setSelectedBorrowerForPayment] = useState(null);

  const [analyticsYear, setAnalyticsYear] = useState(() => Number(todayIST().slice(0, 4)));
  const [analyticsMonth, setAnalyticsMonth] = useState(() => Number(todayIST().slice(5, 7)));
  const [analyticsData, setAnalyticsData] = useState(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  const latest = useRef(0); // only the newest month asked for is shown

  const fetchAnalytics = useCallback(async (year, month) => {
    const n = ++latest.current;
    setAnalyticsLoading(true); setAnalyticsError('');
    let data = null; let failed = '';
    try { data = await api.getMonthlyAnalytics(year, month); } catch (err) { failed = err.message || 'Failed to load this month'; }
    if (n !== latest.current) return;
    setAnalyticsData(data); setAnalyticsError(failed); setAnalyticsLoading(false);
  }, []);

  const fetchDashboardData = async () => {
    try {
      setLoading(true);
      setStats(await api.getDashboard());
      setError('');
    } catch (err) {
      setError(err.message || 'Failed to load dashboard statistics');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchDashboardData(); }, []);
  useEffect(() => { fetchAnalytics(analyticsYear, analyticsMonth); }, [analyticsYear, analyticsMonth, fetchAnalytics]);

  const refresh = () => { fetchDashboardData(); fetchAnalytics(analyticsYear, analyticsMonth); };

  if (loading && !stats) return <Loading>Loading dashboard…</Loading>;
  if (error) return <ErrorNote>{error}</ErrorNote>;

  const { summary, todaysDue = [], overdue = [], upcoming = [], expenses = [] } = stats || {};

  const filterList = (list) => {
    if (!search) return list;
    const term = search.toLowerCase();
    return list.filter((i) => i.borrowerName.toLowerCase().includes(term) || i.phone.includes(term));
  };
  const fToday = filterList(todaysDue);
  const fOverdue = filterList(overdue);
  const fUpcoming = filterList(upcoming);

  const openPayment = (bId) => {
    setSelectedBorrowerForPayment(bId);
    setIsPaymentModalOpen(true);
  };

  const dueRow = (item, sub, action, label) => (
    <li key={item.recordId} className="glass-in flex items-center justify-between gap-3 rounded-2xl p-3.5">
      <div className="min-w-0">
        <Link to={`/lending/borrowers/${item.borrowerId}`} className="block font-extrabold hover:underline sm:truncate">{item.borrowerName}</Link>
        <p className="text-sm font-semibold text-muted">{sub}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <span className="font-black tabnum">{formatINR(item.pendingAmount)}</span>
        <Button className="!px-3 !py-1.5 text-sm" onClick={action} aria-label={`${label} for ${item.borrowerName}`}>{label}</Button>
      </div>
    </li>
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Lending" sub="Interest collection and loan metrics">
        <Button variant="secondary" onClick={() => setIsBorrowerModalOpen(true)}><UserPlus size={16} /> Add Borrower</Button>
        <Button onClick={() => setSpending(true)}>+ Add expense</Button>
        <Button onClick={() => openPayment(null)}><IndianRupee size={16} /> Record Payment</Button>
      </PageHeader>

      <NotificationBanner todaysDue={todaysDue} onOpenPaymentModal={() => openPayment(null)} />

      <div className="stats grid grid-cols-2 gap-4 lg:grid-cols-3">
        <StatCard label="Received This Month" value={formatINR(summary?.receivedThisMonth)} note="Interest payments received" tone="paid" />
        <StatCard label="Total Collected" value={formatINR(summary?.collectedTotal)} note={`${formatINR(summary?.collectedTotal - summary?.expensesTotal)} after expenses`} tone="paid" />
        <StatCard label="Expenses" value={formatINR(summary?.expensesTotal)} note={`${formatINR(summary?.expensesThisMonth)} this month`} tone="partial" />
        <StatCard label="Interest Due Today" value={formatINR(summary?.todaysDueAmount)} note={`${summary?.todaysDueCount || 0} borrower(s) due today`} tone="neutral" />
        <StatCard label="Overdue Borrowers" value={summary?.overdueCount || 0} note={`Total overdue: ${formatINR(summary?.totalOverdueAmount)}`} tone="overdue" />
        <StatCard label="Upcoming (Next 7 Days)" value={summary?.upcomingCount || 0} note="Interest due within 7 days" tone="partial" />
        <StatCard label="Total Pending Interest" value={formatINR(summary?.totalPendingInterest)} note="Accumulated uncollected interest" tone="advance" />
        <StatCard label="Total Principal Lent" value={formatINR(summary?.totalPrincipalLent)} note="Left on active loans" tone="paid" />
        <StatCard label="Principal Returned" value={formatINR(summary?.principalReturned)} note={summary?.principalWrittenOff ? `${formatINR(summary.principalWrittenOff)} written off` : 'Not counted as income'} tone="neutral" />
        <StatCard label="Total Active Loans" value={summary?.totalActiveLoans || 0} note="Currently generating interest" tone="neutral" />
      </div>

      <input type="search" aria-label="Search due items" className="field max-w-md" placeholder="Search borrower or phone" value={search} onChange={(e) => setSearch(e.target.value)} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-black">Today's Due Payments</h2>
            <span className="shrink-0 text-sm font-extrabold text-muted">{fToday.length} due</span>
          </div>
          {fToday.length === 0 ? <p className="py-8 text-center font-bold text-muted">No interest payments due today.</p> : (
            <ul className="max-h-80 space-y-3 overflow-y-auto p-1">
              {fToday.map((i) => dueRow(i, `${i.periodName} • ${i.phone}`, () => openPayment(i.borrowerId), 'Collect'))}
            </ul>
          )}
        </Card>

        <Card>
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-black">Overdue Borrowers</h2>
            <span className="shrink-0 text-sm font-extrabold text-muted">{fOverdue.length} month{fOverdue.length === 1 ? '' : 's'} overdue</span>
          </div>
          {fOverdue.length === 0 ? <p className="py-8 text-center font-bold text-muted">No overdue payments. All borrowers up to date.</p> : (
            <ul className="max-h-80 space-y-3 overflow-y-auto p-1">
              {fOverdue.map((i) => dueRow(i, `${i.periodName} (${i.daysOverdue} days late)`, () => openPayment(i.borrowerId), 'Pay Now'))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <div className="mb-4 flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-black">Upcoming Due Dates (Next 7 Days)</h2>
          <span className="shrink-0 text-sm font-extrabold text-muted">{fUpcoming.length} upcoming</span>
        </div>
        {fUpcoming.length === 0 ? <p className="py-6 text-center font-bold text-muted">No payments due in the next 7 days.</p> : (
          <ul className="grid grid-cols-1 gap-3 p-1 sm:grid-cols-2 lg:grid-cols-3">
            {fUpcoming.map((i) => (
              <li key={i.recordId} className="glass-in flex items-center justify-between gap-3 rounded-2xl p-3.5">
                <div className="min-w-0">
                  <Link to={`/lending/borrowers/${i.borrowerId}`} className="block font-extrabold hover:underline sm:truncate">{i.borrowerName}</Link>
                  <p className="text-sm font-semibold text-muted">Due: {formatDate(i.dueDate)}</p>
                </div>
                <span className="font-black tabnum">{formatINR(i.pendingAmount)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ErrorNote>{analyticsError}</ErrorNote>
      <AnalyticsSection
        analyticsData={analyticsData}
        analyticsLoading={analyticsLoading}
        analyticsYear={analyticsYear}
        analyticsMonth={analyticsMonth}
        onYearChange={setAnalyticsYear}
        onMonthChange={setAnalyticsMonth}
      />

      <ExpensesCard cat={LENDING} expenses={expenses} onChange={fetchDashboardData} />

      <LendingSms />

      {spending && <ExpenseModal cat={LENDING} onClose={() => setSpending(false)} onDone={() => { setSpending(false); fetchDashboardData(); }} />}
      <PaymentModal isOpen={isPaymentModalOpen} onClose={() => setIsPaymentModalOpen(false)} onSuccess={refresh} initialBorrowerId={selectedBorrowerForPayment} />
      <BorrowerFormModal isOpen={isBorrowerModalOpen} onClose={() => setIsBorrowerModalOpen(false)} onSuccess={fetchDashboardData} />
    </div>
  );
}

// Lending is not a category: its two SMS switches live on the owner's profile.
const LENDING_FIELD = { smsReminders: 'lendingSmsReminders', smsReceipts: 'lendingSmsReceipts' };
function LendingSms() {
  const [p, setP] = useState(null);
  useEffect(() => { api.getProfile().then(setP).catch(() => {}); }, []);
  if (!p) return null;
  return <SmsSwitchesCard reminders={p.lendingSmsReminders} receipts={p.lendingSmsReceipts}
    save={(field, v) => api.updatePreferences({ [LENDING_FIELD[field]]: v })} />;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const COLLECTED = 'rgb(var(--c1))'; // solid ink
const PENDING = 'rgb(var(--c3))'; // light grey, outlined

function AnalyticsSection({ analyticsData, analyticsLoading, analyticsYear, analyticsMonth, onYearChange, onMonthChange }) {
  const currentYear = Number(todayIST().slice(0, 4));
  const years = [currentYear - 2, currentYear - 1, currentYear, currentYear + 1];
  const { monthlyTrend = [], selectedMonthSummary = {}, borrowerBreakdown = [] } = analyticsData || {};
  const s = selectedMonthSummary;

  const chartW = 600;
  const chartH = 140;
  const barGap = 6;
  const barCount = monthlyTrend.length;
  const barW = barCount > 0 ? (chartW - barGap * (barCount + 1)) / barCount : 30;
  const maxVal = Math.max(...monthlyTrend.map((m) => m.totalExpected), 1);
  const pct = (a, b) => (!b || !a ? 0 : a >= b ? 100 : Math.min(99, Math.max(1, Math.round((a / b) * 100)))); // 0 and 100 only when it is none or all

  const chart = useRef(null);
  useLayoutEffect(() => showMonth(chart.current, monthlyTrend.findIndex((m) => m.month === analyticsMonth && m.year === analyticsYear)), [analyticsMonth, analyticsYear, analyticsLoading, monthlyTrend.length]);

  const columns = [
    { key: 'borrower', m: 'title', header: 'Borrower', render: (b) => <><span className="font-extrabold">{b.borrowerName}</span> <span className="hidden text-muted sm:inline">{b.phone}</span></> },
    { key: 'totalExpected', m: 'amount', header: 'Expected', align: 'right', render: (b) => formatINR(b.totalExpected) },
    { key: 'totalCollected', m: 'skip0', header: 'Collected', align: 'right', render: (b) => formatINR(b.totalCollected) },
    { key: 'totalPending', header: 'Pending', align: 'right', render: (b) => formatINR(b.totalPending) },
    { key: 'status', m: 'pill', header: 'Status', render: (b) => <StatusPill status={b.totalPending <= 0 ? 'PAID' : b.totalCollected > 0 ? 'PARTIAL' : 'PENDING'} /> },
  ];

  return (
    <Card className="space-y-5">
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <h2 className="text-lg font-black">Monthly Interest Analytics</h2>
        <div className="flex items-center gap-3">
          <Select aria-label="Month" value={analyticsMonth} onChange={(e) => onMonthChange(parseInt(e.target.value))}
            options={MONTHS.map((name, i) => ({ value: i + 1, label: name }))} />
          <Select aria-label="Year" value={analyticsYear} onChange={(e) => onYearChange(parseInt(e.target.value))} options={years} />
        </div>
      </div>

      {analyticsLoading ? <Loading>Loading analytics…</Loading> : (
        <>
          <div className="stats grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatCard label="Expected" value={formatINR(s.totalExpected)} note={`${s.totalRecords || 0} records`} tone="neutral" />
            <StatCard label="Collected" value={formatINR(s.totalCollected)} note={`${pct(s.totalCollected, s.totalExpected)}% collected`} tone="paid" />
            <StatCard label="Pending" value={formatINR(s.totalPending)} note={s.totalExpected ? `${pct(s.totalPending, s.totalExpected)}% outstanding` : '—'} tone="advance" />
          </div>

          {monthlyTrend.length > 0 && (
            <div>
              <h3 className="mb-3 text-sm font-extrabold text-muted">12-month trend</h3>
              <div ref={chart} className="bars glass-in w-full overflow-x-auto rounded-3xl p-3">
                <svg viewBox={`0 0 ${chartW} ${chartH + 30}`} className="w-full min-w-[640px] md:min-w-[400px]" style={{ height: 180 }} role="img"
                  aria-label="Twelve-month bar chart of interest collected and pending">
                  {[0, 0.25, 0.5, 0.75, 1].map((f) => (
                    <line key={f} x1={0} y1={chartH - f * chartH} x2={chartW} y2={chartH - f * chartH} style={{ stroke: 'var(--c-grid)' }} strokeWidth={1} />
                  ))}
                  {monthlyTrend.map((m, i) => {
                    const x = barGap + i * (barW + barGap);
                    const expectedH = (m.totalExpected / maxVal) * chartH;
                    const collectedH = (m.totalCollected / maxVal) * chartH;
                    const sel = m.month === analyticsMonth && m.year === analyticsYear;
                    return (
                      <g key={i}>
                        <title>{`${m.label}: collected ${formatINR(m.totalCollected)} of ${formatINR(m.totalExpected)}`}</title>
                        {/* full bar = expected; grey part visible above collected = pending */}
                        <rect className="grow-y" x={x} y={chartH - expectedH} width={barW} height={expectedH} rx={3} style={{ '--i': i, fill: PENDING, stroke: sel ? 'rgb(var(--ink))' : 'rgb(var(--muted))' }} strokeWidth={sel ? 2 : 1} />
                        <rect className="grow-y" x={x} y={chartH - collectedH} width={barW} height={collectedH} rx={3} style={{ '--i': i + 0.4, fill: COLLECTED }} />
                        <text x={x + barW / 2} y={chartH + 16} textAnchor="middle" fontSize={10} fontWeight={sel ? 800 : 600} style={{ fill: sel ? 'rgb(var(--ink))' : 'rgb(var(--muted))' }}>{m.label}</text>
                      </g>
                    );
                  })}
                </svg>
              </div>
              <div className="mt-2 flex items-center gap-5 text-sm font-bold text-muted">
                <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-ink/40" style={{ background: COLLECTED }} /> Collected</span>
                <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-muted" style={{ background: PENDING }} /> Pending</span>
              </div>
            </div>
          )}

          <div>
            <h3 className="mb-3 text-sm font-extrabold text-muted">Borrower breakdown: {MONTHS[analyticsMonth - 1]} {analyticsYear}</h3>
            <Table columns={columns} rows={borrowerBreakdown.map((b) => ({ ...b, id: b.borrowerId }))} empty="No interest records for this month." />
          </div>
        </>
      )}
    </Card>
  );
}
