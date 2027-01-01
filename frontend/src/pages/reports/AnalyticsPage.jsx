import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { Button, Card, Chips, ErrorNote, Field, Loading, PageHeader, Select, StatCard, StatusPill, Table } from '../../components/ui';
import { Bars, ChartCard, ChartDefs, Columns, Lines, fillOf } from '../../components/charts';
import { addMonths, formatDate, formatINR, periodLabel, todayIST } from '../../lib/format';

// Worked out on every visit: an app left open runs into the next month.
const periods = () => {
  const NOW = todayIST().slice(0, 7);
  const YEAR = Number(NOW.slice(0, 4));
  const FY = Number(NOW.slice(5)) >= 4 ? YEAR : YEAR - 1; // April to March
  const RANGES = {
    12: ['Last 12 months', addMonths(NOW, -11), NOW], 6: ['Last 6 months', addMonths(NOW, -5), NOW], 3: ['Last 3 months', addMonths(NOW, -2), NOW], 1: ['This month', NOW, NOW],
    year: ['This year', `${YEAR}-01`, NOW], fy: ['This financial year', `${FY}-04`, NOW], lastyear: ['Last year', `${YEAR - 1}-01`, `${YEAR - 1}-12`],
    lastfy: ['Last financial year', `${FY - 1}-04`, `${FY}-03`], all: ['All time', null, NOW], custom: ['Choose months', null, null],
  };
  return { NOW, RANGES };
};
const METHOD = { CASH: 'Cash', UPI: 'UPI', BANK: 'Bank', CHEQUE: 'Cheque', ADVANCE: 'Taken from advance', NONE: 'Lending (method not recorded)' };
const pct = (x) => (x == null ? '—' : `${x < 1 ? Math.min(99, Math.round(x * 100)) : Math.round(x * 100)}%`); // 100% only when it is all of it
const late = (x) => { const n = x < 10 ? Math.round(x * 10) / 10 : Math.round(x); return x == null ? '—' : !n ? 'None' : `${n} day${n === 1 ? '' : 's'}`; };
const part = (a, b) => (b ? a / b : null);
const onTime = (t) => part(t.onTime, t.billed - t.dueToday); // money due today is not late yet
const mon = (p) => periodLabel(p).slice(0, 3);
const rupee = (key, header, m) => ({ key, header, m, align: 'right', render: (r) => formatINR(r[key]) });
const MONTH = { key: 'period', header: 'Month', m: 'title', render: (r) => periodLabel(r.period) };

function change(now, before, less) {
  if (before == null || !less) return undefined;
  if (!before) return now ? `Nothing in the ${less}` : `Same as the ${less}`;
  const c = Math.round(((now - before) / Math.abs(before)) * 100);
  return c === 0 ? `Same as the ${less}` : `${c > 0 ? '▲' : '▼'} ${Math.abs(c)}% on the ${less}`;
}

// What stands out, worked out from the figures on the page. Each line is a fact, not a guess.
function insights(d, less) {
  const out = []; const t = d.total; const p = d.previous;
  if (p && p.collected !== t.collected) out.push(<>You collected <b>{formatINR(Math.abs(t.collected - p.collected))} {t.collected > p.collected ? 'more' : 'less'}</b> than in the {less}.</>);
  if (t.billed) out.push(<><b>{pct(part(t.paid, t.billed))}</b> of what fell due has been paid, and {pct(onTime(t))} was paid on time.</>);
  const owes = d.people[0];
  if (owes?.outstanding) out.push(<><Link className="font-bold underline" to={owes.link}>{owes.name}</Link> owes the most today: <b>{formatINR(owes.outstanding)}</b>{d.outstanding.total ? `, ${pct(owes.outstanding / d.outstanding.total)} of everything unpaid` : ''}.</>);
  const slow = d.people.filter((x) => x.delay >= 1).sort((a, b) => b.delay - a.delay)[0];
  if (slow) out.push(<><Link className="font-bold underline" to={slow.link}>{slow.name}</Link> pays the latest, on average <b>{late(slow.delay)}</b> after the due date.</>);
  const empty = d.units.filter((u) => !u.tenant);
  if (empty.length) out.push(<><b>{empty.length} of {d.units.length}</b> units {empty.length === 1 ? 'is' : 'are'} vacant. At the usual rent that is {formatINR(empty.reduce((s, u) => s + u.rent, 0))} a month not coming in.</>);
  const active = d.loans.filter((l) => l.status === 'ACTIVE'); const lent = active.reduce((s, l) => s + l.principal, 0);
  const big = Object.values(active.reduce((o, l) => ({ ...o, [l.link]: { ...l, principal: (o[l.link]?.principal ?? 0) + l.principal } }), {})).sort((a, b) => b.principal - a.principal);
  if (big.length > 1 && big[0].principal / lent >= 0.25) out.push(<>{pct(big[0].principal / lent)} of the money you have lent is with <Link className="font-bold underline" to={big[0].link}>{big[0].name}</Link>.</>);
  if (d.expenses[0]) out.push(<>The biggest expense was <b>{d.expenses[0].name}</b>, {formatINR(d.expenses[0].amount)} on {formatDate(d.expenses[0].date)}.</>);
  return out;
}

const CELL = { ontime: ['Paid on time', 'is-ontime'], late: ['Paid late', 'is-late'], partial: ['Part paid', 'is-partial'], unpaid: ['Not paid', 'is-unpaid'], due: ['Due today', 'is-due'] };
function PaymentRecord({ d }) {
  const [pick, setPick] = useState(null);
  const [all, setAll] = useState(false);
  const people = d.people.filter((p) => p.billed > 0); const rows = all ? people : people.slice(0, 12);
  const end = (el) => { if (el && !el.dataset.end) { el.dataset.end = 1; el.scrollLeft = el.scrollWidth; } };
  return (
    <ChartCard title="Payment record" sub="One square for each month billed. The most unpaid come first." legend={Object.values(CELL).map(([n, c]) => [n, <i className={`cell ${c}`} />])}>
      <p className="mb-3 min-h-[24px] text-sm font-semibold" aria-live="polite">{pick ? <><b>{pick.name}</b>, {periodLabel(pick.period)}: {CELL[pick.state][0].toLowerCase()}{pick.state === 'late' && ` by ${pick.days} day${pick.days === 1 ? '' : 's'}`}. {formatINR(pick.paid)} of {formatINR(pick.amount)}.</> : <span className="text-muted">Tap a square to see the amounts.</span>}</p>
      {!people.length ? <p className="py-6 text-center font-bold text-muted">Nothing was billed in this period.</p> : (
        <div ref={end} className="overflow-x-auto pb-1">
          <table className="record">
            <thead><tr><th scope="col"><span className="sr-only">Name</span></th>{d.months.map((m) => <th key={m.period} scope="col">{mon(m.period)}</th>)}</tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.link}>
                <th scope="row"><Link to={p.link} className="hover:underline">{p.name}</Link>{p.unitName && <span>{p.unitName}</span>}</th>
                {d.months.map((m) => { const c = p.cells[m.period]; const show = () => setPick({ ...c, name: p.name, period: m.period }); return <td key={m.period} onPointerEnter={c ? show : undefined} onClick={c ? show : undefined}>{c ? <i role="img" className={`cell ${CELL[c.state][1]}`} aria-label={CELL[c.state][0]} /> : <i className="cell is-none" aria-hidden="true" />}</td>; })}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {people.length > 12 && <Button variant="secondary" className="mt-3 w-full" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${people.length}`}</Button>}
    </ChartCard>
  );
}

const showTab = (el) => { if (el) { const box = el.parentElement; box.scrollLeft = el.offsetLeft - box.offsetLeft - (box.clientWidth - el.clientWidth) / 2; } };
const Two = ({ children }) => <div className="grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">{children}</div>;
const Stats = ({ children }) => <div className="stats grid grid-cols-2 gap-4 lg:grid-cols-4">{children}</div>;

function Summary({ d, less, strong }) {
  const t = d.total; const p = d.previous; const keys = d.ledgers.filter((l) => l.collected || !l.archived); const fill = (l) => fillOf(d.order.indexOf(l.key));
  let run = 0; const running = d.months.map((m) => (run += m.profit));
  const best = d.months.reduce((a, b) => (b.collected > a.collected ? b : a)); const lines = insights(d, less);
  return (
    <>
      <Stats>
        <StatCard label="Collected" value={formatINR(t.collected)} note={change(t.collected, p?.collected, less) ?? `${t.payments} payments`} tone="paid" />
        <StatCard label="Profit" value={formatINR(t.profit)} note={change(t.profit, p?.profit, less) ?? 'After expenses'} tone="paid" />
        <StatCard label="Expenses" value={formatINR(t.expenses)} note={change(t.expenses, p?.expenses, less) ?? 'Money spent'} tone="partial" />
        <StatCard label="Unpaid today" value={formatINR(d.outstanding.total)} note={`${formatINR(d.outstanding.overdue)} overdue`} tone="overdue" />
        <StatCard label="Billed and paid" value={pct(part(t.paid, t.billed))} note={`${formatINR(t.paid)} of ${formatINR(t.billed)}`} tone="partial" />
        <StatCard label="Paid on time" value={pct(onTime(t))} note={p?.billed ? `${pct(onTime(p))} in the ${less}` : 'On or before the due date'} tone="paid" />
        <StatCard label="Average a month" value={formatINR(Math.round(t.collected / d.months.length))} note={`${d.months.length} month${d.months.length === 1 ? '' : 's'}`} tone="neutral" />
        <StatCard label="Best month" value={formatINR(best.collected)} note={periodLabel(best.period)} tone="advance" />
      </Stats>
      {lines.length > 0 && <Card><h2 className="mb-3 text-lg font-black">What stands out</h2><ul className="space-y-2.5">{lines.map((l, i) => <li key={i} className="glass-in rounded-2xl px-3.5 py-3 font-medium">{l}</li>)}</ul></Card>}
      <ChartCard title="Collected each month" sub="Counted in the month the money came in" legend={keys.length > 1 ? keys.map((l) => [l.name, fill(l)]) : undefined}
        table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, ...keys.map((l) => ({ key: l.key, header: l.name, m: 'skip0', align: 'right', render: (m) => formatINR(m.byLedger[l.key]) })), rupee('collected', 'Total', 'amount')] }}>
        <Columns label="Collected each month by ledger" strong={strong} fills={keys.map(fill)} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: keys.map((l) => m.byLedger[l.key]),
          tip: [['total', formatINR(m.collected)], ...(keys.length > 1 ? keys.filter((l) => m.byLedger[l.key]).map((l) => [l.name, formatINR(m.byLedger[l.key]), fill(l)]) : [])] }))} />
      </ChartCard>
      <Two>
        <ChartCard title="Profit so far" sub="Profit added up month by month" table={{ rows: d.months.map((m, i) => ({ ...m, id: m.period, run: running[i] })), columns: [MONTH, rupee('profit', 'That month'), rupee('run', 'So far', 'amount')] }}>
          <Lines label="Profit added up month by month" strong={strong} series={[{ name: 'Profit' }]} data={d.months.map((m, i) => ({ label: mon(m.period), full: periodLabel(m.period), values: [running[i]], tip: [['so far', formatINR(running[i])], ['that month', formatINR(m.profit)]] }))} />
        </ChartCard>
        <ChartCard title="Still to come" sub="Due from tomorrow if rents and loans stay as they are" table={{ rows: d.forecast.map((f) => ({ ...f, id: f.period, total: Object.values(f.byLedger).reduce((a, b) => a + b, 0) })), columns: [MONTH, ...keys.filter((l) => !l.archived).map((l) => ({ key: l.key, header: l.name, m: 'skip0', align: 'right', render: (f) => formatINR(f.byLedger[l.key]) })), rupee('total', 'Total', 'amount')] }}>
          <Columns label="Expected in the coming months" fills={keys.map(fill)} data={d.forecast.map((f) => { const v = keys.map((l) => f.byLedger[l.key]); return { label: mon(f.period), full: periodLabel(f.period), values: v, tip: [['expected', formatINR(v.reduce((a, b) => a + b, 0))], ...(keys.length > 1 ? keys.filter((l) => f.byLedger[l.key]).map((l) => [l.name, formatINR(f.byLedger[l.key]), fill(l)]) : [])] }; })} />
        </ChartCard>
      </Two>
      {keys.length > 1 && <Card><h2 className="mb-4 text-lg font-black">Where the money comes from</h2><Bars rows={[...keys].sort((a, b) => b.collected - a.collected).map((l) => ({ key: l.key, label: l.name + (l.archived ? ' (archived)' : ''), sub: pct(part(l.collected, t.collected)), value: l.collected }))} /></Card>}
    </>
  );
}

function Collections({ d, less, strong }) {
  const t = d.total; const p = d.previous;
  const spread = (list, tail) => list.filter((x) => x.amount).map((x) => ({ label: x.label, sub: `${x.count} ${tail}${x.count === 1 ? '' : 's'}`, value: x.amount }));
  return (
    <>
      <Stats>
        <StatCard label="Billed" value={formatINR(t.billed)} note="Fell due in this period" tone="neutral" />
        <StatCard label="Of that, paid" value={formatINR(t.paid)} note={`${pct(part(t.paid, t.billed))} of billed`} tone="paid" />
        <StatCard label="Average delay" value={late(t.delay)} note={p?.delay != null ? `${late(p.delay)} in the ${less}` : 'Early payments count as 0'} tone="partial" />
        <StatCard label="Overdue today" value={formatINR(d.outstanding.overdue)} note={`${formatINR(d.outstanding.total)} unpaid in all`} tone="overdue" />
      </Stats>
      <ChartCard title="Billed and paid" sub="For each month's dues, how much has been paid so far" legend={[['Paid', fillOf(0)], ['Not paid yet', 'rgb(var(--ink) / .08)']]}
        table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, rupee('billed', 'Billed'), rupee('paid', 'Paid', 'amount'), rupee('onTime', 'On time'), { key: 'rate', header: 'Paid %', align: 'right', render: (m) => pct(part(m.paid, m.billed)) }] }}>
        <Columns label="Billed and paid each month" strong={strong} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: [m.paid], target: m.billed, tip: [['paid', formatINR(m.paid)], ['billed', formatINR(m.billed)], ['of billed', pct(part(m.paid, m.billed))]] }))} />
      </ChartCard>
      <Two>
        <Card><h2 className="text-lg font-black">When people pay</h2><p className="mb-4 text-sm font-semibold text-muted">Against the due date, for months billed in this period</p><Bars rows={d.timing.some((x) => x.amount) ? spread(d.timing, 'payment') : []} /></Card>
        <Card><h2 className="text-lg font-black">How old the overdue money is</h2><p className="mb-4 text-sm font-semibold text-muted">As of today</p><Bars rows={d.outstanding.overdue ? spread(d.outstanding.ageing, 'due') : []} empty="Nothing is overdue." /></Card>
      </Two>
      <Two>
        <ChartCard title="Days money comes in" sub="Total received on each day of the month" table={{ rows: d.byDay.map((v, i) => ({ id: i + 1, v })).filter((x) => x.v), columns: [{ key: 'id', header: 'Day', m: 'title' }, rupee('v', 'Received', 'amount')] }}>
          <Columns label="Received on each day of the month" minSlot={17} data={d.byDay.map((v, i) => ({ label: String(i + 1), full: `Day ${i + 1}`, values: [v], tip: [['received', formatINR(v)]] }))} />
        </ChartCard>
        <Card><h2 className="mb-4 text-lg font-black">How people pay</h2><Bars rows={d.methods.map((m) => ({ label: METHOD[m.method] || m.method, sub: pct(part(m.amount, t.collected)), value: m.amount }))} /></Card>
      </Two>
    </>
  );
}

const SORTS = { outstanding: ['Most unpaid', (a, b) => b.outstanding - a.outstanding], delay: ['Latest payers', (a, b) => (b.delay ?? -1) - (a.delay ?? -1)], best: ['Best payers', (a, b) => (b.onTime ?? -1) - (a.onTime ?? -1) || b.paid - a.paid], paid: ['Paid the most', (a, b) => b.paid - a.paid] };
function People({ d }) {
  const [sort, setSort] = useState('outstanding');
  const names = Object.fromEntries(d.ledgers.map((l) => [l.key, l.name]));
  return (
    <>
      <PaymentRecord d={d} />
      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-black">Everyone</h2><Select aria-label="Sort people by" value={sort} onChange={(e) => setSort(e.target.value)} options={Object.entries(SORTS).map(([value, [label]]) => ({ value, label }))} /></div>
        <Table rows={[...d.people].sort(SORTS[sort][1]).map((p) => ({ ...p, id: p.link }))} empty="Nobody was billed in this period." columns={[
          { key: 'name', header: 'Name', m: 'title', render: (p) => <Link className="font-extrabold text-ink underline" to={p.link}>{p.name}</Link> },
          { key: 'where', header: 'Ledger', m: 'plain', render: (p) => names[p.ledger] + (p.unitName ? `, ${p.unitName}` : '') },
          rupee('paid', 'Paid', 'amount'), rupee('billed', 'Billed'),
          { key: 'onTime', header: 'On time', align: 'right', render: (p) => pct(p.onTime) }, { key: 'delay', header: 'Average delay', align: 'right', render: (p) => late(p.delay) }, rupee('outstanding', 'Unpaid today', 'skip0')]} />
      </Card>
    </>
  );
}

function Lending({ d, strong }) {
  const active = d.loans.filter((l) => l.status === 'ACTIVE'); const add = (f) => active.reduce((s, l) => s + f(l), 0);
  const lent = add((l) => l.principal); const interest = add((l) => l.interest);
  const by = Object.values(active.reduce((o, l) => ({ ...o, [l.link]: { key: l.link, label: l.name, to: l.link, value: (o[l.link]?.value ?? 0) + l.principal } }), {})).sort((a, b) => b.value - a.value);
  return (
    <>
      <Stats>
        <StatCard label="Money lent out" value={formatINR(lent)} note={`${active.length} active loan${active.length === 1 ? '' : 's'}`} tone="neutral" />
        <StatCard label="Interest a month" value={formatINR(interest)} note="On active loans" tone="paid" />
        <StatCard label="Yearly rate" value={lent ? `${Math.round((interest * 1200 / lent) * 10) / 10}%` : '—'} note="Yearly interest ÷ money lent" tone="partial" />
        <StatCard label="Interest received" value={formatINR(d.loans.reduce((s, l) => s + l.earned, 0))} note="Since each loan began" tone="paid" />
      </Stats>
      <Two>
        <Card><h2 className="text-lg font-black">Who has your money</h2><p className="mb-4 text-sm font-semibold text-muted">Principal on active loans today</p><Bars rows={by.map((b) => ({ ...b, sub: pct(b.value / lent) }))} empty="No active loans." /></Card>
        <ChartCard title="Lent and returned" sub="Principal, by month" legend={[['Lent', fillOf(0)], ['Returned', fillOf(2)]]} table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, rupee('lent', 'Lent', 'amount'), rupee('returned', 'Returned')] }}>
          <Columns label="Principal lent and returned each month" strong={strong} fills={[fillOf(0), fillOf(2)]} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: [m.lent, m.returned], tip: [['lent', formatINR(m.lent), fillOf(0)], ['returned', formatINR(m.returned), fillOf(2)]] }))} />
        </ChartCard>
      </Two>
      <Card><h2 className="mb-4 text-lg font-black">Every loan</h2>
        <Table rows={d.loans} empty="No loans yet." columns={[
          { key: 'name', header: 'Borrower', m: 'title', render: (l) => <Link className="font-extrabold text-ink underline" to={l.link}>{l.name}</Link> },
          { key: 'status', header: 'Status', m: 'pill', render: (l) => <StatusPill status={l.status === 'ACTIVE' ? 'Active' : 'Closed'} /> }, { key: 'start', header: 'Since', render: (l) => formatDate(l.start) }, rupee('principal', 'Principal', 'amount'), rupee('interest', 'Interest a month'),
          { key: 'rate', header: 'Yearly rate', align: 'right', render: (l) => (l.rate == null ? '—' : `${Math.round(l.rate * 1000) / 10}%`) }, rupee('earned', 'Received'), rupee('outstanding', 'Unpaid', 'skip0')]} /></Card>
    </>
  );
}

function Property({ d, strong }) {
  const full = d.units.filter((u) => u.tenant); const lost = d.units.filter((u) => !u.tenant).reduce((s, u) => s + u.rent, 0);
  return (
    <>
      <Stats>
        <StatCard label="Occupied" value={`${full.length} of ${d.units.length}`} note={`${pct(part(full.length, d.units.length))} in use`} tone="paid" />
        <StatCard label="Lost to vacancy" value={formatINR(lost)} note="A month, at the usual rent" tone="overdue" />
        <StatCard label="Usual rent, all units" value={formatINR(d.units.reduce((s, u) => s + u.rent, 0))} note="A month, if every unit is let" tone="neutral" />
        <StatCard label="Advances held" value={formatINR(d.advancesHeld)} note="Owed back, not income" tone="advance" />
      </Stats>
      <ChartCard title="Units in use" sub="At the end of each month" legend={[['Let', fillOf(0)], ['Vacant', 'rgb(var(--ink) / .08)']]} table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, { key: 'occupied', header: 'Let', m: 'amount', align: 'right' }, { key: 'units', header: 'Units', align: 'right' }] }}>
        <Columns label="Units in use at the end of each month" format={(v) => (Number.isInteger(v) ? v : '')} strong={strong} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: [m.occupied], target: m.units, tip: [['let', m.occupied], ['units', m.units]] }))} />
      </ChartCard>
      <Card><h2 className="text-lg font-black">What each unit brought in</h2><p className="mb-4 text-sm font-semibold text-muted">Collected in this period</p>
        <Bars rows={[...d.units].sort((a, b) => b.collected - a.collected).slice(0, 12).map((u) => ({ key: u.id, label: u.name, to: u.link, sub: u.tenant ?? 'Vacant', value: u.collected }))} empty="No units yet." /></Card>
      <Card><h2 className="mb-4 text-lg font-black">Every unit</h2>
        <Table rows={d.units} empty="No units yet." columns={[
          { key: 'name', header: 'Unit', m: 'title', render: (u) => (u.link ? <Link className="font-extrabold text-ink underline" to={u.link}>{u.name}</Link> : <b>{u.name}</b>) },
          { key: 'status', header: 'Status', m: 'pill', render: (u) => <StatusPill status={u.tenant ? 'Occupied' : 'VACANT'} /> },
          { key: 'tenant', header: 'Tenant', m: 'strong', render: (u) => u.tenant ?? '—' }, { key: 'place', header: 'Place', m: 'plain', render: (u) => `${u.ledgerName}, ${u.place}` },
          { key: 'since', header: 'Since', render: (u) => (u.since ? formatDate(u.since) : '—') }, rupee('rent', 'Usual rent'), rupee('collected', 'Collected', 'amount')]} /></Card>
    </>
  );
}

function Costs({ d, less, strong, all }) {
  const t = d.total; const p = d.previous; const spent = d.ledgers.filter((l) => l.expenses).sort((a, b) => b.expenses - a.expenses); const debt = all && d.months.some((m) => m.owed);
  return (
    <>
      <Stats>
        <StatCard label="Expenses" value={formatINR(t.expenses)} note={change(t.expenses, p?.expenses, less) ?? `${d.expenses.length} entries`} tone="partial" />
        <StatCard label="Of what you collect" value={pct(part(t.expenses, t.collected))} note="Spent on running costs" tone="neutral" />
        <StatCard label="Advance kept" value={formatINR(t.advanceKept)} note="Counted in profit" tone="advance" />
        <StatCard label="Principal written off" value={formatINR(t.writtenOff)} note="Taken off profit" tone="overdue" />
      </Stats>
      <Two>
        <ChartCard title="Expenses each month" table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, rupee('expenses', 'Expenses', 'amount')] }}>
          <Columns label="Expenses each month" strong={strong} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: [m.expenses], tip: [['spent', formatINR(m.expenses)]] }))} />
        </ChartCard>
        <ChartCard title="Profit each month" sub="A dashed bar below the line is a loss" table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, rupee('collected', 'Collected'), rupee('advanceKept', 'Advance kept', 'skip0'), rupee('expenses', 'Expenses', 'skip0'), rupee('writtenOff', 'Written off', 'skip0'), rupee('profit', 'Profit', 'amount')] }}>
          <Columns label="Profit each month" strong={strong} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: [m.profit], tip: [['profit', formatINR(m.profit)], ['collected', formatINR(m.collected)], ['spent', formatINR(m.expenses)]] }))} />
        </ChartCard>
      </Two>
      <Two>
        <Card><h2 className="mb-4 text-lg font-black">Biggest expenses</h2><Bars rows={d.expenses.slice(0, 10).map((e, i) => ({ key: i, label: e.name, sub: `${e.ledger}, ${formatDate(e.date)}`, value: e.amount }))} empty="No expenses in this period." /></Card>
        <Card><h2 className="mb-4 text-lg font-black">Expenses by ledger</h2><Bars rows={spent.map((l) => ({ key: l.key, label: l.name, sub: `${pct(part(l.expenses, l.collected))} of what it collected`, value: l.expenses }))} empty="No expenses in this period." /></Card>
      </Two>
      {debt && <ChartCard title="Money I owe" sub="What was left to repay at the end of each month" table={{ rows: d.months.map((m) => ({ ...m, id: m.period })), columns: [MONTH, rupee('owed', 'Owed', 'amount')] }}>
        <Lines label="Money owed at the end of each month" strong={strong} series={[{ name: 'Owed' }]} data={d.months.map((m) => ({ label: mon(m.period), full: periodLabel(m.period), values: [m.owed], tip: [['owed', formatINR(m.owed)]] }))} />
      </ChartCard>}
    </>
  );
}

const VIEWS = { summary: ['Summary', Summary], collections: ['Collections', Collections], people: ['People', People], lending: ['Lending', Lending], property: ['Property', Property], costs: ['Costs and profit', Costs] };

export default function AnalyticsPage() {
  const [q, setQ] = useSearchParams();
  const [d, setD] = useState(null);
  const [order, setOrder] = useState(null); // every ledger, so each keeps its shade when filtered
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const { NOW, RANGES } = periods();
  const range = RANGES[q.get('range')] ? q.get('range') : '12'; const ledger = q.get('ledger') || '';
  const from = range === 'custom' ? q.get('from') || addMonths(NOW, -11) : RANGES[range][1]; const to = range === 'custom' ? q.get('to') || NOW : RANGES[range][2];
  const query = new URLSearchParams({ ...(from && { from }), to, ...(ledger && { ledger }) }).toString();
  const set = (changes) => { const next = new URLSearchParams(q); Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k))); setQ(next, { replace: true }); };
  useEffect(() => { api.getAllCategories().then((c) => setOrder([{ value: '', label: 'All ledgers' }, { value: 'lending', label: 'Lending' }, ...c.sort((a, b) => a.id - b.id).map((x) => ({ value: `category:${x.id}`, label: x.name + (x.archived ? ' (archived)' : '') }))])).catch((e) => setError(e.message)); }, []);
  useEffect(() => {
    let live = true;
    setBusy(true); setError('');
    api.getAnalytics(query).then((r) => live && setD(r)).catch((e) => live && setError(e.message)).finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [query]);
  const views = Object.keys(VIEWS).filter((v) => !(v === 'lending' && ledger.startsWith('category')) && !(v === 'property' && ledger === 'lending'));
  const view = views.includes(q.get('view')) ? q.get('view') : 'summary'; const View = VIEWS[view][1];
  const n = d?.months.length; const less = n === 1 ? 'month before' : `${n} months before`;
  const save = async () => { setError(''); try { await api.exportAnalytics(query); } catch (e) { setError(e.message); } };
  return (
    <div className="space-y-6">
      <ChartDefs />
      <PageHeader inline title="Analytics" sub={d ? `${periodLabel(d.from)} to ${d.end === todayIST() ? 'today' : periodLabel(d.to)}` : 'How your money is doing'}><Button variant="secondary" onClick={save}>Export</Button></PageHeader>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <Select aria-label="Period" value={range} onChange={(e) => set({ range: e.target.value, ...(e.target.value === 'custom' && { from: d && [d.from, addMonths(d.to, -59)].sort()[1], to: d?.to }) })} options={Object.entries(RANGES).map(([value, [label]]) => ({ value, label }))} />
        {range === 'custom' && <div className="grid grid-cols-2 gap-3"><Field aria-label="From month" type="month" max={to} value={from} onChange={(e) => e.target.value && set({ from: e.target.value })} /><Field aria-label="To month" type="month" min={from} max={NOW} value={to} onChange={(e) => e.target.value && set({ to: e.target.value })} /></div>}
        {order?.length > 2 && <Chips options={order} value={ledger} onChange={(v) => set({ ledger: v })} />}
      </div>
      <ErrorNote>{error}</ErrorNote>
      <nav aria-label="Analytics sections" className="tabs">{views.map((v) => <button key={v} ref={v === view ? showTab : undefined} type="button" aria-current={v === view ? 'page' : undefined} onClick={() => set({ view: v === 'summary' ? '' : v })}>{VIEWS[v][0]}</button>)}</nav>
      {!d || !order ? !error && <Loading /> : <div key={view} className="space-y-6 transition-opacity" style={busy ? { opacity: 0.5 } : undefined} aria-busy={busy}><View d={{ ...d, order: order.slice(1).map((o) => o.value) }} less={less} strong={d.to === NOW ? n - 1 : undefined} all={!ledger} /></div>}
      {d && <p className="text-sm font-semibold text-muted">Only what is recorded here is counted. Principal, advances you hold and credit are not income. {d.previous && d.end === todayIST() ? `The ${less} stop at ${formatDate(d.previous.end)}, so the comparison covers the same number of days in the last month.` : !d.previous ? 'Your records do not go back far enough to compare with an earlier period.' : ''}</p>}
    </div>
  );
}
