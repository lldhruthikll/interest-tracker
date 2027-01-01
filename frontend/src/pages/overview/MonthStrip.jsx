import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, Modal } from '../../components/ui';
import { formatINR, formatDate, todayIST } from '../../lib/format';

const stateOf = (i) => (i.paid >= i.amount ? 'paid' : i.date < todayIST() ? 'late' : i.date === todayIST() ? 'today' : 'coming');
const LABEL = { paid: 'Paid', late: 'Late', today: 'Due today', coming: 'Coming' };
const TONE = { paid: 'paid', late: 'overdue', today: 'due', coming: 'neutral' };
const total = (l) => l.reduce((t, i) => t + i.amount, 0);

// The month day by day: one bar per due, as tall as its amount. Busy days (over 6 dues) show one bar per state.
export default function MonthStrip({ items, name, days }) {
  const [day, setDay] = useState(null);
  const today = Number(todayIST().slice(8));
  const byDay = Array.from({ length: days }, (_, i) => items.filter((x) => Number(x.date.slice(8)) === i + 1));
  const top = Math.max(...byDay.map(total), 1);
  const marks = [1, 5, 10, 15, 20, 25, days].filter((d) => Math.abs(d - today) > 3);
  const bars = (list) => (list.length <= 6 ? list.map((i) => [stateOf(i), i.amount])
    : Object.keys(LABEL).map((s) => [s, total(list.filter((i) => stateOf(i) === s))]).filter(([, a]) => a));
  return (
    <Card className="flex flex-col">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3"><h2 className="text-lg font-black">{name}</h2>
        <p className="text-sm font-semibold text-muted"><b className="font-black text-ink tabnum">{formatINR(items.reduce((t, i) => t + Math.min(i.paid, i.amount), 0))}</b> of {formatINR(total(items))} collected</p></div>
      <div className="strip" style={{ gridTemplateColumns: `repeat(${days}, 1fr)`, '--now': `${((today - 0.5) / days) * 100}%` }}>
        {byDay.map((list, i) => {
          const d = i + 1;
          return (
            <button key={d} type="button" disabled={!list.length} onClick={() => setDay(list)} className={`strip-day ${d === today ? 'is-now' : ''}`} style={{ '--d': d }}
              aria-label={list.length ? `${formatDate(list[0].date)}: ${list.length} due` : undefined} aria-hidden={!list.length || undefined}>
              {bars(list).map(([s, a], k) => <span key={k} className={`strip-bar is-${s}`} style={{ height: `max(7px, ${(a / top) * 78}%)` }} />)}
              {(d === today || marks.includes(d)) && <i>{d === today ? 'Today' : d}</i>}
            </button>
          );
        })}
      </div>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-muted">{Object.entries(LABEL).map(([k, v]) => <span key={k} className="flex items-center gap-1.5"><span className={`strip-bar is-${k} !h-3.5 !w-2.5`} />{v}</span>)}</p>
      <Modal open={!!day} title={day ? formatDate(day[0].date) : ''} onClose={() => setDay(null)}>
        <ul className="space-y-2">{day?.map((i, k) => (
          <li key={k} className="glass-in flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3">
            <span className="min-w-0"><Link to={i.link} className="font-extrabold hover:underline">{i.title}</Link><span className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-semibold text-muted">{i.ledgerName}<span className={`pill tone-${TONE[stateOf(i)]}`}>{LABEL[stateOf(i)]}</span></span></span>
            <b className="shrink-0 font-black tabnum">{formatINR(i.amount)}</b>
          </li>))}</ul>
      </Modal>
    </Card>
  );
}
