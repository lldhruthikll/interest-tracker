import React, { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { inr } from './format';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const CARDS = '.glass, li.glass-in';

// Cards on a page rise into place the first time they are scrolled to; CSS then fills the bars and charts inside them.
// Marked with data-seen rather than a class, so React redraws keep it.
export function useScrollReveal(ref) {
  useLayoutEffect(() => {
    if (still()) return undefined;
    const io = new IntersectionObserver((entries) => entries.filter((e) => e.isIntersecting).forEach(({ target }, i) => {
      io.unobserve(target);
      target.style.setProperty('--wait', `${Math.min(i, 6) * 55}ms`);
      target.dataset.seen = '1';
    }), { rootMargin: '99999px 0px -5% 0px' });
    // the tall top margin also shows cards that a fast scroll jumped past
    // Charts wait until about half of the chart itself is on screen, then their bars come up one by one.
    const charts = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.intersectionRatio >= 0.45) { charts.unobserve(e.target); e.target.dataset.grow = '1'; }
    }), { rootMargin: '99999px 0px 0px 0px', threshold: 0.45 });
    const watchChart = (el) => { if (!el.dataset.grow) { el.dataset.grow = '0'; charts.observe(el); } };
    const watch = (el) => { if (!el.dataset.seen) { el.dataset.seen = '0'; io.observe(el); } };
    const scan = (n) => { if (n.nodeType !== 1) return; if (n.matches(CARDS)) watch(n); n.querySelectorAll(CARDS).forEach(watch); if (n.matches('.bars')) watchChart(n); n.querySelectorAll('.bars').forEach(watchChart); };
    scan(ref.current);
    const mo = new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(scan)));
    mo.observe(ref.current, { childList: true, subtree: true });
    return () => { mo.disconnect(); io.disconnect(); charts.disconnect(); };
  }, [ref]);
}

// A rupee figure that counts up when it is first scrolled to, and from the old figure to the new one when it changes.
// Until then the real figure is in the page, so printing or copying is never wrong. Anything else is shown as it is.
export function CountUp({ children }) {
  const text = typeof children === 'string' && /^₹[\d,]+(\.\d+)?$/.test(children) ? children : null;
  const value = text ? Number(text.replace(/[₹,]/g, '')) : null;
  const ref = useRef(null);
  const from = useRef(0);
  const [now, setNow] = useState(null);
  useEffect(() => {
    if (value === null || still()) return undefined;
    let frame;
    const run = () => {
      const a = from.current, t0 = performance.now();
      const step = (t) => {
        const x = Math.min(1, Math.max(0, (t - t0) / 700));
        from.current = x < 1 ? Math.round(a + (value - a) * (1 - (1 - x) ** 3)) : value;
        setNow(x < 1 ? from.current : null);
        if (x < 1) frame = requestAnimationFrame(step);
      };
      step(t0);
    };
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); if (from.current !== value) run(); } });
    io.observe(ref.current);
    return () => { io.disconnect(); cancelAnimationFrame(frame); setNow(null); };
  }, [value]);
  return text ? <span ref={ref}>{now === null ? text : inr(now)}</span> : children;
}

// Wide charts on phones: scroll the given month (0-11) into view, and start the bars from the first one on screen.
export function showMonth(el, i) {
  if (!el) return;
  el.scrollLeft = ((i + 1) / 12) * el.scrollWidth - el.clientWidth * (i === 11 ? 0 : 0.6);
  el.style.setProperty('--skip', Math.floor((el.scrollLeft / el.scrollWidth) * 12));
}
