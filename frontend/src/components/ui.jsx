import React, { useEffect, useRef, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { CountUp } from '../lib/motion';
import { X, ChevronDown } from 'lucide-react';

const cx = (...a) => a.filter(Boolean).join(' ');

// Per-person SMS reminder tick box (tenant/regular or borrower). Saves on change; rolls back if the save fails.
export function SmsToggle({ checked, onSave, label = 'Send SMS reminders and receipts' }) {
  const [on, setOn] = useState(!!checked);
  const [error, setError] = useState('');
  const change = async (e) => {
    const next = e.target.checked;
    setOn(next); setError('');
    try { await onSave(next); } catch (err) { setOn(!next); setError(err.message); }
  };
  return (
    <label className="flex items-start gap-2 text-sm font-semibold">
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-current" checked={on} onChange={change} />
      <span className="min-w-0">{label}{error && <span role="alert" className="font-bold text-ink"> · {error}</span>}</span>
    </label>
  );
}

// A category's (or Lending's) two SMS switches. save(field, value) persists one of them.
export function SmsSwitchesCard({ reminders, receipts, save }) {
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-black">SMS</h2>
      <SmsToggle checked={reminders} onSave={(v) => save('smsReminders', v)} label="Send due-date reminders" />
      <SmsToggle checked={receipts} onSave={(v) => save('smsReceipts', v)} label="Send payment receipts" />
      <p className="text-sm font-semibold text-muted">
        Only while Settings → SMS reminders and receipts is on, and only to people whose own SMS box is ticked.
      </p>
    </Card>
  );
}

export function Button({ variant = 'primary', className, ...p }) {
  return <button type="button" className={cx(variant === 'primary' ? 'btn-primary' : 'btn', className)} {...p} />;
}
export const Card = ({ className, ...p }) => <div className={cx('glass rounded-xl3 p-5', className)} {...p} />;
export const InsetCard = ({ className, ...p }) => <div className={cx('glass-in rounded-xl3 p-5', className)} {...p} />;

// Tone marker (no color): Paid solid, Partial grey, Overdue dashed, Advance hollow, Neutral faint.
const MARK = {
  paid: 'bg-ink', partial: 'bg-muted', overdue: 'border-2 border-dashed border-ink',
  advance: 'border-2 border-ink', neutral: 'bg-ink/20',
};
export function StatCard({ label, value, note, tone = 'neutral' }) {
  return (
    <div className="glass min-w-0 rounded-3xl p-4">
      <div className="mb-1.5 flex items-start sm:items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
        <span aria-hidden="true" className={cx('mt-[3px] h-2.5 w-2.5 shrink-0 rounded-sm sm:mt-0', MARK[tone] || MARK.neutral)} />{label}
      </div>
      <div className={cx('break-words text-lg font-extrabold tabnum sm:text-xl', String(value).length > 12 && 'max-sm:!text-[13px] max-sm:!leading-7')}><CountUp>{value}</CountUp></div>
      {note && <div className="mt-1 text-xs font-medium sm:text-[11px] text-muted">{note}</div>}
    </div>
  );
}

const STATUS = {
  PAID: ['Paid', 'paid'], PARTIAL: ['Partial', 'partial'], PARTIALLY_PAID: ['Partial', 'partial'],
  OVERDUE: ['Overdue', 'overdue'], DUE_TODAY: ['Due today', 'due'], UPCOMING: ['Upcoming', 'neutral'],
  PENDING: ['Pending', 'neutral'], VACANT: ['Vacant', 'neutral'],
};
export function StatusPill({ status }) {
  const [text, tone] = STATUS[status] || [String(status || '').replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()), 'neutral'];
  return (
    <span className={cx('pill', `tone-${tone}`)}>
      {tone === 'overdue' && <span aria-hidden="true">! </span>}{text}
    </span>
  );
}

// Ledger lines with a check mark ("settled entry"); same mark as public/favicon.svg.
export const Logo = ({ className = 'h-[26px] w-[26px]' }) => (
  <svg aria-hidden="true" viewBox="0 0 32 32" fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={cx('shrink-0 text-ink', className)}>
    <rect width="32" height="32" rx="9" fill="currentColor" />
    <path d="M9 11h14M9 16h8M16.5 21.5l2.5 2.5 5-5" className="stroke-base" />
  </svg>
);

// Soft blurred grey shapes behind the page; colors come from theme tokens.
export const Backdrop = () => (
  <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
    <span className="blob blob-1" /><span className="blob blob-2" /><span className="blob blob-3" />
  </div>
);

export function Chips({ options, value, onChange }) {
  return (
    <div className="chips flex flex-wrap gap-2.5" role="group">
      {options.map((o) => {
        const { value: v, label } = typeof o === 'object' ? o : { value: o, label: o };
        const on = v === value;
        return (
          <button key={v} type="button" aria-pressed={on} onClick={(e) => { e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); onChange(v); }}
            className={cx('chip', on && 'chip-on')}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

// Shared dialog behavior: initial focus, Tab trap, Escape, focus restore. Depends only on `open`.
export function useDialog(open, onClose, ref) {
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement;
    const el = ref.current;
    (el.querySelector('[data-autofocus],input,select,textarea,button:not([data-close])') || el).focus();
    const onKey = (e) => {
      // An open styled dropdown (focus on one of its options) closes itself on Escape; don't close the dialog too.
      if (e.key === 'Escape') return e.target.closest?.('select') && e.target.tagName !== 'SELECT' ? undefined : cb.current();
      if (e.key !== 'Tab') return;
      const f = [...el.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled);
      if (!f.length) { e.preventDefault(); return; }
      const first = f[0], last = f[f.length - 1];
      if (!el.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [open, ref]);
}

function Grab({ sheet, onClose }) {
  const y = useRef(null);
  const move = (e) => { if (y.current !== null) sheet.current.style.transform = `translateY(${Math.max(0, e.clientY - y.current)}px)`; };
  const end = (e) => { if (y.current === null) return; const far = e.clientY - y.current > 90; y.current = null; sheet.current.style.transform = ''; if (far) onClose(); };
  return <div aria-hidden="true" className="grid h-6 cursor-grab touch-none place-items-center sm:hidden" onPointerDown={(e) => { y.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={move} onPointerUp={end} onPointerCancel={end}><span className="h-[5px] w-11 rounded-full bg-ink/30" /></div>;
}

export function Modal({ open, title, onClose, children }) {
  const ref = useRef(null);
  const titleId = useId();
  useDialog(open, onClose, ref);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim sm:items-center sm:p-4 scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="glass-pop sheet outline-none rounded-t-xl3 sm:rounded-xl3 px-5 pt-2 pb-7 sm:p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto overscroll-contain">
        <Grab sheet={ref} onClose={onClose} />
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 id={titleId} className="min-w-0 text-xl font-black">{title}</h2>
          <button data-close type="button" aria-label="Close" onClick={onClose} className="btn shrink-0 !p-2 !rounded-full"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}

export function Field({ label, error, className, ...p }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-semibold mb-1.5">{label}</label>
      {/* the wheel over a focused number box would change the amount */}
      <input id={id} className="field" onWheel={p.type === 'number' ? (e) => e.currentTarget.blur() : undefined} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} {...p} />
      {error && <p id={`${id}-e`} role="alert" className="text-sm font-bold text-ink mt-1">{error}</p>}
    </div>
  );
}

// Browsers with styled dropdowns (see index.css) show the chosen option through <selectedcontent>, which lets long
// choices end in "…". Added outside React because React 18 warns about a <button> inside <select>.
const withTrigger = (s) => {
  if (!s || s.querySelector(':scope > button')) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.tabIndex = -1;
  b.append(document.createElement('selectedcontent'));
  s.prepend(b);
};

export function Select({ label, error, options = [], className, children, ...p }) {
  const id = useId();
  return (
    <div className={className}>
      {label && <label htmlFor={id} className="block text-sm font-semibold mb-1.5">{label}</label>}
      <div className="relative">
        <select ref={withTrigger} id={id} className="field field-select" {...p}>
          {children || options.map((o) => (typeof o === 'object'
            ? <option key={o.value} value={o.value}>{o.label}</option> : <option key={o} value={o}>{o}</option>))}
        </select>
        <ChevronDown aria-hidden="true" size={18} className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-muted" />
      </div>
      {error && <p role="alert" className="text-sm font-bold text-ink mt-1">{error}</p>}
    </div>
  );
}

// Opens WhatsApp with the message typed in; the user presses send. whatsapp: { phone, text, payPath } or null (nothing due).
export function WhatsAppButton({ whatsapp: w, className, children = 'Remind on WhatsApp', ...p }) {
  if (!w) return null;
  const text = w.payPath ? `${w.text}\nPay here: ${window.location.origin}${w.payPath}` : w.text;
  return <a className={cx('btn', className)} target="_blank" rel="noopener noreferrer" href={`https://wa.me/${w.phone}?text=${encodeURIComponent(text)}`} {...p}>{children}</a>;
}

// columns: [{key, header, render?(row), align?: 'right'}]. On phones each row becomes a card (.rtable in index.css);
// the roles keep it a table for screen readers there.
// On phones each row is compact: title and amount on the first line, details under it. A column's m says where it goes:
// title, amount, plain (value only), strong, pill, act, off (not shown), skip0 (labelled, left out when ₹0); without m it is "label value".
// Phones start with 15 rows and a "Show all" button.
const BLANK = ['-', '—', 'None', ''];
export function Table({ columns, rows, empty = 'Nothing here yet.' }) {
  const [all, setAll] = useState(false);
  const blank = (c, v) => BLANK.includes(v) || (c.m === 'skip0' && v === '₹0');
  return (
    <div className="glass-in rounded-3xl px-4 py-2 overflow-x-auto">
      <table role="table" data-all={all || undefined} className="rtable w-full text-left sm:min-w-[560px]">
        <thead role="rowgroup">
          <tr role="row" className="text-[11px] text-muted font-semibold uppercase tracking-wide">
            {columns.map((c) => <th key={c.key} role="columnheader" scope="col" className={cx('py-3 px-1', c.align === 'right' && 'text-right')}>{c.header}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r, i) => (
            <tr role="row" key={r.id ?? i} className="border-t border-line">
              {columns.map((c) => {
                const v = c.render ? c.render(r) : r[c.key];
                return (
                  <td role="cell" data-label={c.header || undefined} data-m={blank(c, v) ? 'off' : c.m} key={c.key} className={cx('py-3 px-1 font-semibold', c.align === 'right' && 'text-right tabnum')}>{v}</td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 15 && !all && <Button variant="secondary" className="my-2 w-full sm:hidden" onClick={() => setAll(true)}>Show all {rows.length}</Button>}
      {!rows.length && <p className="py-6 text-center text-muted font-bold">{empty}</p>}
    </div>
  );
}

export function EmptyState({ title, children }) {
  return (
    <div className="glass-in rounded-3xl p-8 text-center">
      <p className="font-black text-lg">{title}</p>
      {children && <p className="text-muted font-semibold mt-1">{children}</p>}
    </div>
  );
}

export function ErrorNote({ children }) {
  const ref = useRef(null);
  // in a long form the button is far below the message
  useEffect(() => { if (ref.current?.closest('.sheet')) ref.current.scrollIntoView({ block: 'center' }); }, [children]);
  if (!children) return null;
  return <p ref={ref} role="alert" className="glass-in rounded-2xl border-dashed !border-ink px-4 py-3 text-sm font-semibold text-ink"><span aria-hidden="true">! </span>{children}</p>;
}

export const Loading = ({ children = 'Loading…' }) => (
  <div role="status" className="flex h-48 items-center justify-center font-bold text-muted">{children}</div>
);

// Page buttons: a wrapping row on wide screens, a tidy two-column grid on phones.
// With more than five, phones show the first four and keep the rest behind "More actions".
export function Actions({ children }) {
  const [open, setOpen] = useState(false);
  const all = React.Children.toArray(children);
  const n = all.length > 5 ? 4 : all.length;
  return (
    <div className={cx('actions flex flex-wrap items-center gap-3', all.length > n && 'has-more')}>
      {all.slice(0, n)}
      {all.length > n && <>
        <Button variant="secondary" className="sm:hidden" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Fewer actions' : 'More actions'}</Button>
        <div className={open ? 'contents' : 'hidden sm:contents'}>{all.slice(n)}</div>
      </>}
    </div>
  );
}
export const PageHeader = ({ title, sub, inline, children }) => (
  <div className={cx('page-head flex justify-between gap-3 sm:flex-row sm:items-center', inline ? 'is-inline flex-wrap items-center sm:flex-nowrap' : 'flex-col sm:flex-wrap')}>
    <div className={inline ? undefined : 'min-w-0 sm:grow sm:basis-64'}>
      <h1 className={cx('text-2xl font-black', /\S{18}/.test(title) && '[overflow-wrap:anywhere]')}>{title}</h1>
      {sub && <p className="text-sm font-semibold text-muted">{sub}</p>}
    </div>
    {children && <Actions>{children}</Actions>}
  </div>
);
