import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Phone, MessageCircle, Check, X } from 'lucide-react';
import { api, forgetLost } from '../api/client';
import { Button, Card, ErrorNote, Loading, Modal, PageHeader, WhatsAppButton } from '../components/ui';
import PayModal from '../components/PayModal';
import { formatINR, inr, formatDate, todayIST } from '../lib/format';
import { PAYMENTS_CHANGED, lateText, owesNow, pay, sumOf as sum, toRows } from '../lib/collect';


export default function CollectPage() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(''); // from saving or undoing: stays until the next try
  const [loadError, setLoadError] = useState('');
  const [got, setGot] = useState(0); // collected since this page was opened
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState([]);
  const [picked, setPicked] = useState(null); // null = not selecting
  const [review, setReview] = useState(false);
  const [other, setOther] = useState(null);
  const [note, setNote] = useState(null); // { text, undo: [[fn, amount]], receipt }
  const timer = useRef();
  const load = useCallback(() => api.getOverview().then((d) => { setRows(toRows(d)); setLoadError(''); return true; }).catch((e) => setLoadError(e.message)), []);
  useEffect(() => {
    const changed = (e) => { if (e.detail) setGot((g) => g + e.detail); load(); };
    load(); window.addEventListener(PAYMENTS_CHANGED, changed); window.addEventListener('focus', load);
    return () => { clearTimeout(timer.current); window.removeEventListener(PAYMENTS_CHANGED, changed); window.removeEventListener('focus', load); };
  }, [load]);

  const say = (n) => { clearTimeout(timer.current); setNote(n); timer.current = setTimeout(() => setNote(null), 8000); };
  const collect = async (list) => { // [[row, amount]]
    setBusy(true); setError('');
    const undos = []; let total = 0; let at = 0;
    try {
      const now = await owesNow(list.map(([r]) => r.link));
      at = now.findIndex((amount, i) => amount !== list[i][0].amount);
      if (at >= 0) throw new Error('the amount due has changed since this page was loaded. It was not saved again; check the list.');
      for (const [row, a] of list) { at = undos.length; undos.push([await pay(row, a), a]); total += a; }
    } catch (e) { setError(`${list[Math.max(at, 0)][0].name}: ${e.message}${undos.length ? `${/[.!?]$/.test(e.message) ? '' : '.'} ${list.length - undos.length} of ${list.length} not saved.` : ''}`); }
    setReview(false); setPicked(null);
    if (undos.length) {
      setLeaving(list.slice(0, undos.length).filter(([r, a]) => a >= r.amount).map(([r]) => r.link));
      await new Promise((ok) => setTimeout(ok, 260));
      setGot((g) => g + total);
      say({ text: undos.length > 1 ? `Saved ${undos.length} payments, ${formatINR(total)}` : `Saved ${formatINR(total)} from ${list[0][0].name}`, undo: undos, receipt: undos.length === 1 && list[0][0].whatsapp && { phone: list[0][0].whatsapp.phone, text: `Received ${inr(total)} from ${list[0][0].name} on ${formatDate(todayIST())}. Thank you.` } });
    }
    if (await load()) forgetLost(); // the list now shows what was really saved
    setLeaving([]); setBusy(false);
  };
  const undo = async () => {
    const left = [...note.undo]; clearTimeout(timer.current); setNote(null); setBusy(true); setError('');
    try { while (left.length) { await left[0][0](); const [[, a]] = left.splice(0, 1); setGot((g) => g - a); } } catch (e) {
      setError(`Not undone: ${e.message}`);
      say({ text: `${formatINR(left.reduce((t, [, a]) => t + a, 0))} is still saved`, undo: left });
    }
    await load(); setBusy(false);
  };

  if (!rows) return loadError ? <ErrorNote>{loadError}</ErrorNote> : <Loading />;
  const left = sum(rows);
  const chosen = rows.filter((r) => picked?.includes(r.link));
  const groups = [['Late', rows.filter((r) => r.late > 0)], ['Due today', rows.filter((r) => r.late <= 0)]];

  return (
    <div className="space-y-6 pb-24">
      <PageHeader inline title="Collect" sub="Everyone who owes you up to today">
        {rows.length > 1 && <Button variant="secondary" onClick={() => setPicked(picked ? null : [])}>{picked ? 'Cancel' : 'Select several'}</Button>}
      </PageHeader>
      <ErrorNote>{loadError}</ErrorNote>
      <Card>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-semibold">Collected now <span className="ml-1 text-lg font-black tabnum">{formatINR(got)}</span></p>
          <p className="text-sm font-semibold text-muted tabnum">{formatINR(left)} to go</p>
        </div>
        <div className="mt-3 h-[7px] overflow-hidden rounded-full bg-ink/10">
          <div className="h-full rounded-full bg-ink transition-[width] duration-500" style={{ width: `${got + left ? (got / (got + left)) * 100 : 100}%` }} />
        </div>
      </Card>

      {!rows.length && (
        <Card className="py-10 text-center">
          <span className="mx-auto mb-3 grid h-16 w-16 place-items-center rounded-full bg-accent text-accent-ink"><Check size={32} aria-hidden="true" /></span>
          <h2 className="text-lg font-black">All collected</h2>
          <p className="text-sm font-semibold text-muted">Nothing is due up to today.</p>
        </Card>
      )}
      {groups.map(([title, list]) => list.length > 0 && (
        <Card key={title}>
          <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-black">{title}</h2><span className="text-sm font-extrabold text-muted">{list.length}</span></div>
          <ul className="space-y-3">
            {list.map((r) => (
              <li key={r.link} className={`glass-in rounded-2xl p-3.5 transition duration-200 lg:flex lg:items-center lg:gap-4 ${leaving.includes(r.link) ? 'translate-x-6 opacity-0' : ''}`}>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {picked && <input type="checkbox" aria-label={`Select ${r.name}`} className="h-[22px] w-[22px] shrink-0 accent-ink" checked={picked.includes(r.link)}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, r.link] : picked.filter((x) => x !== r.link))} />}
                  <div className="min-w-0 flex-1">
                    <Link to={r.link} className="break-words font-extrabold hover:underline">{r.name}</Link>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-muted">
                      {r.ledgerName}{r.unitName ? `, ${r.unitName}` : ''}
                      <span className={`pill !text-[13px] !py-0.5 ${r.late > 0 ? 'tone-overdue' : 'tone-due'} ${r.late > 14 ? '!border-[2.5px]' : ''}`}>{lateText(r.late)}</span>
                      {r.dues > 1 && <span>{r.dues} dues</span>}
                    </p>
                  </div>
                  <span className="shrink-0 font-black tabnum">{formatINR(r.amount)}</span>
                </div>
                {!picked && (
                  <div className="mt-3 flex shrink-0 gap-1.5 lg:mt-0 lg:gap-2">
                    {r.phone && <a href={`tel:${r.phone}`} aria-label={`Call ${r.name}`} className="btn h-11 w-11 shrink-0 !p-0"><Phone size={18} /></a>}
                    <WhatsAppButton whatsapp={r.whatsapp} aria-label={`Remind ${r.name} on WhatsApp`} className="h-11 w-11 shrink-0 !p-0"><MessageCircle size={18} /></WhatsAppButton>
                    <Button variant="secondary" disabled={busy} className="min-w-0 flex-1 !px-1 lg:flex-none lg:!px-5" aria-label={`Record another amount from ${r.name}`} onClick={() => setOther(r)}>Other</Button>
                    <Button disabled={busy} className="min-w-0 flex-[1.6] whitespace-nowrap !px-1 lg:flex-none lg:!px-5" onClick={() => collect([[r, r.amount]])}>Mark paid</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      ))}

      {picked && chosen.length > 0 && !review && (
        <div className="glass-pop fixed inset-x-3 bottom-24 md:bottom-4 z-30 mx-auto flex max-w-lg items-center justify-between gap-3 rounded-3xl p-3 pl-5">
          <span className="font-semibold">{chosen.length} selected, <b className="tabnum">{formatINR(sum(chosen))}</b></span>
          <Button onClick={() => setReview(true)}>Review</Button>
        </div>
      )}
      <Modal open={review} title={`Mark ${chosen.length} as paid?`} onClose={() => setReview(false)}>
        <ul className="space-y-2">
          {chosen.map((r) => <li key={r.link} className="glass-in flex justify-between gap-3 rounded-2xl px-4 py-3 font-semibold"><span>{r.name}{r.unitName ? `, ${r.unitName}` : ''}</span><b className="tabnum">{formatINR(r.amount)}</b></li>)}
          <li className="flex justify-between px-4 py-2 font-black"><span>Total</span><span className="tabnum">{formatINR(sum(chosen))}</span></li>
        </ul>
        <Button className="mt-3 w-full" disabled={busy} onClick={() => collect(chosen.map((r) => [r, r.amount]))}>{busy ? 'Saving…' : 'Mark all paid'}</Button>
      </Modal>
      <PayModal open={!!other} row={other} onClose={() => setOther(null)} onChange={(d) => { setGot((g) => g + d); load(); }} />
      <div role="status" className="pointer-events-none fixed inset-x-3 bottom-24 md:bottom-4 z-40 mx-auto max-w-lg">
        {error && ( // here, not at the top: the row tapped can be far down the page
          <div className="glass-pop pointer-events-auto mb-2 flex items-center gap-2 rounded-3xl !bg-base p-2.5">
            <div className="min-w-0 flex-1"><ErrorNote>{error}</ErrorNote></div>
            <button type="button" aria-label="Dismiss" className="btn shrink-0 !rounded-full !p-2" onClick={() => setError('')}><X size={16} /></button>
          </div>
        )}
        {note && (
          <div className="pointer-events-auto flex items-center gap-2 rounded-3xl bg-accent p-2 pl-5 font-semibold text-accent-ink shadow-xl">
            <Check size={18} className="shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1">{note.text}</span>
            {note.undo && <button type="button" className="rounded-2xl bg-accent-ink/15 px-3 py-2.5 font-bold" onClick={undo}>Undo</button>}
            {note.receipt && <WhatsAppButton whatsapp={note.receipt} className="!rounded-2xl !border-0 !bg-accent-ink/15 !px-3 !py-2.5 !font-bold !text-accent-ink">Receipt</WhatsAppButton>}
          </div>
        )}
      </div>
    </div>
  );
}
