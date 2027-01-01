import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { Button, Card, Loading, ErrorNote, PageHeader, Modal, WhatsAppButton } from '../../components/ui';
import { amountsHidden, addMonths, formatINR, formatDate, periodLabel, todayIST } from '../../lib/format';

import { PAYMENTS_CHANGED, lateText, sumOf, toRows } from '../../lib/collect';
import { CountUp, showMonth } from '../../lib/motion';
import MonthStrip from './MonthStrip';
import { ChartDefs, Swatch, fillOf, niceStep, short } from '../../components/charts';

const ledgerPath = (key) => (key === 'lending' ? '/lending' : `/c/${key.split(':')[1]}`);


// On the chart, "Lending" alone reads like money lent out; what it counts is interest received.
const chartName = (l) => (l.key === 'lending' ? 'Lending interest' : l.name);

const toNewest = (el) => showMonth(el, 11); // phones: open on this month, scroll back for older ones

function TrendChart({ trend, ledgers }) {
  const [hover, setHover] = useState(null);
  // left axis gutter, right gutter (average label), plot width, plot height, room for the current-month label
  const L = 52, R = 70, W = 1000, H = 150, TOP = 22;
  const n = trend.length;
  const slot = (W - L - R) / Math.max(n, 1);
  const barW = Math.min(24, slot - 8);
  const totals = trend.map((t) => ledgers.reduce((s, l) => s + (t.byLedger[l.key] || 0), 0));
  const max = Math.max(...totals, 0);
  const step = max > 0 ? niceStep(max) : 1000;
  const top = step * 4;
  const yOf = (v) => TOP + H - (v / top) * H;
  const xOf = (i) => L + i * slot + (slot - barW) / 2;
  const avg = n ? totals.reduce((a, b) => a + b, 0) / n : 0;
  const last = n - 1;
  const tip = hover === null ? null : trend[hover];

  return (
    <>
      <ChartDefs />
      <div ref={toNewest} className="bars glass-in w-full overflow-x-auto rounded-3xl p-3" onPointerLeave={() => setHover(null)}>
        <div className="relative min-w-[860px] md:min-w-[420px]">
        <svg viewBox={`0 0 ${W} ${TOP + H + 24}`} className="h-[170px] w-full md:h-[210px]" role="img"
          aria-label={`Money received per month for the last ${n} months, stacked by ledger. Average ${formatINR(Math.round(avg))}.`}>
          {[0, 1, 2, 3, 4].map((k) => (
            <g key={k}>
              <line x1={L} y1={yOf(k * step)} x2={W - R} y2={yOf(k * step)} style={{ stroke: 'var(--c-grid)' }} strokeWidth={1} />
              <text x={L - 8} y={yOf(k * step) + 3.5} textAnchor="end" fontSize={10} fontWeight={600} style={{ fill: 'rgb(var(--muted))' }}>{short(k * step)}</text>
            </g>
          ))}
          {trend.map((t, i) => {
            const x = xOf(i);
            let y = TOP + H;
            const h = (totals[i] / top) * H;
            const r = Math.min(4, h); // rounded data-end, square at the baseline
            return (
              <g key={t.period} opacity={hover !== null && hover !== i ? 0.45 : 1}>
                <clipPath id={`bar-${i}`}>
                  <path d={`M${x},${TOP + H} V${TOP + H - h + r} Q${x},${TOP + H - h} ${x + r},${TOP + H - h} H${x + barW - r} Q${x + barW},${TOP + H - h} ${x + barW},${TOP + H - h + r} V${TOP + H} Z`} />
                </clipPath>
                <g className="grow-y" style={{ '--i': i }}><g clipPath={`url(#bar-${i})`}>
                  {ledgers.map((l, li) => {
                    const sh = ((t.byLedger[l.key] || 0) / top) * H;
                    y -= sh;
                    return sh > 0 ? <rect key={l.key} x={x} y={y} width={barW} height={sh} style={{ fill: fillOf(li), stroke: 'rgb(var(--base))' }} strokeWidth={2} /> : null;
                  })}
                </g></g>
                {i === last && h > 0 && (
                  <g className="grow-end" style={{ '--i': i }}>
                    <rect x={x - 3} y={TOP + H - h - 3} width={barW + 6} height={h + 3} rx={6} fill="none" style={{ stroke: 'rgb(var(--ink))' }} strokeWidth={1.5} />
                    <text x={x + barW / 2} y={TOP + H - h - 9} textAnchor="middle" fontSize={11} fontWeight={800} style={{ fill: 'rgb(var(--ink))' }}>{short(totals[i])}</text>
                  </g>
                )}
                <text x={x + barW / 2} y={TOP + H + 16} textAnchor="middle" fontSize={10} fontWeight={i === last ? 800 : 600}
                  style={{ fill: i === last ? 'rgb(var(--ink))' : 'rgb(var(--muted))' }}>{periodLabel(t.period).slice(0, 3)}</text>
                {/* hit target: the whole column, bigger than the bar */}
                <rect x={L + i * slot} y={0} width={slot} height={TOP + H + 24} fill="transparent" tabIndex={0}
                  aria-label={`${periodLabel(t.period)}: ${formatINR(totals[i])}`}
                  onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
              </g>
            );
          })}
          {avg > 0 && (
            <g pointerEvents="none" className="grow-end" style={{ '--i': last }}>
              <line x1={L} y1={yOf(avg)} x2={W - R} y2={yOf(avg)} style={{ stroke: 'rgb(var(--ink) / .7)' }} strokeWidth={1.5} strokeDasharray="5 4" />
              <text x={W - R + 6} y={yOf(avg) + 3.5} textAnchor="start" fontSize={10} fontWeight={700} style={{ fill: 'rgb(var(--ink))' }}>avg {short(Math.round(avg))}</text>
            </g>
          )}
        </svg>
        {tip && (
          <div role="status" className="glass-pop pointer-events-none absolute top-2 z-10 min-w-[170px] rounded-2xl px-3.5 py-3 text-sm shadow-lg"
            // beside the bar, never over it: right of it in the first half, left of it in the second
            style={hover < n / 2 ? { left: `${((xOf(hover) + barW + 14) / W) * 100}%` } : { right: `${(1 - (xOf(hover) - 14) / W) * 100}%` }}>
            <div className="font-extrabold">{periodLabel(tip.period)}</div>
            <div className="text-lg font-black tabnum">{formatINR(totals[hover])} received</div>
            {tip.earlier > 0 && (
              <div className="text-xs font-semibold text-muted">
                <span className="tabnum">{formatINR(totals[hover] - tip.earlier)}</span> for {periodLabel(tip.period).slice(0, 3)} · <span className="tabnum">{formatINR(tip.earlier)}</span> for earlier months
              </div>
            )}
            <div className="mb-1.5" />
            {ledgers.map((l, li) => (
              <div key={l.key} className="flex items-center gap-2 py-0.5">
                <Swatch fill={fillOf(li)} />
                <span className="font-black tabnum">{formatINR(tip.byLedger[l.key] || 0)}</span>
                <span className="truncate font-semibold text-muted">{chartName(l)}</span>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm font-bold text-muted">
        {ledgers.map((l, i) => (
          <span key={l.key} className="flex items-center gap-1.5"><Swatch fill={fillOf(i)} /> {chartName(l)}</span>
        ))}
        <span className="flex items-center gap-1.5"><svg width="18" height="6" aria-hidden="true"><line x1="0" y1="3" x2="18" y2="3" style={{ stroke: 'rgb(var(--ink) / .7)' }} strokeWidth="1.5" strokeDasharray="5 4" /></svg> 12-month average</span>
      </div>
    </>
  );
}

function ItemList({ title, items, empty }) {
  return (
    <Card>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-black">{title}</h2>
        <span className="text-sm font-extrabold text-muted">{items.length}</span>
      </div>
      {items.length === 0 ? <p className="py-6 text-center font-bold text-muted">{empty}</p> : (
        <ul className="max-h-80 space-y-3 overflow-y-auto p-1">
          {items.map((i, k) => (
            <li key={k} className="glass-in flex items-center justify-between gap-3 rounded-2xl p-3.5">
              <div className="min-w-0">
                <Link to={i.link} className="block font-extrabold hover:underline sm:truncate">{i.title}</Link>
                <p className="text-sm font-semibold text-muted">{i.ledgerName} · {i.date === todayIST() ? 'Due today' : formatDate(i.date)}</p>
              </div>
              <span className="flex shrink-0 flex-col items-end gap-1.5">
                <span className="font-black tabnum">{formatINR(i.amount)}</span>
                <WhatsAppButton whatsapp={i.whatsapp} className="!px-3 !py-1 text-sm" aria-label={`Remind ${i.title} on WhatsApp`}>WhatsApp</WhatsAppButton>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}


const MARK = { paid: 'bg-ink', partial: 'bg-muted', overdue: 'border-2 border-dashed border-ink', advance: 'border-2 border-ink', neutral: 'bg-ink/20' };
const CARDS_KEY = 'finledger-cards';
const DEFAULT = ['received', 'total', 'expenses', 'pending', 'overdue', 'back', 'kept', 'lent', 'owe'];
const readCards = () => { try { const c = JSON.parse(localStorage.getItem(CARDS_KEY)); return Array.isArray(c) ? c.filter((k) => DEFAULT.includes(k)) : DEFAULT; } catch { return DEFAULT; } };

// Mounted only while open, so it never shows another figure's rows.
function Breakdown({ card, month, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.getBreakdown(card.key, month).then(setRows).catch((e) => setError(e.message)); }, [card.key, month]);
  return (
    <Modal open title={card.label} onClose={onClose}>
      <ErrorNote>{error}</ErrorNote>
      {!rows ? !error && <Loading /> : (
        <ul className="space-y-2">
          {rows.map((r, i) => <li key={i} className="glass-in flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3"><span className="min-w-0"><b className="font-extrabold">{r.name}</b><span className="block text-sm font-semibold text-muted">{r.note}</span></span><b className="shrink-0 font-black tabnum">{formatINR(r.amount)}</b></li>)}
          {!rows.length && <li className="py-4 text-center font-bold text-muted">Nothing here.</li>}
          <li className="flex justify-between px-3.5 py-2 text-lg font-black"><span>Total</span><span data-total className="tabnum">{formatINR(card.value)}</span></li>
        </ul>
      )}
    </Modal>
  );
}

function ChooseCards({ open, cards, shown, setShown, onClose }) {
  const up = (k) => { const a = [...shown], i = a.indexOf(k); [a[i - 1], a[i]] = [a[i], a[i - 1]]; setShown(a); };
  return (
    <Modal open={open} title="Choose cards" onClose={onClose}>
      <p className="mb-3 text-sm font-semibold text-muted">Tick what you want to see. The arrow moves a card up.</p>
      <ul className="space-y-2">
        {[...shown, ...DEFAULT.filter((k) => !shown.includes(k))].map((k) => (
          <li key={k} className="glass-in flex min-h-[52px] items-center gap-3 rounded-2xl px-3.5 py-1.5">
            <label className="flex flex-1 items-center gap-3 font-semibold"><input type="checkbox" className="h-[22px] w-[22px] accent-ink" checked={shown.includes(k)} onChange={(e) => setShown(e.target.checked ? [...shown, k] : shown.filter((x) => x !== k))} />{cards[k].label}</label>
            {shown.indexOf(k) > 0 && <button type="button" className="btn !p-2" aria-label={`Move ${cards[k].label} up`} onClick={() => up(k)}>↑</button>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export default function OverviewPage() {
  const [data, setData] = useState(null);
  const [month, setMonth] = useState([]); // every due of this month, for the strip and the progress bars
  const [error, setError] = useState('');
  const [shown, setShownState] = useState(readCards);
  const [choosing, setChoosing] = useState(false);
  const [card, setCard] = useState(null);
  const setShown = (s) => { setShownState(s); try { localStorage.setItem(CARDS_KEY, JSON.stringify(s)); } catch { /* storage unavailable */ } };
  const exportAll = async () => { setError(''); try { await api.exportAll(); } catch (e) { setError(e.message); } };
  const p = todayIST().slice(0, 7);
  const days = new Date(Number(p.slice(0, 4)), Number(p.slice(5)), 0).getDate();
  const load = useCallback(() => Promise.all([api.getOverview(), api.getCalendar(`${p}-01`, `${p}-${days}`)])
    .then(([d, c]) => { setData(d); setMonth(c); setError(''); }).catch((e) => setError(e.message)), [p, days]);
  useEffect(() => { load(); window.addEventListener(PAYMENTS_CHANGED, load); return () => window.removeEventListener(PAYMENTS_CHANGED, load); }, [load]);

  if (!data) return error ? <ErrorNote>{error}</ErrorNote> : <Loading />;
  const { ledgers, totals, collectedTotal, expenses, owedBack, trend, upcoming, lentOut, debts } = data;
  const rows = toRows(data);
  const late = rows.filter((r) => r.late > 0).length;
  const before = trend.at(-2);
  const beforeSum = before ? Object.values(before.byLedger).reduce((a, b) => a + b, 0) : 0;
  const gap = totals.received - beforeSum;
  const cards = {
    received: ['Received', totals.received, before ? `${formatINR(Math.abs(gap))} ${gap < 0 ? 'below' : 'above'} all of ${periodLabel(addMonths(data.month, -1)).slice(0, 3)}` : 'Payments received this month', 'paid'],
    total: ['Total collected', collectedTotal, `${formatINR(collectedTotal - expenses.total)} after expenses`, 'paid'],
    expenses: ['Expenses', expenses.total, `${formatINR(expenses.thisMonth)} this month`, 'partial'],
    pending: ['Pending', totals.pending, 'Due up to today, unpaid', 'partial'],
    overdue: ['Overdue', totals.overdue, 'Past due date, unpaid', 'overdue'],
    back: ['Owed back (not income)', owedBack.advances + owedBack.credit, `Advances ${formatINR(owedBack.advances)} · Credit ${formatINR(owedBack.credit)}`, 'advance'],
    kept: ['Advance retained', totals.advanceRetained, 'Kept from advances this month', 'neutral'],
    lent: ['Money lent out', lentOut, 'Principal on active loans', 'neutral'],
    owe: ['I still owe', debts.owed, `Repaid ${formatINR(debts.repaidThisMonth)} this month`, 'advance'],
  };
  for (const k of DEFAULT) { const [label, value, note, tone] = cards[k]; cards[k] = { key: k, label, value, note, tone }; }

  return (
    <div className="space-y-6">
      <PageHeader inline title="Overview" sub={`All ledgers · ${periodLabel(data.month)}`}>
        <Button variant="secondary" onClick={exportAll}>Export all</Button>
        <Button className="!hidden md:!inline-flex" onClick={() => window.dispatchEvent(new Event('payments:record'))}>Record payment</Button>
      </PageHeader>
      <ErrorNote>{error}</ErrorNote>

      <div className="grid gap-5 lg:grid-cols-[1.6fr_1fr] [&>*]:min-w-0">
        <MonthStrip items={month} days={days} name={periodLabel(data.month)} />
        <Card>
          <div className="flex items-baseline justify-between gap-3"><h2 className="text-lg font-black">To collect today</h2><b className="font-black tabnum">{formatINR(sumOf(rows))}</b></div>
          <p className="mb-3 text-sm font-semibold text-muted">{rows.length - late} due today, {late} late</p>
          <ul className="space-y-2.5">
            {rows.slice(0, 3).map((r) => (
              <li key={r.link} className="glass-in flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl p-3.5">
                <div className="min-w-0 grow basis-32"><Link to={r.link} className="break-words font-extrabold hover:underline">{r.name}</Link>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-muted">{r.ledgerName}{r.unitName ? `, ${r.unitName}` : ''}<span className={`pill whitespace-nowrap !py-0.5 !text-[13px] ${r.late > 0 ? 'tone-overdue' : 'tone-due'} ${r.late > 14 ? '!border-[2.5px]' : ''}`}>{lateText(r.late)}</span></p></div>
                <b className="ml-auto font-black tabnum">{formatINR(r.amount)}</b>
              </li>
            ))}
            {!rows.length && <li className="py-6 text-center font-bold text-muted">Everything due so far is paid.</li>}
          </ul>
          {rows.length > 0 && <Link to="/collect" className="btn-primary mt-3 w-full">Start collecting{rows.length > 3 ? ` (${rows.length})` : ''}</Link>}
        </Card>
      </div>

      <section>
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-black">Figures</h2><Button variant="secondary" className="!px-4 !py-2.5 text-sm" onClick={() => setChoosing(true)}>Choose cards</Button></div>
        <div className="stats grid grid-cols-2 gap-4 lg:grid-cols-3">
          {shown.map((k) => { const c = cards[k]; return (
            <button key={k} type="button" data-card={k} onClick={() => setCard(c)} className="glass min-w-0 rounded-3xl p-4 text-left transition active:scale-[.98]">
              <span className="mb-1.5 flex items-start gap-2 text-[13px] font-semibold uppercase text-muted"><span aria-hidden="true" className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-sm ${MARK[c.tone]}`} />{c.label}</span>
              <span className={`block break-words text-lg font-extrabold tabnum sm:text-xl ${formatINR(c.value).length > 12 ? 'max-sm:!text-[13px] max-sm:!leading-7' : ''}`}><CountUp>{formatINR(c.value)}</CountUp></span>
              <span className="mt-1 block text-[13px] font-medium text-muted">{c.note}</span>
            </button>
          ); })}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {ledgers.map((l, i) => {
          const own = month.filter((m) => m.ledgerKey === l.key), all = own.reduce((t, m) => t + m.amount, 0), got = own.reduce((t, m) => t + Math.min(m.paid, m.amount), 0);
          return (
            <Link key={l.key} to={ledgerPath(l.key)} className="glass block rounded-xl3 p-5 transition-transform hover:-translate-y-0.5">
              <h2 className="mb-3 flex items-center gap-2 text-lg font-black"><Swatch fill={fillOf(i)} />{l.name}</h2>
              <p className="mb-1.5 flex justify-between text-sm font-semibold text-muted"><span className="tabnum">{formatINR(got)} of {formatINR(all)}</span><span>{all ? Math.floor((got / all) * 100) : 0}%</span></p>
              <div className="mb-3 h-[7px] overflow-hidden rounded-full bg-ink/10"><div className="h-full grow-x rounded-full bg-ink transition-[width] duration-500" style={{ width: `${all ? (got / all) * 100 : 0}%` }} /></div>
              <dl className="grid grid-cols-2 [&>:last-child:nth-child(odd)]:col-span-2 gap-2 text-sm">
                {[['Received', l.received, 'paid'], ['Pending', l.pending, 'partial'], ['Overdue', l.overdue, 'overdue'], ...(l.key === 'lending' ? [] : [['Advance retained', l.advanceRetained, 'neutral']])].map(([k, v, tone]) => (
                  <div key={k} className={`tone-${tone} rounded-2xl px-3 py-2`}><dt className="text-[13px] font-extrabold">{k}</dt><dd className="font-black tabnum">{formatINR(v)}</dd></div>
                ))}
              </dl>
            </Link>
          );
        })}
        <Link to="/owe" className="glass block rounded-xl3 p-5 transition-transform hover:-translate-y-0.5">
          <h2 className="mb-3 text-lg font-black">Money I owe</h2>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <div className="tone-overdue rounded-2xl px-3 py-2"><dt className="text-[13px] font-extrabold">Still owed</dt><dd className="font-black tabnum">{formatINR(debts.owed)}</dd></div>
            <div className="tone-paid rounded-2xl px-3 py-2"><dt className="text-[13px] font-extrabold">Repaid this month</dt><dd className="font-black tabnum">{formatINR(debts.repaidThisMonth)}</dd></div>
          </dl>
          {debts.people.length > 0 && <ul className="mt-3 space-y-1 text-sm font-semibold">{debts.people.map((d) => <li key={d.id} className="flex justify-between gap-3"><span className="truncate">{d.name}</span><span className="tabnum">{formatINR(d.left)} left</span></li>)}</ul>}
        </Link>
      </div>

      <Card>
        <h2 className="text-lg font-black">Money received each month</h2>
        <p className="mb-3 text-sm font-semibold text-muted">Interest and rent you collected, counted in the month it was paid</p>
        <TrendChart trend={trend} ledgers={ledgers} />
      </Card>
      <ItemList title="Upcoming (next 7 days)" items={upcoming.filter((u) => u.date > todayIST())} empty="Nothing due in the next 7 days." />

      {card && <Breakdown card={card} month={data.month} onClose={() => setCard(null)} />}
      <ChooseCards open={choosing} cards={cards} shown={shown} setShown={setShown} onClose={() => setChoosing(false)} />
    </div>
  );
}
