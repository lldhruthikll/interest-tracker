import React, { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { X, LogOut, Eye, EyeOff, House, Landmark, Plus, CalendarDays, Ellipsis } from 'lucide-react';
import PayModal from './PayModal';
import { useScrollReveal } from '../lib/motion';
import { amountsHidden, setAmountsHidden, todayIST } from '../lib/format';
import { PAYMENTS_CHANGED } from '../lib/collect';
import { useAuth } from '../context/AuthContext';
import { api } from '../api/client';
import { useDialog, Backdrop, Logo } from './ui';
import NewCategoryModal from '../pages/category/NewCategoryModal';

// Pages call this after creating/archiving/renaming a category so the sidebar reloads.
export const refreshCategories = () => window.dispatchEvent(new Event('categories:changed'));

const item = ({ isActive }) =>
  `block rounded-2xl px-3.5 py-2.5 font-medium ${isActive ? 'bg-accent text-accent-ink' : 'text-muted hover:text-ink'}`;

const tab = ({ isActive }) => `flex flex-col items-center gap-0.5 rounded-[20px] pb-1.5 pt-2 text-[13px] font-semibold active:scale-[.97] ${isActive ? 'bg-ink/10 text-ink' : 'text-muted'}`;

// Finds tenants/regulars (name, phone, unit) and borrowers (name, phone) across every ledger.
function GlobalSearch() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const { pathname } = useLocation();
  useEffect(() => { setQ(''); setRes(null); }, [pathname]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setRes(null); return undefined; }
    let live = true;
    const t = setTimeout(() => api.search(term).then((r) => live && setRes(r)).catch((e) => live && setRes({ tenants: [], borrowers: [], error: e.message })), 250);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const link = 'block rounded-xl px-3 py-2 text-sm hover:bg-accent hover:text-accent-ink';
  return (
    <div className="px-1 pb-1">
      <input type="search" aria-label="Search tenants and borrowers" placeholder="Search name, shop, phone…" value={q}
        onChange={(e) => setQ(e.target.value)} className="field !py-2 text-sm" />
      {res && (
        <div className="glass-in mt-2 max-h-80 overflow-y-auto rounded-2xl p-1.5" aria-live="polite" onClick={(e) => e.target.closest('a') && setQ('')}>
          {res.error && <p className="px-3 py-2 text-sm font-semibold">{res.error}</p>}
          {!res.error && res.tenants.length + res.borrowers.length === 0 && <p className="px-3 py-2 text-sm font-semibold text-muted">No matches.</p>}
          {res.tenants.map((t) => (
            <NavLink key={`t${t.agreementId}`} to={`/agreements/${t.agreementId}`} className={link}>
              <span className="block truncate font-bold">{t.name}{t.status === 'ENDED' ? ' (moved out)' : ''}</span>
              <span className="block truncate text-xs opacity-75">{t.unit} · {t.category} · {t.phone}</span>
            </NavLink>
          ))}
          {res.borrowers.map((b) => (
            <NavLink key={`b${b.id}`} to={`/lending/borrowers/${b.id}`} className={link}>
              <span className="block truncate font-bold">{b.name}</span>
              <span className="block truncate text-xs opacity-75">Borrower · {b.phone}</span>
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2 px-2.5 pb-3.5 pt-1 text-[17px] font-black">
      <Logo />
      FinLedger
    </div>
  );
}

export default function AppShell() {
  const { user, logout } = useAuth();
  const [cats, setCats] = useState([]);
  const [open, setOpen] = useState(false);
  const [newCat, setNewCat] = useState(false);
  const [pay, setPay] = useState(false);
  const main = useRef(null);
  useScrollReveal(main);
  const [fresh, setFresh] = useState(0); // bumped to redraw the page
  const hide = amountsHidden();
  const toggleHide = () => setAmountsHidden(!hide);
  // the first two reload themselves and keep their place; forms with nothing about payments keep what is typed
  const paid = (amount) => {
    if (['/', '/collect'].includes(pathname)) window.dispatchEvent(new CustomEvent(PAYMENTS_CHANGED, { detail: amount }));
    else if (!/\/(settings|manage)$/.test(pathname)) setFresh((n) => n + 1);
  };
  // Left open past midnight: load the page again when the user comes back to it, so "today" and "late" are right. Not under an open form or typed settings.
  const day = useRef(todayIST());
  useEffect(() => {
    const f = () => { if (document.hidden || day.current === todayIST() || document.querySelector('[role="dialog"]') || /\/(settings|manage)$/.test(window.location.pathname)) return; day.current = todayIST(); setFresh((n) => n + 1); };
    window.addEventListener('focus', f); document.addEventListener('visibilitychange', f);
    return () => { window.removeEventListener('focus', f); document.removeEventListener('visibilitychange', f); };
  }, []);
  useEffect(() => { const f = () => setPay(true); window.addEventListener('payments:record', f); return () => window.removeEventListener('payments:record', f); }, []);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const drawer = useRef(null);
  useDialog(open, () => setOpen(false), drawer);

  useEffect(() => {
    const load = () => api.getCategories().then((c) => setCats(c.filter((x) => !x.archived))).catch(() => {});
    load();
    window.addEventListener('categories:changed', load);
    return () => window.removeEventListener('categories:changed', load);
  }, []);
  useEffect(() => { setOpen(false); setPay(false); }, [pathname]); // phone Back leaves the form too

  const eye = <button type="button" aria-pressed={hide} aria-label={hide ? 'Show amounts' : 'Hide amounts'} title={hide ? 'Show amounts' : 'Hide amounts'} onClick={toggleHide} className="btn !rounded-2xl !p-2.5">{hide ? <EyeOff size={18} /> : <Eye size={18} />}</button>;
  const menu = (
    <nav aria-label="Main" className="flex flex-col gap-2">
      <div className="flex items-start justify-between"><Brand /><span className="hidden md:block">{eye}</span></div>
      <GlobalSearch />
      <NavLink to="/" end className={item}>Overview</NavLink>
      <NavLink to="/collect" className={item}>Collect</NavLink>
      <NavLink to="/analytics" className={item}>Analytics</NavLink>
      <div className="px-3 pt-2.5 text-[10px] font-extrabold uppercase tracking-[.08em] text-muted">Ledgers</div>
      <NavLink to="/lending" className={item}>Lending</NavLink>
      {cats.map((c) => <NavLink key={c.id} to={`/c/${c.id}`} className={item}>{c.name}</NavLink>)}
      <NavLink to="/owe" className={item}>Money I owe</NavLink>
      <button type="button" onClick={() => { setOpen(false); setNewCat(true); }} className="mt-1.5 rounded-2xl border border-dashed border-ink/40 px-3.5 py-2.5 text-center font-bold text-muted hover:text-ink">+ New category</button>
      <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
        <NavLink to="/payers" className={item}>Payers</NavLink>
        <NavLink to="/calendar" className={item}>Calendar</NavLink>
        <NavLink to="/profit" className={item}>Profit</NavLink>
        <NavLink to="/settings" className={item}>Settings</NavLink>
        <button type="button" onClick={logout} className="flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-left font-bold text-muted hover:text-ink">
          <LogOut size={16} /> Logout{user?.name ? ` (${user.name})` : ''}
        </button>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen p-3 md:flex md:gap-5 md:p-6">
      <Backdrop />
      <header className="mb-3 flex items-center justify-between md:hidden [&>:first-child]:p-0">
        <Brand />
        {eye}
      </header>
      <aside className="glass sticky top-6 hidden h-fit max-h-[calc(100vh-3rem)] w-52 shrink-0 overflow-y-auto rounded-xl3 px-3 py-4 md:block">{menu}</aside>
      {open && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-scrim" onClick={() => setOpen(false)} />
          <div ref={drawer} tabIndex={-1} className="glass-pop outline-none absolute inset-y-0 left-0 w-64 max-w-[85vw] overflow-y-auto rounded-r-xl3 px-3 py-4">
            <button type="button" data-autofocus aria-label="Close menu" onClick={() => setOpen(false)} className="btn !p-2 !rounded-full absolute right-3 top-3"><X size={16} /></button>
            {menu}
          </div>
        </div>
      )}
      <main ref={main} className="min-w-0 flex-1 pb-24 md:pb-0"><Outlet key={fresh} /></main>
      <nav aria-label="Quick" className="glass-pop fixed inset-x-2.5 z-20 grid grid-cols-5 rounded-xl3 !bg-base p-1.5 md:hidden" style={{ bottom: 'calc(10px + env(safe-area-inset-bottom))' }}>
        <NavLink to="/" end className={tab}><House size={19} />Overview</NavLink>
        <NavLink to="/lending" className={tab}><Landmark size={19} />Lending</NavLink>
        <button type="button" onClick={() => setPay(true)} className={`${tab({})} !bg-accent !text-accent-ink`}><Plus size={19} />Pay</button>
        <NavLink to="/calendar" className={tab}><CalendarDays size={19} />Calendar</NavLink>
        <button type="button" aria-label="More, open menu" aria-expanded={open} onClick={() => setOpen(true)} className={tab({ isActive: open })}><Ellipsis size={19} />More</button>
      </nav>
      <PayModal open={pay} onClose={() => setPay(false)} onChange={paid} />
      <NewCategoryModal open={newCat} onClose={() => setNewCat(false)}
        onCreated={(c) => { setNewCat(false); refreshCategories(); navigate(`/c/${c.id}/manage`); }} />
    </div>
  );
}
