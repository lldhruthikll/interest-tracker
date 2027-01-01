import React, { useEffect, useRef, useState } from 'react';
import { amountsHidden, periodLabel } from '../lib/format';
import { amountAt, describe, fractionOf, split } from '../lib/tape';

export { describe, notesFor, stepFor } from '../lib/tape';

// "Mark paid" gauge: an adding-machine tape that works out each month's sum and carries any extra into the
// next month. months: [{ period: 'YYYY-MM', due, paid }] in the order the backend pays them (rupees).

const reduceMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Follows `target` on a spring (stiffness 170, damping 22) so the tape glides and settles.
function useSpring(target) {
  const [x, setX] = useState(target);
  const st = useRef({ x: target, v: 0, raf: 0, last: 0 });
  useEffect(() => {
    const s = st.current;
    if (reduceMotion) { s.x = target; setX(target); return undefined; }
    const tick = (t) => {
      const dt = Math.min(0.034, (t - s.last) / 1000);
      s.last = t;
      s.v += (-170 * (s.x - target) - 22 * s.v) * dt;
      s.x += s.v * dt;
      const eps = Math.max(Math.abs(target) * 0.0004, 0.05);
      if (Math.abs(s.x - target) < eps && Math.abs(s.v) < eps * 4) { s.x = target; s.v = 0; s.raf = 0; setX(target); return; }
      setX(s.x);
      s.raf = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(s.raf);
    s.last = performance.now();
    s.raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(s.raf);
  }, [target]);
  return x;
}

const Line = ({ n, t }) => <div className="tape-line"><b>{n}</b><span>{t}</span></div>;

export default function MarkPaidTape({ months, amount, onAmount, step = 1 }) {
  const target = Math.max(0, Number(amount) || 0);
  const digits = [target, ...months.flatMap((m) => [m.due, m.paid])].some((x) => x % 1) ? 2 : 0; // paise only when a figure has some
  const num = (n) => (amountsHidden() ? '••••' : (Number(n.toFixed(digits)) || 0).toLocaleString('en-IN', { minimumFractionDigits: digits }));
  const rows = split(months, Math.max(0, useSpring(target)));
  const capTotal = split(months, Infinity).reduce((s, m) => s + m.cap, 0);
  const beyond = Math.max(0, target - capTotal);

  // Drag = distance moved, not position: 90px per month from where the amount already is. The box can then fit
  // the tape (no empty band to catch swipes on a phone), its growth can't shift the scale, and a tap changes nothing.
  const drag = useRef(null);
  const PX_PER_MONTH = 90;
  const fromPointer = (e) => {
    const f = drag.current.f0 + (drag.current.y - e.clientY) / (PX_PER_MONTH * months.length);
    onAmount(amountAt(months, f, step));
  };
  const key = (e) => {
    const d = { ArrowUp: step, ArrowRight: step, ArrowDown: -step, ArrowLeft: -step }[e.key];
    if (d) { e.preventDefault(); onAmount(Math.max(0, target + d)); }
  };

  return (
    <div className="tape-wrap" role="slider" tabIndex={0} aria-label="Amount received"
      aria-valuemin={0} aria-valuemax={amountsHidden() ? 0 : capTotal} aria-valuenow={amountsHidden() ? 0 : target} aria-valuetext={describe(months, target)}
      onKeyDown={key}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, f0: fractionOf(months, target) }; }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) fromPointer(e); }}>
      <div className="tape" aria-hidden="true">
        {rows.map((r, k) => {
          const open = k === 0 ? 1 : r.cap > 0 ? Math.min((r.here / r.cap) * 5, 1) : 0; // later months roll out as money reaches them
          const name = periodLabel(r.period).toUpperCase();
          return (
            <div key={`${r.period}-${k}`} className="tape-group" style={k ? { maxHeight: `${open * 120}px`, opacity: open } : undefined}>
              {k > 0 && <div className="tape-hr" />}
              <Line n={num(r.due)} t={`DUE ${name}`} />
              {r.paid > 0 && <Line n={`-${num(r.paid)}`} t="PAID BEFORE" />}
              <Line n={`-${num(r.here)}`} t={k ? 'CARRIED' : 'THIS PAYMENT'} />
              <Line n={num(r.cap - r.here)} t={r.cap - r.here <= 0 ? 'CLEARED' : 'LEFT'} />
            </div>
          );
        })}
        {beyond > 0 && <><div className="tape-hr" /><Line n={`+${num(beyond)}`} t="LATER MONTHS" /></>}
      </div>
      <div className="tape-machine" />
    </div>
  );
}
