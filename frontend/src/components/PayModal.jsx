import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, canResend, forgetLost } from '../api/client';
import { Button, Chips, ErrorNote, Field, Modal, WhatsAppButton } from './ui';
import { formatINR, inr, formatDate, todayIST } from '../lib/format';
import { lateText, owesNow, pay, toRows } from '../lib/collect';

const METHODS = [['CASH', 'Cash'], ['UPI', 'UPI'], ['BANK', 'Bank']].map(([value, label]) => ({ value, label }));
const commas = (s) => {
  const [a, ...b] = s.replace(/[^\d.]/g, '').split('.');
  return (a ? Number(a.slice(0, 10)).toLocaleString('en-IN') : '') + (b.length ? `.${b.join('').slice(0, 2)}` : '');
};
// Commas come and go while typing; the caret stays after the same digit.
const typeAmount = (el, set) => {
  const before = el.value.slice(0, el.selectionStart).replace(/[^\d.]/g, '').length;
  const v = commas(el.value);
  flushSync(() => set(v));
  let i = 0;
  for (let n = 0; n < before && i < v.length; i++) if (v[i] !== ',') n++;
  el.setSelectionRange(i, i);
};
const Late = ({ r }) => r.late != null && <span className={`pill !py-0.5 !text-[13px] ${r.late > 0 ? 'tone-overdue' : 'tone-due'}`}>{lateText(r.late)}</span>;
const Where = ({ r }) => <span className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-semibold text-muted">{r.ledgerName}{r.unitName ? `, ${r.unitName}` : ''} <Late r={r} /></span>;

// Record a payment from anywhere. row = who paid; without it the form asks first, so nobody is chosen by mistake.
// onChange(amount) after a save, onChange(-amount) after its undo.
// Mounted fresh each time it opens, so it starts on the right person and amount.
export default function PayModal({ open, ...p }) { return open ? <PayForm {...p} /> : null; }

function PayForm({ row: given, onClose, onChange }) {
  const [row, setRow] = useState(given || null);
  const [due, setDue] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [found, setFound] = useState(null);
  const [q, setQ] = useState('');
  const [amount, setAmount] = useState(given?.amount ? commas(String(given.amount)) : '');
  const [method, setMethod] = useState('CASH');
  const [dirty, setDirty] = useState(false);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(null);
  const lost = useRef(null); // the save that got no answer
  const choose = (r) => { setRow(r); setAmount(r?.amount ? commas(String(r.amount)) : ''); setDirty(false); setAsk(false); setError(''); };
  useEffect(() => { if (!given) api.getOverview().then((d) => { setDue(toRows(d)); setLoaded(true); }).catch((e) => setError(e.message)); }, [given]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.search(term).then((r) => live && setFound([
      ...r.tenants.filter((x) => x.status !== 'ENDED' || due.some((d) => d.link === `/agreements/${x.agreementId}`)).map((x) => ({ link: `/agreements/${x.agreementId}`, ledgerKey: 'category', ledgerName: x.category, unitName: x.unit, name: x.name, amount: 0, whatsapp: { phone: x.wa } })),
      ...r.borrowers.map((x) => ({ link: `/lending/borrowers/${x.id}`, ledgerKey: 'lending', ledgerName: 'Lending', name: x.name, amount: 0, whatsapp: { phone: x.wa } })),
    ].map((x) => due.find((d) => d.link === x.link) || x))).catch((e) => live && setError(e.message)), 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, due]);

  const value = Number(amount.replace(/,/g, '')) || 0;
  const close = () => { if (!busy) { if (dirty && !saved) setAsk(true); else onClose(); } }; // while saving, wait for the answer
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError(''); setAsk(false);
    const mine = [row.link, value, method].join();
    try {
      if (lost.current !== mine || !canResend()) { // the same save again gets its first answer; anything else is checked first
        const [now] = await owesNow([row.link]);
        if (now !== row.amount) {
          forgetLost(); setRow({ ...row, amount: now });
          throw new Error(`${row.name} now owes ${formatINR(now)}: this has changed since the form was opened, so the payment was not saved ${lost.current ? 'again. The first try may have been recorded' : 'yet'}. Check the amount before you save.`);
        }
      }
      const undo = await pay(row, value, method); setSaved({ value, undo }); onChange?.(value); } catch (err) { lost.current = err.lost ? mine : null; setError(err.message); } finally { setBusy(false); }
  };
  const undo = async () => {
    setBusy(true);
    try { await saved.undo(); onChange?.(-saved.value); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const diff = Math.round((value - (row?.amount || 0)) * 100) / 100;

  return (
    <Modal open title={saved ? 'Payment saved' : row ? 'Record payment' : 'Who paid?'} onClose={close}>
      <span data-autofocus tabIndex={-1} className="outline-none" />
      <ErrorNote>{error}</ErrorNote>
      {ask && (
        <div role="alert" className="glass-in mb-4 rounded-3xl p-4">
          <p className="mb-3 font-extrabold">This payment is not saved yet.</p>
          <div className="flex gap-2"><Button variant="secondary" className="flex-1" onClick={() => setAsk(false)}>Keep editing</Button><Button className="flex-1" onClick={onClose}>Discard</Button></div>
        </div>
      )}
      {saved ? (
        <div className="text-center">
          <svg viewBox="0 0 24 24" aria-hidden="true" className="draw mx-auto mb-3 h-[76px] w-[76px] rounded-full bg-accent p-[18px] text-accent-ink" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.500l4.500 4.500L19 7.500" /></svg>
          <p className="text-lg"><b className="tabnum">{formatINR(saved.value)}</b> from {row.name}</p>
          <p className="mb-4 text-sm font-semibold text-muted">{diff < 0 ? `${formatINR(-diff)} still due` : row.amount ? 'Everything up to today is paid' : 'Counted towards the next months'}</p>
          <div className="grid gap-2">
            <WhatsAppButton whatsapp={{ phone: row.whatsapp?.phone || '', text: `Received ${inr(saved.value)} from ${row.name} on ${formatDate(todayIST())}. Thank you.` }} className="!border-accent !bg-accent !text-accent-ink">Send receipt on WhatsApp</WhatsAppButton>
            <div className="flex gap-2"><Button variant="secondary" className="flex-1" disabled={busy} onClick={undo}>Undo</Button><Button variant="secondary" className="flex-1" onClick={onClose}>Done</Button></div>
          </div>
        </div>
      ) : row ? (
        <form onSubmit={save} className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0"><p className="text-lg font-extrabold">{row.name}</p><Where r={row} /></div>
            {!given && <Button variant="secondary" onClick={() => choose(null)}>Change</Button>}
          </div>
          <div>
            <Field label="Amount received (₹)" inputMode="decimal" autoComplete="off" required value={amount} onChange={(e) => { typeAmount(e.target, setAmount); setDirty(true); }} />
            <p className="mt-2 text-sm font-semibold text-muted" aria-live="polite">{!value ? 'Enter the amount you received.' : !row.amount || diff > 0 ? `${formatINR(diff)} goes towards later months.` : diff < 0 ? `${formatINR(-diff)} will still be due.` : 'Everything up to today will be paid.'}</p>
          </div>
          {row.ledgerKey !== 'lending' && <Chips options={METHODS} value={method} onChange={(m) => { setMethod(m); setDirty(true); }} />}
          <Button type="submit" className="w-full" disabled={busy || !value}>{busy ? 'Saving…' : 'Save payment'}</Button>
        </form>
      ) : (
        <div className="space-y-3">
          <Field label="Search any borrower or tenant" type="search" placeholder="Name, shop or phone…" value={q} onChange={(e) => setQ(e.target.value)} />
          <p className="text-sm font-semibold text-muted">{found ? `${found.length} found` : !loaded ? 'Loading…' : due.length ? 'Due up to today' : 'Nothing is due. Search for a person to record a payment.'}</p>
          <ul className="max-h-[42vh] space-y-2 overflow-y-auto">
            {(found || due).map((r) => (
              <li key={r.link}><button type="button" onClick={() => choose(r)} className="glass-in flex w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-3 text-left hover:bg-ink/10">
                <span className="min-w-0"><b className="font-extrabold">{r.name}</b><Where r={r} /></span>{r.amount > 0 && <b className="shrink-0 font-black tabnum">{formatINR(r.amount)}</b>}
              </button></li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
