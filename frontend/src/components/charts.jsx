// Charts in plain SVG, in the app's greys. Numbers are drawn at real size; wide charts scroll sideways and open on the newest month.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Table } from './ui';
import { amountsHidden, formatINR } from '../lib/format';

// One fill per ledger: three greys, then the same greys with a hatch so adjacent series stay distinguishable.
const FILLS = ['rgb(var(--c1))', 'rgb(var(--c2))', 'rgb(var(--c3))', 'url(#hatch-1)', 'url(#hatch-2)', 'url(#hatch-3)'];
export const fillOf = (i) => FILLS[i % FILLS.length];
export function ChartDefs() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden="true">
      <defs>
        {[1, 2, 3].map((n) => (
          <pattern key={n} id={`hatch-${n}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" style={{ fill: `rgb(var(--c${n}))` }} />
            <line x1="0" y1="0" x2="0" y2="6" strokeWidth="2.5" style={{ stroke: 'rgb(var(--base))' }} />
          </pattern>
        ))}
      </defs>
    </svg>
  );
}
export const Swatch = ({ fill }) => (
  <svg width="14" height="14" aria-hidden="true" className="shrink-0 rounded-sm"><rect width="14" height="14" style={{ fill }} stroke="rgb(var(--ink) / .4)" /></svg>
);
// Axis labels: ₹ in full under 1,000, then K, then L (lakh).
export const short = (v) => (v < 0 ? `−${short(-v)}` : amountsHidden() ? '₹••' : v >= 1e7 ? `₹${+(v / 1e7).toFixed(1)}Cr` : v >= 1e5 ? `₹${+(v / 1e5).toFixed(1)}L` : v >= 1e3 ? `₹${+(v / 1e3).toFixed(1)}K` : `₹${v}`);
// Smallest "nice" step (1, 2, 2.5, 5 × 10^n) so 4 steps cover max.
export function niceStep(max) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
}

const H = 170; const TOP = 14; const FOOT = 26;
const bar = (x, y, w, h, r) => { const q = Math.min(r, h, w / 2); return `M${x},${y + h}V${y + q}Q${x},${y} ${x + q},${y}H${x + w - q}Q${x + w},${y} ${x + w},${y + q}V${y + h}Z`; };

// Axis, grid, hover and scrolling shared by the column and line charts. data: [{label, full, tip: [[name, value, fill]]}].
function Frame({ data, lo = 0, hi, format = short, label, minSlot = 44, strong, children }) {
  const box = useRef(null); const plot = useRef(null);
  const [w, setW] = useState(600);
  const [at, setAt] = useState(null);
  const [scroll, setScroll] = useState(0);
  const n = data.length;
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const step = hi > lo ? niceStep(hi - lo) : 1; // four steps cover the range
  const bottom = Math.floor(lo / step) * step; let top = Math.ceil(hi / step) * step; if (top === bottom) top = bottom + step;
  const y = (v) => TOP + H - ((v - bottom) / (top - bottom)) * H;
  const ticks = []; for (let v = bottom; v <= top + step / 2; v += step) ticks.push(v);
  const slot = Math.max(minSlot, w / n); const width = slot * n;
  useLayoutEffect(() => {
    const el = plot.current; const used = data.findLastIndex((d) => d.values.some(Boolean)); // newest month with something in it
    el.scrollLeft = strong === undefined ? 0 : ((used < 0 ? n : used + 1) * slot) - el.clientWidth;
    el.style.setProperty('--skip', Math.floor(el.scrollLeft / slot)); setScroll(el.scrollLeft);
  }, [n, slot, strong]);
  const every = Math.ceil(34 / slot);
  const tip = at === null ? null : data[at];
  const mid = at === null ? 0 : Math.min(Math.max((at + 0.5) * slot - scroll, 92), Math.max(w - 92, 92));
  return (
    <div className="flex" onPointerLeave={(e) => e.pointerType === 'mouse' && setAt(null)}>
      <svg width="46" height={TOP + H + FOOT} aria-hidden="true" className="shrink-0">
        {ticks.map((v) => <text key={v} x="40" y={y(v) + 4} textAnchor="end" fontSize="12" fontWeight="600" style={{ fill: 'rgb(var(--muted))' }}>{format(v)}</text>)}
      </svg>
      <div ref={box} className="relative min-w-0 flex-1">
        <div ref={plot} className="bars overflow-x-auto overflow-y-hidden" onScroll={(e) => { setScroll(e.currentTarget.scrollLeft); }}>
          <svg width={width} height={TOP + H + FOOT} role="group" aria-label={label} className="block">
            {ticks.map((v) => <line key={v} x1="0" x2={width} y1={y(v)} y2={y(v)} style={{ stroke: v === 0 ? 'rgb(var(--ink) / .45)' : 'var(--c-grid)' }} />)}
            {children({ y, slot, at })}
            {data.map((d, i) => (
              <g key={i}>
                {(i % every === 0 || i === strong) && !(strong !== undefined && i !== strong && strong - i < every) && <text x={(i + 0.5) * slot} y={TOP + H + 18} textAnchor="middle" fontSize="12" fontWeight={i === strong ? 800 : 600} style={{ fill: i === strong ? 'rgb(var(--ink))' : 'rgb(var(--muted))' }}>{d.label}</text>}
                <rect x={i * slot} y="0" width={slot} height={TOP + H + FOOT} fill="transparent" tabIndex={0} role="img" className="outline-none"
                  aria-label={`${d.full ?? d.label}: ${d.tip.map(([k, v]) => `${k} ${v}`).join(', ')}`}
                  onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} />
              </g>
            ))}
          </svg>
        </div>
        {tip && (
          <div className="glass-pop pointer-events-none absolute bottom-[calc(100%-26px)] z-10 w-max min-w-[130px] max-w-[184px] -translate-x-1/2 rounded-2xl !bg-base px-3 py-2 text-sm" style={{ left: mid }}>
            <p className="font-extrabold">{tip.full ?? tip.label}</p>
            {tip.tip.map(([k, v, fill]) => <p key={k} className="flex items-center gap-1.5"><b className="font-black tabnum">{v}</b>{fill && <Swatch fill={fill} />}<span className="truncate font-semibold text-muted">{k}</span></p>)}
          </div>
        )}
      </div>
    </div>
  );
}

// Columns. data: [{label, full, values: [n per series], target?, tip}]. target draws an outline behind the fill (billed behind paid).
export function Columns({ data, fills = [fillOf(0)], ...p }) {
  const tot = data.map((d) => d.values.reduce((a, b) => a + b, 0));
  return (
    <Frame data={data} lo={Math.min(0, ...tot)} hi={Math.max(...tot, ...data.map((d) => d.target ?? 0), 0)} {...p}>
      {({ y, slot, at }) => data.map((d, i) => {
        const w = Math.min(24, slot - 6); const x = i * slot + (slot - w) / 2; const top = d.values.findLastIndex((v) => v > 0);
        let base = 0;
        return (
          <g key={i} opacity={at !== null && at !== i ? 0.45 : 1} className={tot[i] < 0 ? undefined : 'grow-y'} style={{ '--i': i }}>
            {d.target > 0 && <path d={bar(x, y(d.target), w, y(0) - y(d.target), 4)} style={{ fill: 'rgb(var(--ink) / .08)', stroke: 'rgb(var(--ink) / .55)' }} />}
            {tot[i] < 0 ? <rect x={x} y={y(0)} width={w} height={y(tot[i]) - y(0)} rx="4" fill="none" style={{ stroke: 'rgb(var(--ink))' }} strokeWidth="1.5" strokeDasharray="4 3" />
              : d.values.map((v, k) => { if (v <= 0) return null; const y1 = y(base + v); const h = Math.max(1, y(base) - y1 - (base > 0 ? 2 : 0)); base += v; return <path key={k} d={bar(x, y1, w, h, k === top ? 4 : 0)} style={{ fill: fills[k] }} />; })}
          </g>
        );
      })}
    </Frame>
  );
}

// Lines. series: [{name, dash}]; data values may be null where there is nothing to show.
export function Lines({ data, series, ...p }) {
  const all = data.flatMap((d) => d.values).filter((v) => v !== null);
  return (
    <Frame data={data} lo={Math.min(0, ...all)} hi={Math.max(0, ...all)} {...p}>
      {({ y, slot, at }) => (
        <>
          {at !== null && <line x1={(at + 0.5) * slot} x2={(at + 0.5) * slot} y1={TOP} y2={TOP + H} style={{ stroke: 'rgb(var(--ink) / .5)' }} />}
          {series.map((s, k) => {
            const pts = data.map((d, i) => (d.values[k] === null ? null : [(i + 0.5) * slot, y(d.values[k])]));
            const path = pts.map((q, i) => (q ? `${pts[i - 1] ? 'L' : 'M'}${q[0]},${q[1]}` : '')).join('');
            const end = pts.findLastIndex(Boolean);
            return (
              <g key={s.name} className="grow-end" style={{ '--i': k }}>
                <path d={path} fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dash} style={{ stroke: 'rgb(var(--ink))' }} />
                {[end, at].map((i, m) => i !== null && pts[i] && <circle key={m} cx={pts[i][0]} cy={pts[i][1]} r="4.5" strokeWidth="2" style={{ fill: 'rgb(var(--ink))', stroke: 'rgb(var(--base))' }} />)}
              </g>
            );
          })}
        </>
      )}
    </Frame>
  );
}

// Ranked bars with the figure at the end. rows: [{label, sub, value, text, to}]
export function Bars({ rows, empty = 'Nothing in this period.' }) {
  const top = Math.max(...rows.map((r) => r.value), 1);
  if (!rows.length) return <p className="py-6 text-center font-bold text-muted">{empty}</p>;
  return (
    <ul className="space-y-3.5">
      {rows.map((r, i) => (
        <li key={r.key ?? r.label}>
          <div className="mb-1.5 flex items-baseline justify-between gap-3">
            <span className="min-w-0 font-bold">{r.to ? <Link to={r.to} className="hover:underline">{r.label}</Link> : r.label}{r.sub && <span className="ml-2 text-sm font-semibold text-muted">{r.sub}</span>}</span>
            <b className="shrink-0 font-black tabnum">{r.text ?? formatINR(r.value)}</b>
          </div>
          <div className="h-2 rounded-full bg-ink/10"><div className="grow-x h-full rounded-full bg-ink" style={{ width: `${(r.value / top) * 100}%`, '--wait': `${i * 60}ms` }} /></div>
        </li>
      ))}
    </ul>
  );
}

// A card with a chart and, on request, the same figures as a table.
export function ChartCard({ title, sub, legend, table, className, children }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card className={className}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0"><h2 className="text-lg font-black">{title}</h2>{sub && <p className="text-sm font-semibold text-muted">{sub}</p>}</div>
        {table && <Button variant="secondary" className="shrink-0 !px-3 !py-1.5 text-sm" aria-pressed={asTable} aria-label={`${title}: show as ${asTable ? 'chart' : 'table'}`} onClick={() => setAsTable(!asTable)}>{asTable ? 'Chart' : 'Table'}</Button>}
      </div>
      {asTable ? <Table {...table} /> : <>{children}{legend && <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-muted">{legend.map(([name, mark]) => <li key={name} className="flex items-center gap-1.5">{typeof mark === 'string' ? <Swatch fill={mark} /> : mark}{name}</li>)}</ul>}</>}
    </Card>
  );
}
